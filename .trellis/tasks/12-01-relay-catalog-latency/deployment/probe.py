"""Run deployment probe with credential supplied privately through stdin."""
import json
import pathlib
import subprocess
import sys

repo = pathlib.Path(__file__).resolve().parents[4]
url = sys.argv[1] if len(sys.argv) > 1 else "https://47.121.193.181/"
stored = subprocess.run(
    ["security", "find-generic-password", "-s", "dev.agent-bridge.desktop.relay",
     "-a", "private-relay-v1", "-w"], capture_output=True, check=True,
).stdout
token = json.loads(stored)["access_key"]
subprocess.run([str(repo / "agent-bridge/target/debug/examples/relay_probe"), url],
               input=token.encode(), check=True)
