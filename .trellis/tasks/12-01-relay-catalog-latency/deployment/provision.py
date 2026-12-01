"""Provision only the isolated ArcLink relay; never print credential values."""
import argparse
import json
import subprocess

parser = argparse.ArgumentParser()
tls_mode = parser.add_mutually_exclusive_group()
tls_mode.add_argument("--tls", action="store_true")
tls_mode.add_argument("--ip-tls", action="store_true")
args = parser.parse_args()
ssh = ["ssh", "-p", "22", "-o", "BatchMode=yes", "root@47.121.193.181"]
stored = subprocess.run(
    ["security", "find-generic-password", "-s", "dev.agent-bridge.desktop.relay",
     "-a", "private-relay-v1", "-w"], capture_output=True, check=True,
).stdout
key = json.loads(stored)["access_key"]
assert isinstance(key, str) and key and len(key) <= 256
assert all(ord(c) >= 32 and ord(c) != 127 for c in key)
config = '''enable_relay = true
enable_quic_addr_discovery = false
enable_metrics = false
http_bind_addr = "127.0.0.1:3340"
access.shared_token = [''' + json.dumps(key) + "]\n"
if args.tls:
    config += '''
[tls]
https_bind_addr = "0.0.0.0:443"
hostname = "iroh-cn.classktv.com"
cert_mode = "LetsEncrypt"
cert_dir = "/var/lib/arclink-relay/certs"
prod_tls = true
'''
elif args.ip_tls:
    config += '''
[tls]
https_bind_addr = "0.0.0.0:443"
cert_mode = "Manual"
manual_cert_path = "/run/credentials/arclink-relay.service/fullchain.pem"
manual_key_path = "/run/credentials/arclink-relay.service/privkey.pem"
'''
write = '''import os,sys
os.makedirs('/etc/arclink-relay', mode=0o700, exist_ok=True)
os.chmod('/etc/arclink-relay', 0o700)
fd=os.open('/etc/arclink-relay/relay.toml', os.O_WRONLY|os.O_CREAT|os.O_TRUNC, 0o600)
os.fchmod(fd,0o600)
with os.fdopen(fd,'w') as f: f.write(sys.stdin.read())
'''
import shlex
subprocess.run(ssh + ["python3 -c " + shlex.quote(write)], input=config.encode(), check=True)
unit = '''[Unit]
Description=ArcLink private iroh relay 1.4.1
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
DynamicUser=yes
StateDirectory=arclink-relay
StateDirectoryMode=0700
LoadCredential=relay.toml:/etc/arclink-relay/relay.toml
ExecStart=/opt/arclink-relay/iroh-relay --config-path ${CREDENTIALS_DIRECTORY}/relay.toml
WorkingDirectory=/var/lib/arclink-relay
Environment=RUST_LOG=info
Restart=on-failure
RestartSec=5
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=yes
PrivateTmp=yes
ProtectSystem=strict
ProtectHome=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
LimitNOFILE=65536
UMask=0077

[Install]
WantedBy=multi-user.target
'''
if args.ip_tls:
    unit = unit.replace(
        "LoadCredential=relay.toml:/etc/arclink-relay/relay.toml",
        "LoadCredential=relay.toml:/etc/arclink-relay/relay.toml\n"
        "LoadCredential=fullchain.pem:/etc/arclink-certbot/live/arclink-ip/fullchain.pem\n"
        "LoadCredential=privkey.pem:/etc/arclink-certbot/live/arclink-ip/privkey.pem",
    )
subprocess.run(ssh + ["cat > /etc/systemd/system/arclink-relay.service"], input=unit.encode(), check=True)
subprocess.run(ssh + ["set -e; echo '75254641e3fad7fcbac6dee4d485556fbe06ef708340a9d8810469270ba626b8  /opt/arclink-relay/iroh-relay-v1.4.1.tar.gz' | sha256sum -c -; tar --no-same-owner -xzf /opt/arclink-relay/iroh-relay-v1.4.1.tar.gz -C /opt/arclink-relay; chown root:root /opt/arclink-relay /opt/arclink-relay/iroh-relay; chmod 755 /opt/arclink-relay/iroh-relay; /opt/arclink-relay/iroh-relay --version; systemctl daemon-reload; systemctl enable arclink-relay; systemctl restart arclink-relay; systemctl is-active arclink-relay"], check=True)
print("Provisioned isolated relay with existing credential; TLS=" + str(args.tls or args.ip_tls))
