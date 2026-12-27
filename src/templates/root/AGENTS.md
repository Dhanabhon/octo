# {{PROJECT_NAME}} — Agent Operating Rules

Preset: `{{PRESET}}`

## Source of Truth
- `BRIEF.md` — Problem statement, goals, non-goals, and constraints.
- `DESIGN.md` — User flows, UI/UX guidelines, and edge/error/empty states.
- `ARCHITECTURE.md` — System boundaries, data flow, and key invariants.
- `.ai/memory/core.md` — Permanent rules, stack, and promoted architecture decisions.
- `.ai/memory/active-state.md` — Short-term working memory (<250 lines).
- `.ai/handoff/` — Active and completed task contracts.
- `.ai/issues/` — Bug, edge-case, and security issue reports.
- `.ai/adr/` — Architecture Decision Records.

## Session Protocol
1. **Start:** Read `AGENTS.md`, your role prompt (`.ai/roles/<role>.md`), `.ai/memory/core.md`, `.ai/memory/active-state.md`, and the assigned handoff file in `.ai/handoff/` (if any).
2. **Execute:** Stay within scope and honor the Autonomy Matrix below.
3. **Verify:** Run Verification Gates before moving any task to `review` or `done`.
4. **End:** Update task/issue YAML frontmatter (`status`, `updated_at`), record concise handoff notes, and update `.ai/memory/active-state.md`.
5. **Stop at role boundary (`1 Role = 1 Chat Room`):** Keep one dedicated context window per role. Never execute another role's task in your current chat; end with `octo spawn <role> --task <id>` (new role room) or `octo spawn <role> --task <id> --next` (existing role room). Compact memory (`octo compact` + chat `/compact` or room reset) per milestone.

## Verification Gates
Run before marking any task `review` or `done`:

{{VERIFICATION_COMMANDS}}

Summarize each command's exit code and pass/fail counts in Handoff Notes. Redirect verbose raw logs to local ignored `.ai/handoff/verification-*.txt` files instead of pasting long transcripts into `TASK-*.md`. If a check cannot be run, note why explicitly in the handoff file and leave the task in `blocked` or `in_progress`.

## Autonomy Matrix
- 🟢 **Autonomous (No approval needed):** Reading files, coding in feature branch, running tests/lint, updating `.ai/handoff/`, `.ai/issues/`, and `.ai/memory/active-state.md`, and cleaning up already-merged feature branches (`git branch -d`, never `-D`) or temporary `git worktree` directories immediately after an authorized merge into `main`.
- 🟡 **Inform (Do & report):** Adding new dependencies, refactoring folder layout, editing `DESIGN.md`.
- 🔴 **HITL Required (Stop and ask human):** Modifying DB schema/migrations, deleting real data/critical files, handling secrets/API keys, deploying to production. Set task `status: hitl_required` and document the exact decision needed.

## Memory Hygiene
- Keep `.ai/memory/active-state.md` concise and under **250 lines (~2,000 tokens)**.
- Prune verbose details of already-`done` tasks out of `Current Focus` so working memory stays focused on in-flight work and blockers.
- Keep Handoff Notes in `.ai/handoff/TASK-*.md` under ~150 lines (store raw terminal logs in `.ai/handoff/verification-*.txt`).
- Check health with `octo status`.
- When approaching limits, run `octo compact` to promote permanent decisions to `.ai/memory/core.md` and archive completed items to `.ai/memory/archive/`.

## Active Roles
{{ROLES_LIST}}
