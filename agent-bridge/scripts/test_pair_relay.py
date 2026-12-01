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
from pair_relay import PairRelayHandler, _codes, _lock
import http.server

PORT = 19877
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
    time.sleep(0.1)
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


if __name__ == "__main__":
    server = start_server()
    try:
        test_round_trip()
        test_invalid_payload()
        test_missing_token()
        test_nonexistent_code()
        test_health()
        test_case_insensitive()
        print("\nAll tests passed ✓")
    finally:
        server.shutdown()
