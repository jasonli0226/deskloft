# Public Release Checklist

Checklist for flipping `jasonli0226/deskloft` from **private** to **public** and enabling GitHub protections that require a public repository (or GitHub Pro).

---

## 1. Pre-Public Audit

- [ ] **Git history check:** Scan commit history for accidental secrets, tokens, personal paths, or internal hostnames.
- [x] **Visual preview:** Capture a screenshot or short GIF of the 3D loft (`deskloft hub --demo`) and embed it near the top of `README.md`. (`docs/assets/deskloft-demo.gif`, plus hero & architecture SVGs in `docs/assets/`.)
- [ ] **CI workflow:** Add `.github/workflows/ci.yml` running:
  - `cargo test`
  - `cd web && pnpm install --frozen-lockfile && pnpm test && pnpm build`
- [ ] **Verify docs & links:** Confirm `README.md`, `LICENSE`, `CONTRIBUTING.md`, `SECURITY.md`, `docs/setup-guide.md`, and `docs/design-spec.md` match shipped CLI flags and adapters.

---

## 2. Switch Repository Visibility to Public

```bash
gh repo edit jasonli0226/deskloft --visibility public --accept-visibility-change-consequences
```

---

## 3. Enable `main` Branch Ruleset

GitHub Free restricts branch protection and repository rulesets on private repositories. Once public, create the `main` protection ruleset (blocks branch deletion and force-pushes, requires pull requests with `0` approvals so solo/agent workflows can merge after review):

```bash
gh api -X POST repos/jasonli0226/deskloft/rulesets --input - <<'EOF'
{
  "name": "Protect main",
  "target": "branch",
  "enforcement": "active",
  "conditions": {
    "ref_name": {
      "include": ["~DEFAULT_BRANCH"],
      "exclude": []
    }
  },
  "rules": [
    { "type": "deletion" },
    { "type": "non_fast_forward" },
    {
      "type": "pull_request",
      "parameters": {
        "required_approving_review_count": 0,
        "dismiss_stale_reviews_on_push": false,
        "require_code_owner_review": false,
        "require_last_push_approval": false,
        "required_review_thread_resolution": false
      }
    }
  ]
}
EOF
```

After `.github/workflows/ci.yml` runs at least once on `main`, add a `required_status_checks` rule to this ruleset referencing the Rust and Web CI job names.

---

## 4. Post-Public GitHub Settings & Badges

- [ ] In **Settings → Code security**, enable **Private vulnerability reporting**, **Dependabot alerts**, and **Secret scanning**.
- [ ] Uncomment the dynamic **CI**, **Release**, and **GitHub Stars** badges near the top of `README.md`.
- [ ] (Optional) Tag the first release (`v0.1.0`) once single-binary packaging / release CI (#11) is in place.
