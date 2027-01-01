# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.5.1] - 2027-01-02

### Added
- `octo init --tool <antigravity|claude|codex>` flag and optional `Default AI tool` selection in the interactive wizard to save `default_tool` directly into `.ai/config.yaml`.
- Offline `[git/behind-upstream]` warning in `octo doctor` when local `main`/`master` lags behind `origin/<trunk>` (reads local refs only, no network call).

### Changed
- Deduplicated JS/pnpm/Turborepo/Nx workspace verification detection in `detectVerificationCommands` so sub-package `lint`, `test`, `typecheck`, and `build` scripts are skipped when root scripts already cover them (mixed-stack nested UI checks such as Rust/Tauri remain unchanged).
- Updated `octo spawn orchestrator` (starter and `--next`) prompts to confirm reported verification results from implementing/reviewing roles instead of instructing Orchestrator to run full test suites itself.
- Added an explicit precedence note inside the merged `<!-- OCTO_START -->` block of `AGENTS.md` stating that stricter existing repository rules always override `octo` defaults.
- Updated `EXISTING_PROJECT_BOOTSTRAP_PROMPT` to link to existing design/architecture docs as pointers rather than creating a competing source of truth.
- Updated `octo doctor` `[git/active-worktree]` warnings to report commits ahead of trunk and warn explicitly against deleting unmerged or unpushed work.
- Updated `docs/index.html` and `README.md` with `octo init --tool`, Memory & Hygiene Layer onboarding guidance, and active-session command safety.

### Fixed
- Read short Git commit SHAs directly from `.git` in `detectLocalInstall()` without spawning `git`, and hardened `execCapture()` timeouts with `spawn` (`stdio: ['ignore', 'pipe', 'pipe']`, `windowsHide: true`, explicit `setTimeout` kill) to prevent Windows/Bun hangs.

## [0.5.0] - 2027-01-01

### Added
- Deterministic preset auto-recommendation via `octo init --preset auto`: scans repository size, monorepo/workspace files, infra/CI setup, and DB/app directories to select `solo`, `standard`, or `full` (resolving to a concrete preset in `.ai/config.yaml` and printing clear reasons). Empty/greenfield repos default to `standard`.
- Smart interactive preset recommendation in the `octo init` wizard, pre-selecting the detected preset with a `(Recommended)` label.
- Safe preset scaling down via `octo init --preset <tier> --upgrade --prune-roles`: removes unused built-in roles from `.ai/config.yaml` and `.ai/roles/` while preserving custom team roles and `.ai/memory/`, and blocks pruning whenever active tasks (`status != done`) or open issues still reference a role being removed.
- Cross-runtime v0.5 test suite (`tests/v05.test.ts`) covering `recommendPreset`, `--preset auto`, `--prune-roles` guards, dry-run preview, custom role preservation, and `octo doctor` compatibility.

## [0.4.2] - 2026-12-31

### Added
- Cross-platform CI matrix in `.github/workflows/ci.yml` covering Linux (`ubuntu-latest`), macOS (`macos-latest`), and Windows (`windows-latest`) on both Bun and Node.js 22.
- npm-aware `octo update` for `package` installs: runs `npm install -g octo-ai@latest` (or `bun add -g octo-ai@latest` for Bun global npm paths), plus unit coverage for update command selection.

### Fixed
- Windows-safe TypeScript build invocation in `scripts/build.mjs` (runs `node_modules/typescript/bin/tsc` directly via Node without `.cmd` shell wrappers) and `.cmd` shim handling in `runInheritedCommand`.
- Increased Git command timeouts in `execCapture` and `octo doctor` to reduce flakiness on slower Windows runners.

## [0.4.1] - 2026-12-31

### Changed
- Renamed the npm package from `octo` (already taken on npm) to `octo-ai` while exposing both `octo` and `octo-ai` CLI binaries for seamless `npx octo-ai` / `bunx octo-ai` and global usage.
- Updated `octo update` hints and release tarball URLs to reference `octo-ai`.

### Fixed
- Fixed optional `Publish to npm` guard in `.github/workflows/release.yml` to check `NODE_AUTH_TOKEN` inside the shell step instead of a step-level `if: env.NPM_TOKEN != ''`.

## [0.4.0] - 2026-12-31

