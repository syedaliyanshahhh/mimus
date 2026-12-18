#!/usr/bin/env bash
# Self-check for require-yourdevteammate.sh. Runs in a scratch repo; assumes gh is active as yourdevteammate.
set -u
hook="$(cd "$(dirname "$0")" && pwd)/require-yourdevteammate.sh"
tmp=$(mktemp -d) && trap 'rm -rf "$tmp"' EXIT
cd "$tmp" && git init -q
run() { printf '{"tool_input":{"command":"%s"}}' "$1" | "$hook" 2>/dev/null; echo $?; }
fails=0
expect() { [ "$(run "$2")" = "$1" ] || { echo "FAIL: expected $1 for: $2 ($3)"; fails=1; }; }

git config user.name yourdevteammate && git config user.email dev@youraiteammates.com
expect 0 "git commit -m x" "right identity"
expect 0 "ls -la" "unrelated command"

git config user.email someone@example.com
expect 2 "git commit -m x" "wrong email"
expect 2 "git -C . push origin main" "push with flags"
expect 2 "gh pr create --fill" "pr create"
expect 0 "git status" "non-writing git"

[ $fails = 0 ] && echo "ok"
exit $fails
