---
name: jas-pr-review
description: Use when a pull request was just opened or updated in this repository, before it is marked ready or merged, or when asked for a jas or GLM review, a PASS/FAIL verdict, or a second opinion on a PR.
---

# jas PR review

A separate agent (`jas run`, `z-ai/glm-5.3`, read-only) reviews the pull request. The script turns its findings into a verdict. You check the findings and act on them.

## Run it

From any worktree of this repository, with the PR head pushed:

```bash
bash .agents/skills/jas-pr-review/review.sh <pr-number> > <file outside the repo>
```

It takes one to nine minutes, so run it in the background if you can. Set `JAS_REVIEW_MODEL` or `JAS_REVIEW_TIMEOUT` to override the defaults. A non-zero exit means there is **no verdict**: read the error and run it again. It never counts as a pass.

## Check every finding first

The reviewer is often wrong, also about findings marked `traced`. Open the file, follow the trigger, and sort each finding:

- **Real:** the trigger leads to the wrong result.
- **Rejected:** it does not. Write down the reason with `file:line` or a source.

For claims about another program (`suspected`), check its source or documentation.

## Act on the verdict

| Verdict | Meaning | Do |
|---|---|---|
| `FAIL` | At least one `blocker` | Fix real blockers with a failing test first, run the checks from `AGENTS.md`, push, and review again. |
| `PASS_WITH_ISSUES` | Only `medium` or `low` findings | File an issue for each real finding, or fix it now if that is trivial. |
| `PASS` | No findings | Nothing to fix. |

- **Rejected blockers:** write the reasons to a notes file and review again with `review.sh <pr-number> <notes-file>`. Only a new verdict clears a `FAIL`.
- **New commits:** a verdict covers only the commit in its `head` field. Review again after pushing code changes.
- **Still `FAIL` after three rounds:** stop and ask the user.
- **Merging:** a pass does not allow a merge. The user decides that.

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
