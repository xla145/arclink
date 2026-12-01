#!/usr/bin/env python3
"""Pair relay: a minimal HTTP service that stores short-lived pairing codes.

POST /codes         → {"code": "ABC-123"}      (body: invitation JSON, stored 2 min)
GET  /codes/:code   → invitation JSON           (one-time read, deleted after fetch)
DELETE /codes/:code → 204                       (manual cleanup)

Deployment: systemd unit behind nginx reverse proxy on arclink.classktv.com/pair-relay/
"""

import http.server
import json
import secrets
import string
import re
import threading
import time
from urllib.parse import urlparse

# --- Config ---
BIND = ("127.0.0.1", 9877)
TTL = 120  # seconds
MAX_PAYLOAD = 16384  # bytes
CLEANUP_INTERVAL = 10  # seconds
MAX_CODES = 256
MAX_RATE_BUCKETS = 4096
RATE_PER_IP = 10
RATE_GLOBAL = 120
_RATE_WINDOW = 60
_rates: dict[str, tuple[float, int]] = {}
_CODE_PATTERN = re.compile(r"[A-Z2-9]{3}-[A-Z2-9]{3}")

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


def _allow_request(ip: str) -> bool:
    """Bound guessing and allocation, including when deployed without nginx limits."""
    now = time.monotonic()
    with _lock:
        for key in [key for key, (start, _) in _rates.items() if now - start >= _RATE_WINDOW]:
            del _rates[key]
        key = "ip:" + ip
        if key not in _rates and len(_rates) >= MAX_RATE_BUCKETS:
            return False
        for bucket, limit in (("global", RATE_GLOBAL), (key, RATE_PER_IP)):
            if _rates.get(bucket, (now, 0))[1] >= limit:
                return False
        for bucket in ("global", key):
            start, count = _rates.get(bucket, (now, 0))
            _rates[bucket] = (start, count + 1)
        return True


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

    def setup(self):
        super().setup()
        self.connection.settimeout(5)

    def _cors(self):
        # Pairing material includes credentials; never allow intermediary caching.
        self.send_header("Cache-Control", "no-store")
        self.send_header("Pragma", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")

    def _limited(self):
        # Only trust the header from the local nginx proxy, which overwrites it.
        ip = self.client_address[0]
        if ip in ("127.0.0.1", "::1"):
            ip = self.headers.get("X-Real-IP", ip)[:64]
        if _allow_request(ip):
            return False
        self._json(429, {"error": "rate_limited"})
        return True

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
        if self._limited():
            return
        path = urlparse(self.path).path.rstrip("/")
        if path != "/codes":
            self._json(404, {"error": "not_found"})
            return

        try:
            length = int(self.headers.get("Content-Length", 0))
        except ValueError:
            length = 0
        if not 0 < length <= MAX_PAYLOAD or self.headers.get("Transfer-Encoding"):
            self._json(400, {"error": "invalid_payload"})
            return

        # Read exactly the bounded body; reject truncated/invalid UTF-8 material.
        try:
            raw = self.rfile.read(length)
            if len(raw) != length:
                raise ValueError("truncated payload")
            body = raw.decode("utf-8")
            parsed = json.loads(body)
            if not isinstance(parsed, dict) or any(
                not isinstance(parsed.get(key), str) or not parsed[key] or len(parsed[key]) > 4096
                for key in ("token", "session_id", "endpoint_id")
            ):
                raise ValueError("missing invitation field")
        except (UnicodeDecodeError, json.JSONDecodeError, ValueError, TimeoutError):
            self._json(400, {"error": "invalid_invitation"})
            return

        # Generate unique code
        with _lock:
            now = time.time()
            for expired in [key for key, (_, expiry) in _codes.items() if now >= expiry]:
                del _codes[expired]
            if len(_codes) >= MAX_CODES:
                self._json(503, {"error": "too_many_codes"})
                return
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
        if self._limited():
            return
        path = urlparse(self.path).path.rstrip("/")
        parts = path.split("/")
        # GET /codes/ABC-123
        if len(parts) == 3 and parts[1] == "codes" and parts[2]:
            code = parts[2].upper()
            if not _CODE_PATTERN.fullmatch(code):
                self._json(400, {"error": "invalid_code"})
                return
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
        if self._limited():
            return
        path = urlparse(self.path).path.rstrip("/")
        parts = path.split("/")
        if len(parts) == 3 and parts[1] == "codes" and parts[2]:
            code = parts[2].upper()
            if not _CODE_PATTERN.fullmatch(code):
                self._json(400, {"error": "invalid_code"})
                return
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
