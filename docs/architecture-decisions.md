# JAMARQ Releases Architecture Decisions

JAMARQ Releases's own decisions, numbered ADR-001 up, each citing the central ADRs it follows (for example "Follows ADR-F01"). One-time work is a Next Up card in the state file, not an ADR. The central ADRs that bind this repo are copied in full at the end.

## Local ADRs

## ADR-001: Builds Are Published Only Through The Shared Action, And The Feed Moves Last

- Status: accepted
- Decided: 2026-09-13 (first commit, "Publish vaexcore updates from one public feed")
- Follows: ADR-A04, ADR-A01
- Evidence: `publish/action.yml`, `publish/publish.mjs`, `publish/feed.mjs`, `publish/feed.test.mjs`, `README.md` (Releases, Rolling back)

Context: Several app repositories, Tauri and Slint, publish installers here, and an installed app must never read a manifest that names an installer still uploading or a build nobody meant to ship.

Decision: **Nothing is published by hand: every app repo publishes through the composite action in `publish/`, pinned by SHA, and the action writes `<app>-v<version>` first and replaces the `<app>-latest` manifest last.**

- `<app>-v<version>` holds one installer and its manifest; the newest ten per app are kept and older ones pruned.
- `<app>-latest` holds only the current manifest, in the format its readers expect (`latest.json`, `latest.yml` or `plain` `release.json` with the installer's SHA-256).
- A new app is one entry in `APP_INFO`, plus a release workflow in that app's repo that calls the action.
- The feed's shape lives in `feed.mjs` as data, apart from the GitHub calls in `publish.mjs`, so what an installed app reads is tested without a network or a token.

Consequences: A rollback copies an older manifest into `<app>-latest`; installs only move forward, so it stops updates and never downgrades. A change to `publish/` is rolled out to every caller's pin together.

## ADR-002: The Feed Repository Is Public And Holds Only What An Installed App Downloads

- Status: accepted
- Decided: 2026-09-13 (first commit); in force by 2026-11-22
- Follows: ADR-A04
- Evidence: `README.md`, `LICENSE`, `.github/workflows/check.yml`

Context: Installed apps need to read their update feed and download installers without holding a GitHub token, while most apps' source is private.

Decision: **This repository is public so installed apps can read their feeds without a token, and it holds only installers, manifests and the publishing tooling: no source, tokens, private paths or internal notes.**

- Callers authenticate to publish with `JAMARQ_RELEASES_TOKEN`; readers need nothing.
- CI runs on GitHub-hosted runners only, because the repository is public.

Consequences: Every file here is readable by anyone. The installers are proprietary except the GPL-3.0 apps, whose source is linked from the README. The planned private JAMARQ feed domain (ADR-A04) would supersede this ADR.

## ADR-003: Renames Are Bridged, Never Broken

- Status: accepted
- Decided: 2026-10-01 (Vaexbot's feed mirror, #6), 2026-11-08 (repository renamed to `jamarq-releases`)
- Follows: ADR-A04, ADR-F05
- Evidence: `publish/feed.mjs` (`FEED_MIRRORS`), `README.md`

Context: Installed copies read a feed URL compiled into them, so renaming an app's feed or this repository could strand every install made before the rename.

Decision: **An app or repository rename keeps the old address answering until the last install has moved, and old feeds are frozen in place rather than removed.**

- An app rename writes its manifest to the old feed too, through `FEED_MIRRORS`, until the last old install is confirmed on the new feed; `console-latest` was mirrored until 2026-10-05 and stays frozen on that build.
- The repository rename relies on GitHub's redirect from `vaexcore-releases`, so no repository by that name may ever be created.
- Retired feeds (`suite-*`, the Electron `latest.yml` in `vaexbot-latest`) are kept by owner decision, and nothing publishes to them.
- Vaexil Studio is a new app, not a rename (owner, 2026-12-01): it gets its own `vaexil-studio-latest` feed, and the parked `studio-latest`, `pulse-latest` and `vaexbot-latest` feeds are frozen at their last builds without mirroring and without bridge releases.

Consequences: A straggler on an old build still updates onto the current app. `FEED_MIRRORS` is empty until the next rename needs it.

## ADR-004: The Private Feed Trusts A Signature, And Its Key Only Limits Access

- Status: accepted
- Decided: 2026-12-22 (owner approved the app update plan)
- Follows: ADR-A04
- Evidence: `updates/FORMAT.md`, `updates/worker/`, `updates/publish/`, `updates/vectors/`

Context: Apps will update from a private feed that keys inside the apps open. A key inside an app can be dug out, and the host or an account behind it can be broken into.

Decision: **Every manifest is signed with a key kept off the host, the signature covers the exact bytes and names the app, platform, version, size and SHA-256, and a per-app feed key is never what makes an update safe to install.**

- The Worker answers a request without that app's key as it answers one for something that does not exist, and holds only hashes of the keys.
- A publish replaces the manifest last, after the file reads back; a published version's file never changes; withdrawing puts the previous manifest back.

Consequences: A change to the format has to be read by every installed copy. The public feed stays until every app has moved.

<!-- central-adrs:start sha256=4a78c6667a2377fbc64750426ce0cb456e9d2b097694a8a5f789b417ea3f349c; generated by agentic-instructions scripts/adr-sync.mjs, do not edit by hand -->
## Central ADRs this repo follows

Copied from the central record (agentic-instructions `docs/architecture-decisions.md`, one file per ADR in its `docs/adr/<area>/`) by `scripts/adr-sync.mjs`. Change a decision there, never here: the next sync replaces this section. A local ADR proposes one for the fleet with a `- Proposed central: ADR-<letter>` line.

### ADR-F01: The Repository Registry Is The Technical Source Of Truth, With Platform-Aware Paths

Central file: `docs/adr/fleet/`

- Status: accepted
- Decided: 2026-05-23 (registry), 2026-07-18 (platform lifecycle), 2026-09-21 (platform-aware paths)
- Consolidated 2026-11-22 from ADR-0001, ADR-0006 and ADR-0030 (`docs/adr/archive/architecture-decisions-0001-0040.md`)
- Scope: `docs/repository-registry.json` and every registry-driven script
- Applies to: fleet

Context: JAMARQ has many active, parked, template, client-maintained, archived and retired repos, laid out differently on the Mac and on the Windows PCs. Agents need one technical source for lifecycle, paths, remotes, deploy model, dependency automation and security gates, and every tool needs to resolve a repo's path the same way on every machine.

Decision: **`docs/repository-registry.json` is the machine-readable source of truth.** Human docs may summarize or interpret it but never replace it.

- **Repo additions, retirements, lifecycle, deploy model and security gate changes update the registry first**, in the same PR as the docs that describe them.
- **Paths are platform-aware.** `platformOverrides.<platform>.path` replaces the default path on one platform, and the same overrides carry per-platform `status` and `securityGate`. Paths resolve in one place, `registryPathFor` / `repoPathFor` in `scripts/repo-paths.mjs`; no script reads `repo.path` itself. The validator requires an override path to be portable, to differ from the default, to stay under the default's top-level folder and to be unique per platform.
- **Lifecycle decides what work a repo gets.** Archived and retired repos get none. A `parked` repo is kept and secured but gets no feature work until the owner un-parks it.
- **Vaexil Simple Mod Framework is archived on every platform** (2026-11-13, replaced by Vaexil Mod Manager). On macOS it is never cloned, restored, inspected, built or indexed, and any live checkout is reported as drift. Immutable backup copies are not operational checkouts.

Consequences: Counts of operational repos are per platform. A sweep that reads `repo.path` directly reports false drift, so fleet sweeps go through the resolver (`docs/repository-registry.md`). The repository-registry rules in `AGENTS.md` restate this ADR.

### ADR-F02: Planning Lives In Central Markdown, Central Docs First

Central file: `docs/adr/fleet/`

- Status: accepted
- Decided: 2026-05-23; state files and plan pages added by the session workflow (`docs/session-workflow.md`); history files added 2026-11-23
- Consolidated 2026-11-22 from ADR-0002 and ADR-0003 (`docs/adr/archive/architecture-decisions-0001-0040.md`)
- Applies to: fleet

Context: Future work needs a backlog and priority model without adding external system dependencies, and portfolio context needs one home without a `PROJECT.md` and `RUNBOOK.md` churning in every repo.

Decision: **Plans and portfolio context live in Markdown, central first.**

- **Cross-repo work** is queued in `docs/deferred-work-queue.md` in the format Atlas reads. **Project work** lives in each project's `<prefix>-project-state.md` (Next Up cards) and its one plan page.
- **The plan page shows what is upcoming; project history lives in Markdown** (owner, 2026-11-23). Finished stages and the dated ledger go in `<prefix>-history.md` beside the state file, plain Markdown and never an Artifact, and the page's Done tab keeps only the last two weeks and links to it (`docs/project-plan-artifact.md`, "Where history lives").
- **Portfolio, brief, runbook, service, design and operating docs** live here in `agentic-instructions` first. A repo gets its own durable docs (an ADR file, a runbook) only when its context justifies them, and repo-local docs stay authoritative for implementation detail.
- **No GitHub Issues, Linear, Notion or other tracker** unless the owner chooses one; that choice supersedes this ADR and documents the migration.

Consequences: Planning stays portable and local, and Atlas can read all of it. Agents check the central docs before major work.

### ADR-F03: Security Exceptions Are Explicit And Expiring

Central file: `docs/adr/fleet/`

- Status: accepted
- Decided: 2026-05-23
- Consolidated 2026-11-22 from ADR-0004 (`docs/adr/archive/architecture-decisions-0001-0040.md`)
- Standard: `docs/security-advisory-decisions.md`; the Tauri rules are ADR-A05
- Applies to: fleet

Context: Some advisory paths can't be fully remediated without upstream fixes or unjustified replacements, and a gate that only warns stops being read.

Decision: **Active repos use `blocking` security gates when clean, or `blocking-with-exceptions` when narrow, documented, expiring, tool-specific exceptions remain.** No active repo uses `manual`. The fix is preferred over the exception.

Consequences: Every exception is reviewed before it expires, and `docs/security-advisory-decisions.md` remains the authority for each one. The `/advisory` skill and `scripts/security-exception-expiry-check.mjs` enforce the dates.

### ADR-F04: Two-Tier Dependabot Automation Across The Fleet

Central file: `docs/adr/fleet/`

- Status: accepted
- Decided: 2026-08-18; extended 2026-08-25, 2026-09-15 and 2026-11-01; Tier B merging on internal repos 2026-11-15
- Consolidated 2026-11-22 from ADR-0021 (`docs/adr/archive/architecture-decisions-0001-0040.md`)
- Standard: `docs/dependabot-automation.md`
- Applies to: fleet

Context: Dependency maintenance kept regressing into manual all-day sweeps across about 40 repos with different ecosystems and CI job names, and unattended merges of majors or of live, client or payment repos were unacceptable.

Decision: **Split the work by risk into two tiers.**

- **Tier A, GitHub-native auto-merge,** for semver minor and patch Dependabot PRs: the vendored `.github/workflows/dependabot-auto-merge.yml` (canonical copy in `templates/workflows/`) enables auto-merge, and the merge completes only once the repo's required checks pass. Every org repo in Tier A has `allow_auto_merge`, `delete_branch_on_merge` and branch protection with its own CI job required (`strict: false`, no required review, `enforce_admins: false`). `agentic-instructions` is excluded and stays human-reviewed.
- **Tier B, a prepare-and-merge resolver,** for what Tier A won't touch (majors, failing, blocked): it makes the minimal change, verifies with the repo's own scripts, and on internal repos merges after green checks (owner, 2026-11-15); elsewhere it labels `deps-ready-for-owner`. Deferrals escalate to `needs-owner-plan` on the third defer. It runs as an owner-installed local job.
- **The registry records each repo's tier** in `dependabot.autoMerge`.

Consequences: Routine updates merge on green CI with no owner step, and the owner's own merges to Tier A repos gate on CI too. Automated Dependabot merges after green checks need no owner yes (`AGENTS.md`, Git Branch Policy); any other merge does. A repo where Dependabot is unreliable documents its manual path in `docs/dependabot-automation.md` and the registry.

### ADR-F05: Apps Are Named JAMARQ <App>, Grouped By Purpose, And Folded Where They Belong Together

Central file: `docs/adr/fleet/`

- Status: accepted
- Decided: 2026-07-23 (categories), 2026-09-11 (Tenra retired), 2026-09-14 (naming), 2026-10-01 to 10-03 (folds and the shared pass), 2026-10-23 (Overlap)
- Consolidated 2026-11-22 from ADR-0005, ADR-0012, ADR-0024, ADR-0027 and ADR-0033 (`docs/adr/archive/architecture-decisions-0001-0040.md`)
- Scope: every app and site in the registry
- Applies to: fleet

Context: The portfolio grew through brand families (Tenra, Vaexcore, Toolworks) that implied divisions that never existed, apps were split before anyone used them, and a brand baked into an identifier turns every brand change into a contract migration.

Decision:

- **A person reads "JAMARQ <App>"; a machine reads the bare app name.** Display name, window title and `.app` name are `JAMARQ <App>`; registry `id`, runtime manifest `appId`, root package name and storage prefixes are `<app>`; handoff schema ids are `<app>.<artifact>.v1`; the bundle id is `com.jamarq.<app>`; the repo is `JAMARQ-Digital-LLC/<App>`.
- **Products with their own identity keep their own name** with no prefix: Vicina, CrossCurrent and the Vaexcore apps (ADR-A04). JAMARQ Overlap took the prefix by the owner's choice (2026-10-23).
- **Tenra is retired** as a brand and a workspace; no app carries it. Software is sold under JAMARQ. `tenra.dev` is an art site, with the old business site archived in its repo.
- **Every `Apps/` repo has a purpose category** (`appCategory`: Business, Community, Finance/Records, Gaming, Operations, Research, Utility), separate from workspace, ownership, brand and product line.
- **Apps fold where their functions belong together**, and stay separate where they don't, each for a stated reason. A fold renames inside the fold, archives the absorbed repo only after its successor merges, verifies and is installed, and moves its registry entry to `archive` in the same governance PR. Folding merges products, not shared infrastructure; the apps that remain stay alike behind the scenes.

Consequences:

- **A bundle id change is a migration** for any app that has shipped: it orphans identifier-keyed data and macOS permission grants and changes the Windows upgrade key, so a shipped app needs a migration note.
- **A renamed schema id is not aliased** unless a consumer holds stored payloads under the old id.
- **Renames are checked everywhere** a name appears, and history (the decision log, archived ADRs, dated notes) keeps the names it was written with.
- **The fold record** (nine folds, 2026-10-01 to 10-03) is in the archive under ADR-0033 and in the decision log.

### ADR-F06: Self-Hosted CI Runs On A Linux Pool On JASON-PC-2

Central file: `docs/adr/fleet/`

- Status: accepted
- Decided: 2026-09-12 and 2026-09-22; moved to JASON-PC-2 2026-10-07; cut to four runners 2026-11-17; Proxmox switchover planned 2026-11-21; light lane and label renamed 2026-11-23
- Consolidated 2026-11-22 from ADR-0032 (`docs/adr/archive/architecture-decisions-0001-0040.md`)
- Scope: every workflow in `JAMARQ-Digital-LLC` that runs on a self-hosted runner
- Runbooks: `docs/runner-pool-rules.md`, `docs/runner-host-proxmox-plan.md`
- Applies to: fleet

Context: Self-hosted jobs ran on Mac runners, and in September 2026 the org exhausted its included hosted minutes under a hard-stop budget.

Decision: **Self-hosted jobs run on a Linux pool on JASON-PC-2,** selected by role, not host: `[self-hosted, Linux, X64, jamarq-build]` for builds and `[self-hosted, Linux, X64, jamarq-light]` for quick jobs (`jamarq-build` was `jamarq-win` until 2026-11-23). The build runners carry both labels and two light runners, `jamarq-pc2-light-1` and `-2`, carry only `jamarq-light` (`docs/runner-host-jason-pc-2.md` lists them), all in one Hyper-V Ubuntu VM on its own NAT network with switch ACLs blocking the LAN and the host. Every movable hosted job in a private repo runs there.

- **Stays on GitHub-hosted runners:** public repos (the three Slint apps among them), the monitors that must outlive the pool, Windows and macOS jobs, the clean-image Tauri platform reviews, and deploy or release jobs.
- **A move to Proxmox is planned** (owner, 2026-11-21): six runners, `jamarq-pc2-1` to `-6`, in one Proxmox guest replace the Hyper-V VM. Until the switchover the Hyper-V pool is what runs, and the switchover PR amends this ADR.

Consequences:

- **CI does not build macOS app bundles;** that is a local step before a Mac release.
- **The runners share one machine,** so jobs never use fixed service ports, never install into a shared tool cache or system path, and allow for a loaded machine. Each runner has its own tool cache.
- **All runners offline at once means the host,** not the jobs. The fleet monitor runs every four hours.

### ADR-F07: Google APIs Sign In As The Owner, Not A Service Account

Central file: `docs/adr/fleet/`

- Status: accepted
- Decided: 2026-10-26
- Consolidated 2026-11-22 from ADR-0035 (`docs/adr/archive/architecture-decisions-0001-0040.md`)
- Applies to: fleet

Context: Reading Search Console and similar Google data was planned through service accounts with downloaded JSON keys. The organization enforces `iam.disableServiceAccountKeyCreation`, a downloaded key is a long-lived private key that works from anywhere, and each service account needs its own grant per property.

Decision: **Anything that would use a service account to reach Google data the owner can already reach signs in as the owner instead.**

- One OAuth client of type Desktop app per app or tool, in that app's own project.
- PKCE, the narrowest read scopes, `access_type=offline`, and a loopback redirect.
- The client file and refresh token live in the macOS Keychain for desktop apps, or the machine-local `~/.config/jamarq/*.env` store for a CLI (`docs/local-provider-access.md`), never in a repo, a CLI argument or a log.
- Disconnect revokes the token at Google.
- A service account is used only where no person can sign in, and that exception is the owner's call, recorded here.

Consequences: No key policy exceptions and no per-property grants. In Testing, Google ends a sign-in after 7 days, so apps say so plainly and offer Connect again. The `gsc` CLI's service-account key is still queued to move (`[gsc-owner-sign-in]`).

### ADR-F08: One Formatter Per Language

Central file: `docs/adr/fleet/`

- Status: accepted
- Decided: 2026-11-22
- Standard: `docs/design-product-standards.md`
- Scope: JAMARQ repositories
- Applies to: fleet

Context: The 2026-11-22 inventory of 45 operational Mac repos found ten using Prettier checks, 25 running ESLint, six running `cargo fmt --check` and 12 relying on `.editorconfig` alone. The fleet standards had no formatting rule. Triage had no Prettier config, and on 2026-11-12 a `prettier --write` pass turned two small fixes into 500- and 2,700-line diffs.

The owner considered Biome (partial, opt-in Astro and HTML support, new opt-in Markdown support, and the need to keep ESLint for Next.js rules), dprint (less familiar, downloads plugins on demand and has limited Astro coverage for the fleet's needs), and leaving formatting to editors (CI could not catch drift).

Decision: **Use Prettier for web files in repos that already have a `package.json`, and rustfmt for Rust.**

- **Web files.** Prettier formats TypeScript, JavaScript, JSON, CSS, Astro, Markdown and YAML. Use Prettier defaults in `.prettierrc`, with `proseWrap: "preserve"` explicit so Markdown prose keeps its line breaks while lists and tables can be normalized. Astro repos add `prettier-plugin-astro` and select the `astro` parser for `*.astro`.
- **Rust.** Run `cargo fmt --check` in each Rust repo's existing `lint` or `verify` step.
- **Linting.** Keep ESLint for lint rules, including Next.js rules. Where ESLint has layout rules, use `eslint-config-prettier` to disable rules that conflict with the formatter.
- **Node scope.** A repo without a `package.json`, such as a PowerShell, PHP-only or docs-only repo, keeps its existing toolchain for formatting.
- **Exclusions.** Keep generated and copied files out of formatter passes. In `.prettierignore`, include `docs/architecture-decisions.md` (its generated section has a SHA-256 record from `scripts/adr-sync.mjs`), `src/agent_kit/`, `src/agent-kit/`, copied pairing folders, `*.sha256`, lockfiles and build output. In `jamarq-agent-kit`, exclude the reference module folders as well to preserve the hashes consumers check. Keep copied Rust modules out of rustfmt's input too.
- **Adoption.** Use one format-only PR per repo. Provide `format` as `prettier --write .` and run `prettier --check .` through the existing `lint` or `verify` step. Use `format:check` when `lint` already runs ESLint. Add checks to the existing CI job and keep the PR free of behavior changes and unrelated edits.
- **Games.** Choose a GDScript formatter when the first game is promoted from prototype (`docs/game-dev-standard.md`).

Consequences: Most existing Prettier users already use the default style. DMARC Reports has a 100-column override, so the shared style keeps the smaller default configuration. The rollout in `[formatter-adoption]` begins after this ADR merges, and each repo waits for its ADR-sweep PR before adopting the formatter. CI can then flag drift through the repo's existing checks.

### ADR-A04: Vaexcore Apps: One Name Token, One Sign-In Held By Relay, One Release Feed

Central file: `docs/adr/apps/`

- Status: accepted
- Decided: 2026-09-11 (names), 2026-09-13 (sign-in and the feed), 2026-11-08 (`jamarq-releases`), 2026-11-14 (private feeds planned)
- Consolidated 2026-11-22 from ADR-0023, ADR-0025 and the feed parts of ADR-0026 (`docs/adr/archive/architecture-decisions-0001-0040.md`)
- Scope: vaexcore-studio, vaexcore-pulse, vaexbot, vaexcore-relay, jamarq-releases
- Review date: 2027-03-13
- Applies to: vaexcore-studio, vaexcore-pulse, vaexbot, vaexcore-relay, vaexcore-releases

Context: Each Vaexcore app carries about eight identity fields, and inconsistent spellings had already broken launches; getting one Twitch alert into Studio took a dozen steps across four places; and changes reached the owner's machine only by local rebuilds.

Decision:

- **Every identity field derives from one lowercase token per app:** contract id `vaexcore-<app>`, product name `vaexcore <app>`, executable `vaexcore-<app>.exe`, discovery file `vaexcore-<app>.json`, Cargo `vaexcore-<app>` / `vaexcore_<app>`, npm `@vaexcore/<app>-desktop`, bundle id `com.vaexcore.<app>`. Install directories are not unified. Vaexbot (Console with Vaexpoint folded in) is the recorded exception: product name `Vaexbot`, bundle id `com.vaexcore.vaexbot`, while its executable, contract id and discovery file keep the `vaexcore-console` names as the wire contract.
- **Relay holds the owner's platform accounts** and is the only place platform OAuth happens, for Twitch and Discord, with one consent and a shared Vaexcore bot. Apps reach each other only through pairing (ADR-A03); there is no shared suite credential.
- **Installed apps update from `JAMARQ-Digital-LLC/jamarq-releases`,** one feed per app (`<app>-latest` with `latest.json`, `latest.yml`, or the `plain` `release.json`), offered at startup and never silent. Releases follow ADR-A01: SemVer, only when the owner asks. The feed is planned to move to a private JAMARQ domain through R2 and a Worker with a per-app key.

Consequences: Changing a shipped bundle id is a migration (orphaned grants, a new Windows upgrade key), so identifiers moved once, on 2026-09-13, before any install had an update channel. The naming check was archived with `vaexcore-suite` and needs a live home. Installers are unsigned (no Authenticode) until signing lands; losing `TAURI_SIGNING_PRIVATE_KEY` strands every Tauri install, and `JAMARQ_RELEASES_TOKEN` is load-bearing.
<!-- central-adrs:end -->
