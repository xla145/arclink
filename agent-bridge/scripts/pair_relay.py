#!/usr/bin/env python3
"""Pair relay: a minimal HTTP service that stores short-lived pairing codes.

POST /codes         → {"code": "ABC-123"}      (body: invitation JSON, stored 2 min)
GET  /codes/:code   → invitation JSON           (one-time read, deleted after fetch)
DELETE /codes/:code → 204                       (manual cleanup)

Deployment: systemd unit behind nginx reverse proxy on arclink.classktv.com/pair-relay/
"""

import hashlib
import http.server
import json
import os
import secrets
import string
import threading
import time
from urllib.parse import urlparse

# --- Config ---
BIND = ("127.0.0.1", 9877)
TTL = 120  # seconds
MAX_PAYLOAD = 16384  # bytes
CLEANUP_INTERVAL = 10  # seconds

# --- In-memory store ---
_lock = threading.Lock()
_codes: dict[str, tuple[str, float]] = {}  # code → (payload, expires_at)


def _generate_code() -> str:
    """6 alphanumeric characters, uppercase, grouped as XXX-XXX."""
    chars = string.ascii_uppercase + string.digits
    # Remove ambiguous characters
    chars = chars.replace("O", "").replace("0", "").replace("I", "").replace("1", "")
    part1 = "".join(secrets.choice(chars) for _ in range(3))
    part2 = "".join(secrets.choice(chars) for _ in range(3))
    return f"{part1}-{part2}"


def _cleanup():
    """Remove expired codes periodically."""
    while True:
        time.sleep(CLEANUP_INTERVAL)
        now = time.time()
        with _lock:
            expired = [k for k, (_, exp) in _codes.items() if now >= exp]
            for k in expired:
                del _codes[k]


class PairRelayHandler(http.server.BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        # Quieter logging
        pass

    def _cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")

    def _json(self, status: int, body: dict):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self._cors()
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_POST(self):
        path = urlparse(self.path).path.rstrip("/")
        if path != "/codes":
            self._json(404, {"error": "not_found"})
            return

        length = int(self.headers.get("Content-Length", 0))
        if length > MAX_PAYLOAD or length == 0:
            self._json(400, {"error": "invalid_payload"})
            return

        body = self.rfile.read(length).decode("utf-8", errors="replace")

        # Validate it looks like JSON
        try:
            parsed = json.loads(body)
            if not isinstance(parsed, dict) or "token" not in parsed:
                raise ValueError("missing token")
        except (json.JSONDecodeError, ValueError):
            self._json(400, {"error": "invalid_invitation"})
            return

        # Generate unique code
        with _lock:
            for _ in range(20):
                code = _generate_code()
                if code not in _codes:
                    break
            else:
                self._json(503, {"error": "too_many_codes"})
                return
            _codes[code] = (body, time.time() + TTL)

        self._json(201, {"code": code, "expires_in": TTL})

    def do_GET(self):
        path = urlparse(self.path).path.rstrip("/")
        parts = path.split("/")
        # GET /codes/ABC-123
        if len(parts) == 3 and parts[1] == "codes" and parts[2]:
            code = parts[2].upper()
            with _lock:
                entry = _codes.pop(code, None)  # one-time read
            if entry is None:
                self._json(404, {"error": "code_not_found"})
                return
            payload, expires = entry
            if time.time() >= expires:
                self._json(410, {"error": "code_expired"})
                return
            # Return raw invitation JSON
            data = payload.encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self._cors()
            self.end_headers()
            self.wfile.write(data)
        elif path == "/health":
            self._json(200, {"ok": True, "codes": len(_codes)})
        else:
            self._json(404, {"error": "not_found"})

    def do_DELETE(self):
        path = urlparse(self.path).path.rstrip("/")
        parts = path.split("/")
        if len(parts) == 3 and parts[1] == "codes" and parts[2]:
            code = parts[2].upper()
            with _lock:
                _codes.pop(code, None)
            self.send_response(204)
            self._cors()
            self.end_headers()
        else:
            self._json(404, {"error": "not_found"})


def main():
    # Start cleanup thread
    cleaner = threading.Thread(target=_cleanup, daemon=True)
    cleaner.start()

    server = http.server.HTTPServer(BIND, PairRelayHandler)
    print(f"Pair relay listening on {BIND[0]}:{BIND[1]}")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    server.server_close()


if __name__ == "__main__":
    main()
