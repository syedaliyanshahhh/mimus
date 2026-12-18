#!/usr/bin/env bash
# PreToolUse(Bash) hook: commits, pushes and PRs in this repo happen only as yourdevteammate.
# Exit 2 blocks the tool call and shows stderr to Claude.
set -u
want_name=yourdevteammate
want_email=dev@youraiteammates.com

cmd=$(node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).tool_input?.command??"")}catch{}})')

# Over-matching is harmless: it only triggers the identity check, which passes when the identity is right.
echo "$cmd" | grep -Eq '\bgit\b[^;&|]*\b(commit|push)\b|\bgh\s+pr\s+(create|merge)\b' || exit 0

name=$(git config user.name)
email=$(git config user.email)
gh_user=$(gh api user --jq .login 2>/dev/null)

fail=()
[ "$name" = "$want_name" ] || fail+=("git user.name is '$name', must be '$want_name'")
[ "$email" = "$want_email" ] || fail+=("git user.email is '$email', must be '$want_email'")
[ "$gh_user" = "$want_name" ] || fail+=("active gh account is '$gh_user', must be '$want_name'")

[ ${#fail[@]} -eq 0 ] && exit 0
{
  echo "Blocked: commits, pushes and PRs in this repo are made only as $want_name <$want_email>."
  printf ' - %s\n' "${fail[@]}"
  echo "Do not switch accounts to get around this; stop and ask the user."
} >&2
exit 2
