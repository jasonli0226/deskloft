#!/usr/bin/env bash
# Reviews a pull request with a read-only `jas run` and prints a JSON verdict.
# Usage: review.sh <pr-number | git-ref> [notes-file]
set -euo pipefail

MODEL="${JAS_REVIEW_MODEL:-z-ai/glm-5.3}"
TIMEOUT="${JAS_REVIEW_TIMEOUT:-9m}"

target="${1:?usage: review.sh <pr-number | git-ref> [notes-file]}"
notes="${2:-}"
skill_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [[ -n "$notes" && ! -f "$notes" ]]; then
  echo "error: notes file not found: $notes" >&2
  exit 2
fi

# Check the required commands before any fetch or checkout.
# Exit 3 means a command is missing: installing it is the only fix, so do not retry.
missing=()
command -v jas >/dev/null 2>&1 || missing+=(jas)
command -v jq >/dev/null 2>&1 || missing+=(jq)
# gh is used only to read the title and body of a pull request number.
if [[ "$target" =~ ^[0-9]+$ ]] && ! command -v gh >/dev/null 2>&1; then
  missing+=(gh)
fi
if [[ "${#missing[@]}" -gt 0 ]]; then
  echo "error: required command not found: ${missing[*]}" >&2
  for cmd in "${missing[@]}"; do
    case "$cmd" in
      jas) echo "  jas: install it from https://github.com/jasonli0226/jas-agent and make sure it is on PATH" >&2 ;;
      jq) echo "  jq: install jq (https://jqlang.github.io/jq/download/) and make sure it is on PATH" >&2 ;;
      gh) echo "  gh: install the GitHub CLI (https://cli.github.com) and sign in, or pass a git ref instead of a pull request number" >&2 ;;
    esac
  done
  echo "error: no verdict, a required command is missing. Do not retry until it is installed, and do not merge." >&2
  exit 3
fi

git fetch --quiet origin main
if [[ "$target" =~ ^[0-9]+$ ]]; then
  # Not FETCH_HEAD: a parallel review from the same worktree overwrites it.
  pr_ref="refs/jas-review/$$"
  git fetch --quiet --no-write-fetch-head origin "+refs/pull/$target/head:$pr_ref"
  head="$(git rev-parse --verify "$pr_ref")"
  git update-ref -d "$pr_ref"
  description="$(gh pr view "$target" --json title,body --jq '"# " + .title + "\n\n" + .body')"
else
  head="$(git rev-parse --verify "$target^{commit}")"
  description="$(git log -1 --format='# %s%n%n%b' "$head")"
fi
base="$(git merge-base origin/main "$head")"

# DeskLoft labels a desk with the workspace folder, so the checkout names repository and target.
# The name comes from the remote, because a linked worktree's folder is named after its topic.
if [[ "$target" =~ ^[0-9]+$ ]]; then label="pr-$target"; else label="ref-$target"; fi
repo="$(basename "$(git remote get-url origin)" .git)"
# A git ref can contain slashes and other odd characters: keep one short, safe path component.
folder="$(printf '%s' "$repo-$label" | LC_ALL=C tr -cs 'A-Za-z0-9._' '-' | cut -c 1-80)"

# A throwaway checkout, so that no agent's worktree is read or changed.
# The temporary folder is unique, so parallel reviews can use the same checkout name.
work="$(mktemp -d)"
tree="$work/$folder"
cleanup() {
  git worktree remove --force "$tree" 2>/dev/null || true
  rm -rf "$work"
}
trap cleanup EXIT
git worktree add --quiet --detach "$tree" "$head"
mkdir "$tree/.jas-review"
printf '%s\n' "$description" > "$tree/.jas-review/pr.md"
git diff "$base" "$head" > "$tree/.jas-review/pr.diff"
if [[ -n "$notes" ]]; then cp "$notes" "$tree/.jas-review/notes.md"; fi
if [[ ! -s "$tree/.jas-review/pr.diff" ]]; then
  echo "error: nothing to review between main and $head" >&2
  exit 2
fi

# The model can spend the default cap of 16000 tokens on reasoning and then return no findings.
MAX_OUTPUT_TOKENS=32000

# The project is not trusted: a pull request must not configure its own reviewer.
status=0
(cd "$tree" && jas run --read-only --model "$MODEL" --wrap-up --timeout "$TIMEOUT" \
  --max-output-tokens "$MAX_OUTPUT_TOKENS" \
  --name "review $target" --output-schema "$skill_dir/findings.schema.json" \
  -o "$work/result.json" "$(cat "$skill_dir/prompt.md")") > "$work/jas.log" 2>&1 || status=$?
if [[ "$status" -ne 0 || ! -s "$work/result.json" ]]; then
  tail -n 20 "$work/jas.log" >&2
  echo "error: no verdict, jas exited with $status" >&2
  exit 1
fi

jq --arg head "$head" --arg model "$MODEL" '
  {
    verdict: (if any(.findings[]; .severity == "blocker") then "FAIL"
              elif (.findings | length) > 0 then "PASS_WITH_ISSUES"
              else "PASS" end),
    head: $head,
    model: $model
  } + .' "$work/result.json"
