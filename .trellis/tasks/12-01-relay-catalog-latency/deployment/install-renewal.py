"""Install scoped automatic short-lived IP certificate renewal."""
import shlex
import subprocess

ssh = ["ssh", "-p", "22", "-o", "BatchMode=yes", "root@47.121.193.181"]
files = {
    "/opt/arclink-relay/reload-certificate": (0o755, '''#!/bin/sh
set -eu
certdir=/etc/arclink-certbot/live/arclink-ip
/usr/bin/openssl x509 -in "$certdir/cert.pem" -noout -checkip 47.121.193.181 >/dev/null
/usr/bin/openssl x509 -in "$certdir/cert.pem" -noout -checkend 3600 >/dev/null
/usr/bin/openssl verify -verify_ip 47.121.193.181 -CAfile /etc/ssl/certs/ca-certificates.crt -untrusted "$certdir/chain.pem" "$certdir/cert.pem" >/dev/null
cert_public=$(/usr/bin/openssl x509 -in "$certdir/cert.pem" -pubkey -noout | /usr/bin/openssl sha256)
key_public=$(/usr/bin/openssl pkey -in "$certdir/privkey.pem" -pubout | /usr/bin/openssl sha256)
test "$cert_public" = "$key_public"
/usr/bin/systemctl try-restart arclink-relay.service
'''),
    "/etc/systemd/system/arclink-certbot-renew.service": (0o644, '''[Unit]
Description=Renew ArcLink short-lived IP certificate
After=network-online.target
Wants=network-online.target

[Service]
Type=oneshot
ExecStart=/opt/arclink-certbot/bin/certbot renew --non-interactive --quiet --no-random-sleep-on-renew --cert-name arclink-ip --config-dir /etc/arclink-certbot --work-dir /var/lib/arclink-certbot --logs-dir /var/log/arclink-certbot --deploy-hook /opt/arclink-relay/reload-certificate
PrivateTmp=yes
UMask=0077
'''),
    "/etc/systemd/system/arclink-certbot-renew.timer": (0o644, '''[Unit]
Description=Check ArcLink IP certificate renewal twice daily

[Timer]
OnCalendar=*-*-* 00,12:00:00
RandomizedDelaySec=3600
Persistent=true

[Install]
WantedBy=timers.target
'''),
}
for path, (mode, contents) in files.items():
    subprocess.run(ssh + ["cat > " + shlex.quote(path) + "; chmod " + oct(mode)[2:] + " " + shlex.quote(path)], input=contents.encode(), check=True)
subprocess.run(ssh + ["systemctl daemon-reload && systemctl enable --now arclink-certbot-renew.timer && systemctl list-timers arclink-certbot-renew.timer --no-pager"], check=True)
