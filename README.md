![Octopus — Multi-Agent Project Initializer & Memory Protocol](docs/assets/cover.jpg)

# Octopus (`octo`) v0.1

Lightweight, file-based multi-agent project scaffolder and memory protocol CLI for **Antigravity**, **Claude Code**, and **Codex**.

📖 **Documentation:** https://dhanabhon.github.io/octo/

- **Zero-runtime:** No agent engine, LLM orchestrator, or web dashboard.
- **Single source of truth:** Plain Markdown and YAML under `AGENTS.md` and `.ai/`.
- **Safe by default:** Never overwrites existing files without `--force`.

## Requirements
- [Bun](https://bun.sh) 1.x (recommended) or Node.js 22+.

## Quick Start

```bash
bun install
bun run typecheck

# Run directly from source
bun run src/index.ts --help

# Or link globally as `octo`
bun link
octo --help
```

## Commands

### `octo init [--preset solo|standard|full] [--force] [--name <name>] [--verify <cmd>] [-y, --yes]`
Scaffolds `AGENTS.md`, `CLAUDE.md`, `BRIEF.md`, `DESIGN.md`, `ARCHITECTURE.md`, and `.ai/` structure.
Runs an interactive `@clack/prompts` wizard in TTY terminals; falls back to flags/defaults in non-interactive shells or when `--yes` is passed.

| Preset | Included Roles |
| --- | --- |
| `solo` | `orchestrator`, `coder`, `ux-ui`, `qa-edge-tester` |
| `standard` | `solo` + `security-redteam`, `code-reviewer` |
| `full` | `standard` + `architect`, `devops`, `advisor` |

Existing files are skipped unless `--force` is passed.

### `octo spawn <role> [--task <id>] [--tool antigravity|claude|codex]`
Validates `.ai/roles/<role>.md` (and optional `.ai/handoff/<task>.md`), prints a concise self-contained session starter prompt to `stdout`, and copies it to the clipboard.

```bash
octo spawn coder --task TASK-001 --tool claude
```

### `octo status`
Scans `.ai/handoff/*.md` and `.ai/issues/*.md` YAML frontmatter and reports:
- Tasks grouped by status (`todo`, `in_progress`, `review`, `blocked`, `hitl_required`, `done`)
- Highlighted **HITL Attention Queue**
- Open issues count by severity (`critical`, `high`, `medium`, `low`)
- **Memory Health** for `.ai/memory/active-state.md` (warns if above thresholds, default `250` lines / `~2,000` tokens)

### `octo compact`
Checks `.ai/memory/active-state.md` metrics, prints a structured compaction prompt instructing the Orchestrator/Scribe agent to promote permanent decisions to `.ai/memory/core.md` and archive completed items to `.ai/memory/archive/milestone-XX.md`, and copies it to the clipboard.

## Scaffolded Project Layout

```text
<project>/
├── AGENTS.md
├── CLAUDE.md
├── BRIEF.md
├── DESIGN.md
├── ARCHITECTURE.md
└── .ai/
    ├── config.yaml
    ├── memory/
    │   ├── core.md
    │   ├── active-state.md
    │   └── archive/
    ├── roles/
    ├── contracts/
    │   ├── task-template.md
    │   ├── issue-template.md
    │   └── adr-template.md
    ├── handoff/
    ├── issues/
    └── adr/
```

## Autonomy Matrix
- 🟢 **Autonomous:** Reading files, coding in a feature branch, running tests/lint, updating `.ai/handoff/`, `.ai/issues/`, and `.ai/memory/active-state.md`.
- 🟡 **Inform:** Adding dependencies, refactoring folder layout, editing `DESIGN.md`.
- 🔴 **HITL Required:** DB schema/migrations, deleting real data/critical files, handling secrets/API keys, deploying to production.

## License
MIT
