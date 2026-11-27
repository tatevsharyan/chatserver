#!/usr/bin/env bash
# Smoke test for Stage 1, steps 1–2 (compose skeleton + auth).
# Each cookie jar is a separate "browser".
#
#   docker compose up --build -d
#   scripts/smoke-auth.sh                 # defaults to http://localhost:3000
#   scripts/smoke-auth.sh http://host:port
set -uo pipefail

BASE=${1:-http://localhost:3000}
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

A=$TMP/browser-a.jar B=$TMP/browser-b.jar C=$TMP/browser-c.jar D=$TMP/browser-d.jar
touch "$A" "$B" "$C" "$D"

USERNAME="smoke_${RANDOM}${RANDOM}"
EMAIL="$USERNAME@example.com"
PASSWORD="smoke-password-1"
PASS=0 FAIL=0

check() { # name expected actual
  if [[ "$3" == "$2" ]]; then
    printf '  PASS  %s\n' "$1"; PASS=$((PASS + 1))
  else
    printf '  FAIL  %s (expected %s, got %s)\n' "$1" "$2" "$3"; FAIL=$((FAIL + 1))
    [[ -s $TMP/body ]] && printf '        body: %s\n' "$(head -c 300 "$TMP/body")"
  fi
}

# req JAR METHOD PATH [JSON] → prints the status code; body in $TMP/body, headers in $TMP/headers
req() {
  local args=(-s -o "$TMP/body" -D "$TMP/headers" -w '%{http_code}' -b "$1" -c "$1" -X "$2")
  [[ -n ${4-} ]] && args+=(-H 'content-type: application/json' --data "$4")
  curl "${args[@]}" "$BASE$3"
}

sid_header() { grep -i '^set-cookie: sid=' "$TMP/headers" | tr -d '\r'; }
# "persistent" if the sid cookie has a lifetime, "browser-session" if it dies with the browser.
cookie_kind() { sid_header | grep -Eqi 'max-age=|expires=' && echo persistent || echo browser-session; }
max_age() { sid_header | grep -Eio 'max-age=[0-9]+' | cut -d= -f2; }
body_has() { grep -q "$1" "$TMP/body" && echo yes || echo no; }

# JSON bodies built with printf: escaped quotes inside "$(...)" break in macOS bash 3.2.
register_body() { printf '{"email":"%s","username":"%s","password":"%s"}' "$1" "$2" "$3"; }
login_body() { printf '{"email":"%s","password":"%s","remember":%s}' "$1" "$2" "${3:-false}"; }
upper() { printf %s "$1" | tr '[:lower:]' '[:upper:]'; }
yes_if() { "$@" && echo yes || echo no; }

echo "Target: $BASE   test user: $USERNAME"

echo "Step 1: stack is up"
check "GET /health → 200" 200 "$(req "$A" GET /health)"
check 'health body is {"ok":true}' yes "$(body_has '"ok":true')"

echo "Register"
check "POST /auth/register → 201" 201 \
  "$(req "$A" POST /auth/register "$(register_body "$EMAIL" "$USERNAME" "$PASSWORD")")"
check "session cookie is HttpOnly" yes "$(yes_if grep -qi httponly <<<"$(sid_header)")"
check "session cookie is SameSite=Lax" yes "$(yes_if grep -qi 'samesite=lax' <<<"$(sid_header)")"
check "GET /me (browser A) → 200" 200 "$(req "$A" GET /me)"
check "/me returns the new user" yes "$(body_has "$USERNAME")"
check "same email again → 409" 409 \
  "$(req "$D" POST /auth/register "$(register_body "$EMAIL" "${USERNAME}x" "$PASSWORD")")"
check "same username in other case → 409" 409 \
  "$(req "$D" POST /auth/register "$(register_body "x$EMAIL" "$(upper "$USERNAME")" "$PASSWORD")")"
check "invalid body → 400" 400 \
  "$(req "$D" POST /auth/register "$(register_body nope a x)")"

echo "Login"
check "wrong password → 401" 401 \
  "$(req "$D" POST /auth/login "$(login_body "$EMAIL" wrong-password)")"
check "GET /me without a session → 401" 401 "$(req "$D" GET /me)"
check "login in browser B, keep me signed in → 200" 200 \
  "$(req "$B" POST /auth/login "$(login_body "$EMAIL" "$PASSWORD" true)")"
check "  cookie is persistent" persistent "$(cookie_kind)"
check "  cookie lasts 30 days (Max-Age)" 2592000 "$(max_age)"
check "login in browser C, not remembered → 200" 200 \
  "$(req "$C" POST /auth/login "$(login_body "$EMAIL" "$PASSWORD")")"
check "  cookie ends with the browser" browser-session "$(cookie_kind)"

echo "Logout ends only this browser's session (R2)"
check "POST /auth/logout (browser A) → 204" 204 "$(req "$A" POST /auth/logout)"
check "GET /me (browser A) → 401" 401 "$(req "$A" GET /me)"
check "GET /me (browser B) → 200" 200 "$(req "$B" GET /me)"
check "GET /me (browser C) → 200" 200 "$(req "$C" GET /me)"

echo "Seeded demo user"
check "alice@example.com / password123 → 200" 200 \
  "$(req "$D" POST /auth/login "$(login_body alice@example.com password123)")"

echo
echo "$PASS passed, $FAIL failed"
[[ $FAIL -eq 0 ]]
