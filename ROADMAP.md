# Roadmap

This document tracks the planned direction for **Octopus (`octo`)** from `v0.1.0` to `v1.0.0`.

## Guiding principles

- **Zero-runtime:** `octo` is a file-based scaffolder, prompt generator, status scanner, and memory-compaction helper. It stays out of the execution loop.
- **File-based single source of truth:** All rules, task state, issues, ADRs, and memory live in plain Markdown and YAML under `AGENTS.md` and `.ai/`.
- **Safe by default:** Existing user project files are never overwritten without explicit intent (`--force` or a dedicated merge mode).
- **Cross-tool portability:** Work cleanly with Antigravity, Claude Code, and Codex so you can switch tools mid-project without losing context.

## v0.1.0 (Shipped)

- [x] Four MVP commands: `init`, `spawn`, `status`, and `compact`
- [x] Three role presets (`solo`, `standard`, `full`) and 9 role prompts
- [x] Root docs (`AGENTS.md`, 1-line `CLAUDE.md` pointer, `BRIEF.md`, `DESIGN.md`, `ARCHITECTURE.md`) and `.ai/` workspace structure
- [x] YAML frontmatter contracts for tasks, issues, and ADRs
- [x] Autonomy Matrix (`Autonomous` / `Inform` / `HITL Required`) and Verification Gates
- [x] Direct ESM execution in both Bun and Node.js 22+
- [x] Bilingual GitHub Pages manual (`docs/`) and `CHANGELOG.md`

## v0.2: Existing-project ergonomics, tests, and CI (Shipped)

- [x] Auto-detect verification commands from existing project manifests at both the root and common nested workspace/app directories (for example `Cargo.toml` + `apps/*/ui/package.json`, `pyproject.toml`, `go.mod`) during `octo init`
- [x] Detect non-empty repositories during `octo init` and provide a ready-to-paste bootstrap prompt so an agent can backfill `BRIEF.md`, `DESIGN.md`, `ARCHITECTURE.md`, `core.md`, and `active-state.md` from real code
- [x] Support `octo init --dry-run` to preview `CREATE` vs. `SKIP` files on existing repositories before writing
- [x] Safe `--merge` mode for existing `AGENTS.md` and `CLAUDE.md` files using marker blocks (`<!-- OCTO_START -->` / `<!-- OCTO_END -->`) so `octo` coexists with existing rules and other tool blocks
- [x] Warn in `octo spawn` when an existing `AGENTS.md` does not yet contain an `octo` Autonomy Matrix or `.ai/` pointer section
- [x] Add `octo spawn ... --run` for CLI tools (`agy` / `claude` / `codex`) to launch a fresh terminal session directly with the starter prompt
- [x] Add deterministic file-based queue runner (`octo spawn --auto` / `--dry-run`) dispatching ready tasks by `depends_on` and priority with automatic `code-reviewer` checks and bounded rework retries
- [x] Add `octo version` and `octo update` commands to inspect installed commit/version status and self-update from GitHub
- [x] Preset upgrade path (`octo init --preset <tier> --upgrade`) that adds new roles, refreshes built-in role/contract templates safely, and keeps `.ai/config.yaml` in sync without touching project docs or memory
- [x] Automated unit and integration test suite (`bun test` and `node --test`) covering core utilities, CLI commands, and edge cases
- [x] GitHub Actions CI running typecheck and tests on both Bun and Node.js 22+

## v0.3: Workflow quality-of-life and diagnostics (Shipped)

- [x] `octo new task|issue|adr` to generate numbered files (`TASK-XXX.md`, `ISSUE-XXX.md`, `ADR-XXX.md`) with timestamps and owner pre-filled
- [x] Dependency-aware `octo status` highlighting ready tasks vs. dependency-blocked tasks (plus compact `done` preview and `--all`)
- [x] `--hitl` and `--json` output flags for `octo status`
- [x] `octo doctor` to validate YAML frontmatter, broken/circular `depends_on` references, config-vs-file role mismatches, `CLAUDE.md` pointer integrity, and lingering merged Git branches / stale `git worktree` checkouts
- [x] Post-merge Git cleanup rules (`git branch -d` and `git worktree remove` / `prune`) baked into scaffolded governance and role templates

## v0.4: Distribution and team reuse (Shipped)

- [x] Published `octo-ai` on npm (exposing both `octo` and `octo-ai`) with a portable Node.js 22+ / Bun build (`dist/` + `bin/octo.mjs`) for `npx octo-ai` / `bunx octo-ai` / `npm install -g octo-ai`
- [x] Automated GitHub Releases and npm publishing driven by git tags (`.github/workflows/release.yml` with `NPM_TOKEN`)
- [x] Support for custom/team template and role overrides (`--templates`, `OCTO_TEMPLATES_DIR`, `~/.config/octo/templates/`)
- [x] Cross-platform CI matrix covering Linux, macOS, and Windows on both Bun and Node.js 22+

## v0.5: Adaptive presets and safe scaling (Shipped)

- [x] Deterministic `--preset auto` recommendation (`solo` / `standard` / `full`) based on repo size, monorepo/workspace, DB, and infra/CI signals, with smart `(Recommended)` pre-selection in the interactive wizard
- [x] Safe preset scaling down with `--upgrade --prune-roles`, blocking removal when active tasks or open issues still own a pruned role while preserving custom team roles and `.ai/memory/`

## Graduation criteria for v1.0.0

`octo` moves to `v1.0.0` when the protocol and tooling prove stable in real use, not based on feature count alone:

1. **Frozen contracts:** `.ai/config.yaml`, YAML frontmatter schemas (`task`, `issue`, `adr`), and core CLI flags are stable (`version: "1.0"` with a clear `0.x` migration path).
2. **Real-world dogfooding:** Used across 3 to 5 real projects (both greenfield and existing private/internal projects) with Antigravity, Claude Code, and Codex through full `init` -> `spawn` -> `hitl_required` -> `status` -> `compact` cycles.
3. **Reliability and CI:** Cross-platform automated test suite passing in CI on both Bun and Node.js 22+.
4. **Distribution and docs:** Single-command install works out of the box, and `README.md`, `CHANGELOG.md`, and the GitHub Pages manual match actual behavior.

## Non-goals

- Building a built-in LLM orchestrator or agent runtime loop
- Running a local web dashboard server
