# Octopus (`octo`) — Agent Rules

## Purpose
`octo` v0.1 is a zero-runtime, file-based multi-agent project scaffolder, prompt generator, status scanner, and memory-compaction CLI working across Antigravity, Claude Code, and Codex.

## Core Constraints
- Keep v0.1 strictly scoped to 4 commands: `init`, `spawn`, `status`, `compact`.
- Do NOT add an agent runtime, LLM orchestrator engine, or local web dashboard.
- Never overwrite existing user project files unless `--force` is explicitly passed.
- Keep `src/index.ts` runnable directly in both Bun and Node.js 22+ (ESM, explicit `.ts` relative imports, `import type`, no TS `enum` / `namespace` / parameter properties).

## Layout
- `src/index.ts` — `commander` CLI entry point.
- `src/commands/` — `init.ts`, `spawn.ts`, `status.ts`, `compact.ts`.
- `src/core/` — `config.ts`, `frontmatter.ts`, `launcher.ts`, `memory.ts`, `queue.ts`, `scaffold.ts`.
- `src/templates/` — Root docs, `config.yaml`, memory files, 9 role prompts, and task/issue/ADR contracts.

## Conventions
- File names: `kebab-case`.
- TypeScript: `strict: true`, `noUncheckedIndexedAccess: true`, `verbatimModuleSyntax: true`.
- Commits: Conventional Commits.

## Verification Gate
Run before finishing any change:
- `bunx tsc --noEmit` (or `npm run typecheck`)
- Smoke test `init --preset standard`, `status`, `spawn coder`, and `compact` in a temporary directory (`/tmp/octo-test`).
