![Octopus: Multi-Agent Project Initializer & Memory Protocol](docs/assets/cover.jpg)

# Octopus (`octo`)

[![Version](https://img.shields.io/github/package-json/v/Dhanabhon/octo?label=version&color=0f5c5c)](CHANGELOG.md)
[![npm](https://img.shields.io/npm/v/octo-ai?color=cb3837)](https://www.npmjs.com/package/octo-ai)
[![CI](https://github.com/Dhanabhon/octo/actions/workflows/ci.yml/badge.svg)](https://github.com/Dhanabhon/octo/actions/workflows/ci.yml)
[![Docs](https://img.shields.io/badge/docs-manual-2b6cb0)](https://dhanabhon.github.io/octo/)
[![License: MIT](https://img.shields.io/badge/license-MIT-64748b)](LICENSE)

[Full manual (EN / ไทย)](https://dhanabhon.github.io/octo/) · [Use cases](https://dhanabhon.github.io/octo/#use-cases) · [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md)

`octo` is a file-based context window, role, and memory manager CLI for Antigravity, Claude Code, and Codex. It has no agent runtime, no LLM orchestrator engine, and no local web dashboard. All rules, tasks, issues, and memory live in plain Markdown and YAML under `AGENTS.md` and `.ai/`.

## Why I built octo

Every time I started a new project with AI coding tools, I hit the same routine. I would hash out an idea in Gemini, ChatGPT, or Claude, ask for a handoff prompt, and carry it into Antigravity, Claude Code, or Codex. Once work split across sessions, I kept re-explaining the same roles (orchestrator, coder, UX/UI, QA, security, DevOps) from scratch. If a chat ran long or I switched tools halfway through, the shared context broke because none of those tools share memory with each other.

I had no interest in building another agent runtime or competing with existing frameworks. I wanted something smaller: plain Markdown and YAML files checked into the repo, plus a tiny CLI to scaffold and check them. Keeping state in files means I can switch tools mid-project and pick up where I left off.

Picking the name took a quick comparison between Squid and Octopus. Squid was out immediately because of Squid Proxy. Octopus fit better anyway. An octopus has a central brain keeping track of the whole picture while independent nerve clusters run its eight arms in parallel, which is roughly how a human or orchestrator coordinates separate agent sessions. The cover mascot wearing a Thai *chada* came later, when I wanted a cute, minimal Japanese-style character that still looks clearly Thai.

> [!NOTE]
> I (Tom) built `octo` around my own workflow and pain points, not as a claim to the best way to run AI agents. If a plain file-based setup fits how you work, feel free to fork or adapt it to your own repos.

## How octo manages context windows

Long single-session chats degrade fast. Every turn resends the entire chat history, burning tokens on old output while the model slowly forgets your early rules. Treating a chat thread as both working RAM and long-term project storage is where most multi-step AI coding runs fall apart.

`octo` treats the context window as disposable RAM and `.ai/` as structured disk storage. Each session loads one role prompt, durable rules from `core.md`, a bounded `active-state.md` (under 250 lines and roughly 2,000 tokens), and one scoped `TASK-XXX.md` file. Verbose test transcripts go into gitignored `verification-*.txt` files, and finished milestones move to `archive/`. Running `code-reviewer` or `qa-edge-tester` in a fresh context window also removes the confirmation bias you get when an agent grades code it just wrote five seconds ago.

This setup has real trade-offs. Handing work across sessions is lossy if an agent forgets to write down *why* an approach failed in Handoff Notes. Cold-starting a fresh session takes 10 to 30 seconds to read rules and inspect files, and two coding sessions cannot edit the same working tree in parallel without separate git worktrees. For a two-line bug fix or typo, skip the roles and use a single chat. For multi-file work spanning days or switching between Antigravity, Claude Code, and Codex, keeping context small and on disk pays for itself quickly.

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/octo-workflow-diagram-dark.svg">
  <img alt="Workflow diagram showing how octo coordinates CLI commands, .ai/ files, and isolated role sessions" src="docs/assets/octo-workflow-diagram.svg">
</picture>

*[Open interactive workflow diagram](https://dhanabhon.github.io/octo/diagrams/octo-how-it-works.html)*

1. `octo init` (Terminal): Scaffolds `AGENTS.md`, `CLAUDE.md`, and `.ai/` (auto-detecting verification commands; use `--merge` on existing repos).
2. Plan (AI session): `orchestrator` and `advisor` scope requirements and create numbered tasks in `.ai/handoff/TASK-*.md` with an `owner` and `depends_on` list.
3. Dispatch (Terminal -> AI session): Paste prompts into one dedicated chat per role (`octo spawn coder --task TASK-001`, then `--next`), or run `octo spawn --auto` to execute ready tasks and `code-reviewer` checks sequentially via `agy`, `claude`, or `codex`.
4. Gate (AI session + Terminal): Each role runs Verification Gates before marking `review`. `code-reviewer` audits in a separate context window (`done` unlocks dependent tasks; `in_progress` triggers bounded rework). Risky actions pause at `status: hitl_required`, surfaced by `octo status`.
5. Compact (Terminal -> Orchestrator): At milestone end, `octo compact` promotes durable rules to `core.md`, archives completed work to `.ai/memory/archive/`, and resets `active-state.md`.

## Quick start

Requires [Bun](https://bun.sh) 1.x (recommended) or Node.js 22+.

```bash
# Run instantly without installing (Node.js 22+ or Bun)
npx octo-ai init --preset standard --merge
bunx octo-ai init --preset standard --merge

# Or install globally via npm or Bun (provides both `octo` and `octo-ai`)
npm install -g octo-ai
bun add -g octo-ai

# Or install latest main from GitHub via Bun
bun add -g github:Dhanabhon/octo

# Check workspace & Git hygiene anytime
cd your-project
octo status
octo doctor
```

To run from a local clone instead: `bun install && bun run src/index.ts --help` (or `npm run build && node bin/octo.mjs --help`).

## Commands

| Command | Purpose | Key flags |
| --- | --- | --- |
| `octo init` | Scaffold `.ai/` & root docs, auto-detect preset/verify commands, or scale/sync templates | `--preset solo\|standard\|full\|auto`, `--tool`, `--templates <dir>`, `--merge`, `--upgrade`, `--prune-roles`, `--dry-run`, `--force`, `--yes` |
| `octo new <kind> [title]` | Create next numbered `task`, `issue`, or `adr` with YAML frontmatter | `--owner`, `--priority`, `--severity`, `--depends-on`, `--dry-run` |
| `octo spawn [role]` | Copy role prompt, launch one CLI session, or auto-run the task queue | `--task`, `--tool`, `--next`, `--run`, `--auto`, `--dry-run`, `--max-retries`, `--no-review`, `--advise-hitl`, `--model`, `--raw` |
| `octo status` | Show ready vs. waiting tasks, HITL queue, open issues, and memory health | `--hitl`, `--all`, `--json` |
| `octo compact` | Generate a compaction prompt to archive completed work and trim working memory | |
| `octo doctor` | Validate frontmatter, dependency cycles, role sync, and stale Git branches/worktrees | `--strict`, `--json` |
| `octo version` | Show installed version, commit hash, runtime, and latest GitHub status | `--no-check`, `--json`, `-v` |
| `octo update` | Self-update `octo` to the latest commit on GitHub | `--check`, `--dry-run`, `--force`, `--ref` |

See the [full CLI reference](https://dhanabhon.github.io/octo/#commands) for every option and workflow detail.

```bash
# Common examples
octo new task "Add PDF export" --owner coder --priority high --depends-on TASK-001
octo spawn coder --task TASK-002 --tool claude          # Open a role chat room
octo spawn coder --task TASK-003 --tool claude --next   # Next task in the same room
octo spawn --auto --dry-run                             # Preview dependency queue
octo spawn --auto --tool codex --advise-hitl            # Auto-run ready tasks + reviews
octo init --preset auto                                 # Pick solo/standard/full automatically
octo init --preset auto --merge --tool claude           # Onboard an existing repo with default tool
octo init --upgrade                                     # Sync latest role templates safely
octo init --preset solo --upgrade --prune-roles --dry-run  # Preview safe downgrade
```

Headless runs (`--run` / `--auto`) use `agy --mode auto --sandbox` for Antigravity, `codex exec -s workspace-write` for Codex, and `claude --permission-mode acceptEdits` for Claude Code.
If a headless session exits without advancing task status (for example, on org-managed Antigravity accounts or Claude Code shell commands), add scoped `permissions.allow` rules in that CLI's `settings.json` or pass `--tool codex`.
When onboarding an existing repository with `octo init --merge`, the generated `<!-- OCTO_START -->` block explicitly defers to stricter repository rules (such as `RULES.md`), so teams can also adopt `octo` purely as a lightweight memory and Git hygiene layer (`.ai/memory/`, `octo status`, `octo doctor`, `octo compact`).

### Command safety during active sessions

- **Safe anytime (read-only):** `octo status`, `octo doctor`, `octo version`, `octo compact` (copies prompt only), `octo spawn <role>` without `--run`/`--auto`, and any command with `--dry-run` or `--check`.
- **Wait for idle session:** `octo new task|issue|adr`, `octo init --merge|--upgrade|--prune-roles` (preview with `--dry-run` first), and `octo update`.
- **Avoid during active edits:** `octo spawn <role> --run` and `octo spawn --auto` (use a separate `git worktree` if running in parallel), and never run `octo init --force` on an active repository (overwrites `AGENTS.md`, `CLAUDE.md`, root docs, and `.ai/memory/*`).

### Role presets

| Preset | Roles | Included |
| --- | --- | --- |
| `solo` | 4 | `orchestrator`, `coder`, `ux-ui`, `qa-edge-tester` |
| `standard` | 7 | `solo` + `security-redteam`, `code-reviewer`, `advisor` |
| `full` | 9 | `standard` + `architect`, `devops` |

### Custom and team templates

Share organization-wide role prompts or contract templates without forking `octo`. Pass `--templates <dir>` to `octo init`, set `OCTO_TEMPLATES_DIR`, or place files in `~/.config/octo/templates/` (`$XDG_CONFIG_HOME/octo/templates`):

```text
team-templates/
├── contracts/task-template.md   # Overrides built-in task contract
└── roles/
    ├── coder.md                 # Overrides built-in coder when active in preset
    └── data-engineer.md         # Adds a custom team role to .ai/roles/ and config.yaml
```

Built-in overrides apply only to roles active in the chosen preset or config. Extra `.md` files under `roles/` are registered as custom team roles and stay in sync when you run `octo init --upgrade --templates <dir>`.

## Workspace layout

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/octo-init-diagram-dark.svg">
  <img alt="Architecture diagram of files scaffolded by octo init" src="docs/assets/octo-init-diagram.svg">
</picture>

*[Open interactive scaffold diagram](https://dhanabhon.github.io/octo/diagrams/octo-init.html)*

```text
<project>/
├── AGENTS.md              # Rules, Verification Gates, Autonomy Matrix
├── CLAUDE.md              # 1-line pointer for Claude Code
├── BRIEF.md               # Problem, goals, non-goals
├── DESIGN.md              # User flows, UI/UX, error states
├── ARCHITECTURE.md        # Module boundaries and invariants
└── .ai/
    ├── .gitignore         # Ignores local raw logs (handoff/*.txt, *.log)
    ├── config.yaml        # Preset, roles, memory thresholds, verify commands
    ├── memory/            # core.md, active-state.md, archive/
    ├── roles/             # Prompts for the selected preset only
    ├── contracts/         # task, issue, and adr templates
    ├── handoff/           # Active & completed TASK-*.md files
    ├── issues/            # Bug, edge-case, and security ISSUE-*.md files
    └── adr/               # Architecture Decision Records
```

## Autonomy matrix

| Tier | Scope |
| --- | --- |
| Autonomous | Reading files, coding in a feature branch, running tests/lint, updating `.ai/handoff/`, `.ai/issues/`, and `active-state.md`, and cleaning up verified merged branches (`git branch -d`, never `-D`) or temporary `git worktree` directories after merging into `main`. |
| Inform | Adding dependencies, refactoring folder layout, editing `DESIGN.md`. |
| HITL required | DB schemas or migrations, deleting real data or critical files, handling secrets or API keys, deploying to production. |

## License

MIT
