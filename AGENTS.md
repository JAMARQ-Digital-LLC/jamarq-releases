# jamarq releases agent notes

- This repo (GitHub `JAMARQ-Digital-LLC/jamarq-releases`, checkout `vaexcore-releases`) is
  the public update feed for JAMARQ's desktop apps and the `publish/` action their release
  workflows call.
- Read `releases-project-state.md` first and keep it current.
- The fleet rules in agentic-instructions `AGENTS.md` apply, the PR workflow included.
- `updates/` is the private feed that will replace this one (`updates/README.md`):
  its Worker, publish command and the format both are held to. The Worker is
  deployed and live: Atlas 0.94.0 and 0.94.1 were published on 2026-12-23.
- Verify as Check runs it: `node --test publish/feed.test.mjs`,
  `node --check publish/publish.mjs`, `node --test updates/publish/publish.test.mjs`,
  `node --test updates/publish/scan.test.mjs` (needs `gitleaks` and 7-Zip),
  `pnpm run verify` in `updates/worker`, `node --test updates/signer/signer.test.mjs`
  (macOS) and `actionlint`.

## Danger list

- **The releases here are the live feed.** Installed Studio, Pulse and Vaexbot read
  `<app>-latest/latest.json`, and Vaexil Mod Manager downloads and silently runs the
  installer its `release.json` names. Nothing is published by hand: never run
  `gh release create`, `upload`, `edit` or `delete` against this repo, and never run
  `publish/publish.mjs` locally. It drives `gh` with whatever login the shell has, uploads
  with `--clobber`, replaces `<app>-latest` and deletes releases beyond the newest ten with
  `--cleanup-tag`.
- Public repo: no tokens, private paths or internal notes in any file, commit or release
  note. Check runs Gitleaks over every push.
- Callers pin `publish@<sha>`, so a merge here changes no app until the pins move; a change
  to `publish/` is rolled out to every caller's pin together. A rollback (owner's call)
  copies an old manifest into `<app>-latest`: it stops updates, it never downgrades.
- Never create a repository named `vaexcore-releases`: installs from before 8 Nov 2026 rely
  on GitHub's redirect from that name. Keep the frozen releases (`console-latest`, the
  Electron `vaexbot-latest/latest.yml`, the `suite-*` releases) by owner decision.
- **The private feed (`updates/`) is what apps will trust.** `updates/FORMAT.md` and
  `updates/vectors/` are shared with the apps' update module: change the format,
  its test files and the module together, and never in a way installed copies
  cannot read. Create no bucket, key or Worker, deploy nothing and never publish
  with `--store r2 --apply` without the owner's yes. The Worker logs no request.
- `publish`, `withdraw` and `status` take one or two platforms; keep the
  one-platform `publish --platform --file` form and its dry-run words, which
  Atlas's release script reads.
- **`updates/signer/` holds the key every app trusts.** Never build or run the
  real helper (`build.sh`, `update-key`), and never test against the Secure
  Enclave or Touch ID: the owner does that. Tests use
  `signer/test/standin.swift`. Never read, move or print its key file or an
  offline copy, and never add a way to export the key.