### Added
- Portable Node.js 22+ and Bun distribution build (`tsconfig.build.json`, `scripts/build.mjs`, `bin/octo.mjs`) emitting prebuilt ESM JS plus templates to `dist/`, with `npm run build`, `prepare`, and `prepack` scripts for clean `node_modules` execution without TypeScript type-stripping limitations.
- Automated tag-driven GitHub Releases workflow (`.github/workflows/release.yml`) with Git SHA-256-safe tag checkout, full Bun + Node.js 22 verification, packed tarball smoke testing inside `node_modules`, release notes extracted from `CHANGELOG.md`, and optional `NPM_TOKEN`-gated `npm publish`.
- Custom and team template/role overrides for `octo init` via `--templates <dir>`, `OCTO_TEMPLATES_DIR`, or `~/.config/octo/templates/` (`$XDG_CONFIG_HOME/octo/templates`), overriding active built-in templates and registering custom team roles in `.ai/roles/`, `.ai/config.yaml`, and `AGENTS.md`.
- Cross-runtime v0.4 test suite (`tests/v04.test.ts`) covering override resolution precedence, custom roles, `--upgrade` sync, `octo doctor` compatibility, and the portable `bin/octo.mjs` entrypoint.

### Changed
- Updated CI (`.github/workflows/ci.yml`) to build `dist/` and smoke-test `bin/octo.mjs` on both Bun and Node.js 22.
- Expanded `octo update` hints for package installs when Bun is unavailable, and widened global Bun commit detection to match scoped GitHub specs.

## [0.3.1] - 2026-12-28

### Fixed
- Antigravity (`agy`) headless launcher now runs with `--mode auto --sandbox` instead of `--mode accept-edits`, allowing workspace edits and sandboxed terminal commands without `--dangerously-skip-permissions`.
- `octo spawn --auto` now prints tool-specific permission hints when an Antigravity or Claude Code session exits `0` without updating task status.

## [0.3.0] - 2026-12-27

### Added
- `octo new <task|issue|adr> [title]` (`--owner`, `--priority`, `--severity`, `--depends-on`, `--created-by`, `--dry-run`) to generate sequential numbered contracts (`TASK-XXX.md`, `ISSUE-XXX.md`, `ADR-XXX.md`) with pre-filled YAML frontmatter.
- Dependency-aware `octo status` (`--hitl`, `--json`, `--all`): separates `todo` tasks into `ready` vs. `waiting on depends_on`, collapses long `done` lists to the latest 5 by default, and adds focused `--hitl` and machine-readable `--json` modes.
- `octo doctor` (`--json`, `--strict`) to validate `.ai/config.yaml`, `AGENTS.md` / `CLAUDE.md` pointers, role-vs-config mismatches, duplicate IDs, broken or circular `depends_on` graphs, bloated handoff files, and lingering merged Git branches or linked `git worktree` directories occupying disk space.
- Post-merge Git branch and worktree cleanup rules (`git branch -d`, never `-D`, plus `git worktree remove` / `prune` within the merge task itself) across `AGENTS.md`, `coder.md`, `orchestrator.md`, and `octo spawn` prompts.

### Fixed
- `octo init --upgrade` and `--merge` now preserve custom project-specific `### Autonomy Matrix` rules inside existing `<!-- OCTO_START --> ... <!-- OCTO_END -->` blocks.

## [0.2.1] - 2026-12-27

### Added
- Existing-project auto-detection in `octo init` (`src/core/detect.ts`): detects verification commands across root and nested workspace manifests (`package.json`, `apps/*/ui/package.json`, `Cargo.toml`, `pyproject.toml`, `go.mod`) and prints a ready-to-paste bootstrap prompt on non-empty repositories.
- `octo init --dry-run` to preview `CREATE` / `MERGE` / `UPDATE` / `SKIP` actions without writing files.
- `octo init --merge` to safely append or update `<!-- OCTO_START --> ... <!-- OCTO_END -->` governance blocks in existing `AGENTS.md` and `CLAUDE.md` files without touching other rules.
- Preset upgrade and safe template sync (`octo init [--preset <tier>] --upgrade`): adds new preset roles, syncs `.ai/config.yaml`, and refreshes built-in `.ai/roles/`, `.ai/contracts/`, and `.ai/.gitignore` without overwriting project docs or `.ai/memory/`.
- Governance check in `octo spawn` warning on `stderr` when `AGENTS.md` is missing an `octo` `.ai/` pointer or Autonomy Matrix section.
- Cross-runtime automated test suite (`tests/core.test.ts`, `tests/commands.test.ts`) running natively on both `bun test` and `node --test` (Node.js 22+), plus GitHub Actions CI (`.github/workflows/ci.yml`).
- Added Context Window Management overview (RAM-vs-disk model, trade-offs, and when to skip multi-role overhead) and `How it works` workflow section with interactive HTML diagram viewers (`docs/diagrams/octo-init.html`, `docs/diagrams/octo-how-it-works.html`) and dual-theme SVG diagrams (`docs/assets/octo-workflow-diagram*.svg`) to `docs/index.html` and `README.md`, and updated repository description.

