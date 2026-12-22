#!/usr/bin/python3 -I
# Forced command for certbot's separate HTTP-01 key. No filenames from the shell.
import os
import re
import sys
from pathlib import Path

parts = os.environ.get("SSH_ORIGINAL_COMMAND", "").split()
if len(parts) != 2 or not re.fullmatch(r"[A-Za-z0-9_-]{32,128}", parts[1]):
    sys.exit(2)
path = Path("/var/www/artifacts.example.org/.well-known/acme-challenge") / parts[1]
if parts[0] == "put":
    answer = sys.stdin.read(300).strip()
    if not re.fullmatch(re.escape(parts[1]) + r"\.[\w-]{32,128}", answer, re.ASCII):
        sys.exit(2)
    with path.open("x", encoding="ascii") as f:
        f.write(answer)
    path.chmod(0o644)
elif parts[0] == "remove":
    path.unlink(missing_ok=True)
else:
    sys.exit(2)
