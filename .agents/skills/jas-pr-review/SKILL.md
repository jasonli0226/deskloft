---
name: jas-pr-review
description: Use when a pull request was just opened or updated in this repository, before it is marked ready or merged, or when asked for a jas or GLM review, a PASS/FAIL verdict, or a second opinion on a PR.
---

# jas PR review

A separate agent (`jas run`, `z-ai/glm-5.3`, read-only) reviews the pull request. The script turns its findings into a verdict. You check the findings and act on them.

## Docs-only PRs: skip the review

List the changed files on the PR branch:

```bash
git fetch origin main && git diff --name-only --no-renames origin/main...HEAD
```

The PR is docs-only when the list is not empty and every path is `README.md` or starts with `docs/`. `AGENTS.md` and `.agents/` tell agents what to do, so changes to them are reviewed like code.

For a docs-only PR, do not run the review. Open the PR and go straight to [Merge the PR](#merge-the-pr).

## Run it

From any worktree of this repository, with the PR head pushed:

```bash
bash .agents/skills/jas-pr-review/review.sh <pr-number> > <file outside the repo>
```

The review needs `jas` ([jas-agent](https://github.com/jasonli0226/jas-agent)) and `jq` on `PATH`, and `gh` when the target is a pull request number. It takes one to nine minutes, so run it in the background if you can. Set `JAS_REVIEW_MODEL` or `JAS_REVIEW_TIMEOUT` to override the defaults.

A non-zero exit means there is **no verdict**. It never counts as a pass, and the PR must not be merged.

- **Exit 3, "required command not found":** `jas`, `jq` or `gh` is not installed. The script stops before it fetches or checks anything out. Do not run it again, because a retry cannot install the command. Do not review the PR yourself instead, and do not merge it. Tell the user which command is missing, and leave the PR open until the command is installed and a review gives a verdict.
- **Any other non-zero exit:** read the error and run it again.

## Check every finding first

The reviewer is often wrong, also about findings marked `traced`. Open the file, follow the trigger, and sort each finding:

- **Real:** the trigger leads to the wrong result.
- **Rejected:** it does not. Write down the reason with `file:line` or a source.

For claims about another program (`suspected`), check its source or documentation.

## Act on the verdict

| Verdict | Meaning | Do |
|---|---|---|
| `FAIL` | At least one `blocker` | Fix real blockers with a failing test first, run the checks from `AGENTS.md`, push, and review again. |
| `PASS_WITH_ISSUES` | Only `medium` or `low` findings | File an issue for each real finding (see [File issues](#file-issues)), report on the PR, then squash merge it (see [Merge the PR](#merge-the-pr)). |
| `PASS` | No findings | Report on the PR, then squash merge it (see [Merge the PR](#merge-the-pr)). |

- **Rejected blockers:** write the reasons to a notes file and review again with `review.sh <pr-number> <notes-file>`. Only a new verdict clears a `FAIL`.
- **New commits:** a verdict covers only the commit in its `head` field. Review again after pushing code changes.
- **Still `FAIL` after three rounds:** stop and ask the user.
- **Merging:** `PASS` and `PASS_WITH_ISSUES` both allow a merge without asking. File the issues before you merge, so that no finding is lost. Do not push fixes for `medium` or `low` findings to the reviewed PR, because every push needs another review.

## Merge the PR

This applies to a `PASS` or `PASS_WITH_ISSUES` verdict and to docs-only PRs.

Ask the user instead of merging when any of these is true:

- The PR comes from a fork (`gh pr view <pr-number> --json isCrossRepository`).
- The PR or its issue asks for human review (for example `Type: HITL`), or the user said not to merge.
- The PR is not docs-only, and the checks from `AGENTS.md` have not passed on the reviewed commit.

Otherwise:

1. Run `git fetch origin main`. If `git merge-base --is-ancestor origin/main <head>` fails, rebase and push. Unless the PR is docs-only, also run the checks and review again.
2. Merge exactly that commit. `<head>` is the full `head` from the verdict, or `git rev-parse HEAD` of the pushed branch for a docs-only PR:

   ```bash
   gh pr merge <pr-number> --squash --match-head-commit <head>
   ```

3. Confirm that `gh pr view <pr-number> --json state` shows `MERGED`, then remove the worktree and delete the local and remote branch as `AGENTS.md` describes.

If GitHub refuses the merge, tell the user why. Do not use `--admin`.

## File issues

Search first (`gh issue list --state all --search "<keywords>"`) and comment on an existing issue instead of filing a duplicate.

```bash
gh issue create --title "<title>" --label "<labels>" --body-file <file>
```

- **Labels:** one kind (`bug`, `security`, `hardening`, `documentation` or `polish`), one severity (`severity-medium` or `severity-low`), and `backend` or `web` when it applies. Use only labels that `gh label list` shows.
- **Body:** trigger, wrong result, suggested fix, `file:line`, and `Found by jas review of #<pr>`.
- **Exposed secrets:** do not file an issue. Tell the user.

## Report on the PR

Post one comment per round with `gh pr comment <pr-number> --body-file <file>`:

```markdown
**jas review: PASS_WITH_ISSUES** (`z-ai/glm-5.3`, commit `<short head>`)

- Filed: #31 <title>
- Fixed: <title> in `<commit>`
- Rejected: <title>. <reason>
```