## [0.2.0] - 2026-12-27

### Added
- `octo version` (`--no-check`, `--json`, `--ref`, plus `-v / --version`) and `octo update` (`--check`, `--dry-run`, `--force`, `--ref`) commands to inspect installed version/commit metadata and self-update directly from GitHub.
- Bilingual (Thai/English) GitHub Pages documentation manual under `docs/`.
- Fresh-session launcher in `octo spawn`: `--run` (via `agy`, `claude`, or `codex` CLI), `--dry-run`, `--raw`, `--model <model>`, optional `default_tool` in `.ai/config.yaml`, and recursion guards (`OCTO_SPAWN_DEPTH`, `OCTO_SPAWN_ROLE`).
- Persistent role-room continuation flag `octo spawn <role> [--task <id>] --next` plus `1 Role = 1 Chat Room` milestone-compaction workflow across templates and docs.
- Promoted `advisor` into the `standard` preset (7 roles) and expanded `advisor.md` as a multi-disciplinary consultant, **Domain Specialist** for feature brainstorming, and 1-minute plain-language HITL decision translator.
- Deterministic file-based Auto-Queue Runner in `octo spawn --auto`: resolves ready `.ai/handoff/` tasks by `depends_on` and priority, dispatches isolated CLI sessions (`agy`, `claude`, `codex`), runs automatic `code-reviewer` checks with bounded rework retries (`--max-retries`, `--max-tasks`, `--no-review`, `--advise-hitl`), and previews dependency plans via `octo spawn --auto --dry-run`.
- Context and memory anti-bloat hygiene: scaffolded `.ai/.gitignore` (ignoring `handoff/*.txt` and `handoff/*.log`), tightened prompts/templates to keep `TASK-*.md` Handoff Notes under ~150 lines with raw logs redirected to `verification-*.txt`, and added pruning guidance for already-`done` tasks in `.ai/memory/active-state.md`.

## [0.1.0] - 2026-12-26

### Added
- **`octo` CLI** (`src/index.ts`) built with `commander`, runnable directly in both Bun and Node.js 22+ (zero-runtime ESM TypeScript with explicit `.ts` imports).
- **4 MVP commands** (`src/commands/`):
  - `octo init [--preset solo|standard|full] [--force] [--name <name>] [--verify <command>] [-y, --yes]` — interactive `@clack/prompts` wizard with non-TTY/`--yes` fallback, preset role filtering, and safe skip-by-default unless `--force` is passed.
  - `octo spawn <role> [--task <id>] [--tool antigravity|claude|codex]` — validates role and optional handoff task, prints a self-contained session starter prompt to `stdout`, and copies it to the clipboard via `clipboardy`.
  - `octo status` — scans `.ai/handoff/*.md` and `.ai/issues/*.md` YAML frontmatter, displays tasks by status, highlights the **HITL Attention Queue**, summarizes open issues by severity, and reports `.ai/memory/active-state.md` health.
  - `octo compact` — checks `.ai/memory/active-state.md` line/token thresholds, suggests the next `.ai/memory/archive/milestone-XX.md` file, prints a structured compaction prompt, and copies it to the clipboard.
- **Core utilities** (`src/core/`):
  - `config.ts` — preset/role/tool definitions, validators, and `.ai/config.yaml` load/save helpers.
  - `frontmatter.ts` — `gray-matter` parsing with `Date` normalization, safe identifier checks, and task lookup.
  - `memory.ts` — line counting, rough token estimation (`ceil(chars / 4)`), and archive numbering.
  - `scaffold.ts` — template resolution via `import.meta.url`, variable substitution, and non-destructive scaffolding.
- **Templates** (`src/templates/`):
  - Root docs: `AGENTS.md` (with Verification Gates and 🟢/🟡/🔴 Autonomy Matrix), 1-line `CLAUDE.md` pointer, `BRIEF.md`, `DESIGN.md`, and `ARCHITECTURE.md`.
  - Config & memory: `.ai/config.yaml`, `.ai/memory/core.md`, and `.ai/memory/active-state.md`.
  - 9 role prompts: `orchestrator`, `coder`, `ux-ui`, `qa-edge-tester`, `security-redteam`, `code-reviewer`, `architect`, `devops`, and `advisor` (mapped to `solo`, `standard`, and `full` presets).
  - Contracts: `task-template.md`, `issue-template.md`, and `adr-template.md`.
- **Repository setup & docs**: `AGENTS.md`, `README.md`, `CHANGELOG.md`, `.gitignore`, `package.json`, and strict `tsconfig.json`.
