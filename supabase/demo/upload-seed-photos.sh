#!/bin/sh
# Uploads the starter photos to vivvy-photos/<demo id>/seed/, signed in as
# the demo user. Run before applying the demo migration (see README.md).
set -eu
cd "$(dirname "$0")"
URL="https://pmzfiubwcvxjkzbxbcsn.supabase.co"
KEY="sb_publishable_41nkpTCl6Tr3bzNxqQrOHA_AO1pg2iL"

SESSION=$(curl -sf "$URL/auth/v1/token?grant_type=password" \
  -H "apikey: $KEY" -H "Content-Type: application/json" \
  -d '{"email":"demo.vivvy@example.com","password":"try-vivvys-glimmers"}')
TOKEN=$(printf '%s' "$SESSION" | python3 -c 'import json,sys; print(json.load(sys.stdin)["access_token"])')
DEMO_ID=$(printf '%s' "$SESSION" | python3 -c 'import json,sys; print(json.load(sys.stdin)["user"]["id"])')

for f in photos/*.jpg; do
  name=$(basename "$f")
  curl -sf -X POST "$URL/storage/v1/object/vivvy-photos/$DEMO_ID/seed/$name" \
    -H "apikey: $KEY" -H "Authorization: Bearer $TOKEN" \
    -H "Content-Type: image/jpeg" -H "x-upsert: true" \
    --data-binary "@$f" > /dev/null
  echo "uploaded $name"
done
