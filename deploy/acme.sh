#!/bin/sh
set -eu
test "$CERTBOT_DOMAIN" = artifacts.example.org
printf '%s\n' "$CERTBOT_VALIDATION" | ssh -F /dev/null -o BatchMode=yes -o StrictHostKeyChecking=yes \
  -o UserKnownHostsFile=/etc/t3-artifacts-hosts -o IdentitiesOnly=yes -o ConnectTimeout=10 \
  -o "ProxyCommand=nc -X connect -x 192.0.2.20:7890 %h %p" \
  -i /etc/t3-artifacts/acme t3artifacts@203.0.113.10 "$1" "$CERTBOT_TOKEN"
