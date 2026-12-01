#!/usr/bin/env python3
"""Tests for pair_relay.py"""
import json
import threading
import time
import urllib.request
import urllib.error
import sys
import os

sys.path.insert(0, os.path.dirname(__file__))
from pair_relay import PairRelayHandler, _codes, _lock, _rates
import pair_relay
import http.server

PORT = 0
BASE = f"http://127.0.0.1:{PORT}"

SAMPLE_INVITATION = json.dumps({
    "version": 1,
    "token": "test-token-abc",
    "session_id": "sess-1",
    "endpoint_id": "ep-1",
    "device_name": "test-mac",
    "network": {
        "relay_url": "https://iroh.classktv.com/",
        "relay_access_key": "sk_test"
    }
})


def start_server():
    server = http.server.HTTPServer(("127.0.0.1", PORT), PairRelayHandler)
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    global BASE
    BASE = f"http://127.0.0.1:{server.server_port}"
    return server


def post_code(payload: str) -> dict:
    req = urllib.request.Request(
        f"{BASE}/codes",
        data=payload.encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req) as r:
        return json.loads(r.read())


def get_code(code: str) -> tuple[int, str]:
    req = urllib.request.Request(f"{BASE}/codes/{code}")
    try:
        with urllib.request.urlopen(req) as r:
            return r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()


def test_round_trip():
    result = post_code(SAMPLE_INVITATION)
    assert "code" in result, f"Expected code in response: {result}"
    assert "-" in result["code"], f"Code should have dash: {result['code']}"
    code = result["code"]

    # Fetch it back
    status, body = get_code(code)
    assert status == 200, f"Expected 200, got {status}"
    parsed = json.loads(body)
    assert parsed["token"] == "test-token-abc"

    # Second fetch should 404 (one-time use)
    status, _ = get_code(code)
    assert status == 404, f"Expected 404 on second fetch, got {status}"
    print("✓ round_trip")


def test_invalid_payload():
    req = urllib.request.Request(
        f"{BASE}/codes",
        data=b"not json",
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        urllib.request.urlopen(req)
        assert False, "Should have errored"
    except urllib.error.HTTPError as e:
        assert e.code == 400
    print("✓ invalid_payload")


def test_missing_token():
    req = urllib.request.Request(
        f"{BASE}/codes",
        data=json.dumps({"no_token": True}).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        urllib.request.urlopen(req)
        assert False, "Should have errored"
    except urllib.error.HTTPError as e:
        assert e.code == 400
    print("✓ missing_token")


def test_nonexistent_code():
    status, _ = get_code("ZZZ-ZZZ")
    assert status == 404
    print("✓ nonexistent_code")


def test_health():
    req = urllib.request.Request(f"{BASE}/health")
    with urllib.request.urlopen(req) as r:
        data = json.loads(r.read())
        assert data["ok"] is True
    print("✓ health")


def test_case_insensitive():
    result = post_code(SAMPLE_INVITATION)
    code = result["code"]
    # Fetch with lowercase
    status, body = get_code(code.lower())
    assert status == 200
    print("✓ case_insensitive")


def test_expiry_and_no_store():
    result = post_code(SAMPLE_INVITATION)
    with _lock:
        payload, _ = _codes[result["code"]]
        _codes[result["code"]] = (payload, time.time() - 1)
    assert get_code(result["code"])[0] == 410
    result = post_code(SAMPLE_INVITATION)
    with urllib.request.urlopen(f"{BASE}/codes/{result['code']}") as response:
        assert response.headers["Cache-Control"] == "no-store"
        assert response.headers.get("Access-Control-Allow-Origin") is None
    print("✓ expiry_and_no_store")


def test_rate_limits():
    for _ in range(pair_relay.RATE_PER_IP):
        assert get_code("ZZZ-ZZZ")[0] == 404
    assert get_code("ZZZ-ZZZ")[0] == 429
    with _lock:
        _rates.clear()
    for i in range(pair_relay.RATE_GLOBAL):
        assert pair_relay._allow_request(str(i))
    assert not pair_relay._allow_request("another")
    print("✓ rate_limits")


def test_capacity_and_invalid_lengths():
    with _lock:
        for i in range(pair_relay.MAX_CODES):
            _codes[str(i)] = (SAMPLE_INVITATION, time.time() + 120)
    try:
        post_code(SAMPLE_INVITATION)
        assert False, "capacity must fail closed"
    except urllib.error.HTTPError as e:
        assert e.code == 503
    assert len(_codes) == pair_relay.MAX_CODES
    import http.client
    for value in ("-1", "not-a-number", "9999999"):
        connection = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=2)
        connection.request("POST", "/codes", headers={"Content-Length": value})
        assert connection.getresponse().status == 400
        connection.close()
    print("✓ capacity_and_invalid_lengths")


if __name__ == "__main__":
    server = start_server()
    try:
        for test in (test_round_trip, test_invalid_payload, test_missing_token,
                     test_nonexistent_code, test_health, test_case_insensitive,
                     test_expiry_and_no_store, test_rate_limits, test_capacity_and_invalid_lengths):
            with _lock:
                _rates.clear()
                _codes.clear()
            test()
        print("\nAll tests passed ✓")
    finally:
        server.shutdown()
