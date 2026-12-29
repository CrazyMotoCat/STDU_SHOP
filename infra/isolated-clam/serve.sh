#!/bin/sh
set -eu
[ -s /var/lib/clamav/.m46-update-ok ]
/opt/m46/resource-probe &
# Do not leave per-stream scanner response/signature labels in container logs.
# Worker events and the private readiness endpoint expose only bounded facts.
exec clamd --foreground --config-file=/etc/clamav/clamd.conf >/dev/null 2>&1
