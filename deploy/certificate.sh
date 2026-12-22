#!/bin/sh
set -eu
test "${RENEWED_LINEAGE##*/}" = artifacts.example.org || exit 0
install -g t3artifacts -m 0640 "$RENEWED_LINEAGE/fullchain.pem" /etc/t3-artifacts/viewer.crt
install -g t3artifacts -m 0640 "$RENEWED_LINEAGE/privkey.pem" /etc/t3-artifacts/viewer.key
if systemctl is-active --quiet t3-artifacts.service; then systemctl restart t3-artifacts.service; fi
