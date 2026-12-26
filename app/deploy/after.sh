#!/usr/bin/env bash
# peppermint's helper commands, written by the template's install.sh before the restart. HOST_NAME comes from app.env.
# The accounts module's commands (docs/accounts.md) run against the live database as the service's own dynamic user,
# through systemd-run, so they never leave root-owned database files behind:
#   peppermint-invite <name> [--admin]    a new reader and the link for their first passkey
#   peppermint-reset-passkeys [name]      a one-hour link that replaces that reader's passkeys (a lost phone)
#   peppermint-members                    who is here, their role, and open links
#   peppermint-connect <kind> [label] [--account <name>]   a device token for a program, such as `activity`
#   peppermint-api <account> <METHOD> <path> [json]   any /api/ route as that reader, through the admin socket
#                                         (server/main.ts); `peppermint-api - GET /accounts` lists the accounts
set -euo pipefail
for cmd in invite reset-passkeys members connect; do
  cat > "/usr/local/bin/peppermint-$cmd" <<WRAP
#!/usr/bin/env bash
[ \$EUID -eq 0 ] || { echo "run as root" >&2; exit 1; }
exec systemd-run --quiet --pipe --wait --collect -p DynamicUser=yes -p User=peppermint -p StateDirectory=peppermint \
  -p EnvironmentFile=-/etc/peppermint.env -E PEPPERMINT_ORIGIN=https://$HOST_NAME -E PEPPERMINT_DB=/var/lib/peppermint/peppermint.db \
  -E PEPPERMINT_DIST=/usr/local/lib/peppermint/dist -E PEPPERMINT_NO_SCHEDULER=1 -E HOME=/var/lib/peppermint \
  /usr/local/lib/peppermint/peppermint $cmd "\$@"
WRAP
  chmod 755 "/usr/local/bin/peppermint-$cmd"
done
cat > /usr/local/bin/peppermint-api <<'WRAP'
#!/usr/bin/env bash
[ $EUID -eq 0 ] || { echo "run as root" >&2; exit 1; }
[ $# -ge 3 ] || { echo "usage: peppermint-api <account> <METHOD> <path> [json]" >&2; exit 2; }
exec curl -sS --unix-socket /var/lib/peppermint/admin.sock -X "$2" -H "x-peppermint-owner: $1" \
  -H "content-type: application/json" ${4:+--data "$4"} "http://admin$3"
WRAP
chmod 755 /usr/local/bin/peppermint-api
