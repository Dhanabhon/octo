# Octopus (`octo`) — Agent Rules

## Purpose
`octo` v0.5 is a zero-runtime, file-based multi-agent context window, role, and memory manager CLI working across Antigravity, Claude Code, and Codex.

## Core Constraints
- Keep CLI commands focused and minimal: `init`, `new`, `spawn`, `status`, `compact`, `doctor`, `version`, `update`.
- Do NOT add an agent runtime, LLM orchestrator engine, or local web dashboard.
- Never overwrite existing user project files unless `--force` is explicitly passed.
- Keep `src/index.ts` runnable directly in both Bun and Node.js 22+ (ESM, explicit `.ts` relative imports, `import type`, no TS `enum` / `namespace` / parameter properties).

## Layout
- `bin/octo.mjs` — Portable Node.js 22+ / Bun CLI launcher (prefers prebuilt `dist/index.js`, falls back to `src/index.ts`).
- `scripts/build.mjs` — Compiles `src/` to `dist/` and copies `src/templates/` into `dist/templates/`.
- `src/index.ts` — `commander` CLI entry point.
- `src/commands/` — `init.ts`, `new.ts`, `spawn.ts`, `status.ts`, `compact.ts`, `doctor.ts`, `version.ts`, `update.ts`.
- `src/core/` — `config.ts`, `detect.ts`, `frontmatter.ts`, `launcher.ts`, `memory.ts`, `queue.ts`, `scaffold.ts`, `version.ts`.
- `tests/` — Cross-runtime (`bun test` + `node --test`) unit and integration tests.
- `src/templates/` — Root docs, `config.yaml`, memory files, 9 role prompts, and task/issue/ADR contracts.

## Conventions
- File names: `kebab-case`.
- TypeScript: `strict: true`, `noUncheckedIndexedAccess: true`, `verbatimModuleSyntax: true`.
- Commits: Conventional Commits.

## Verification Gate
Run before finishing any change:
- `bun run typecheck` (or `npm run typecheck`)
- `bun test` and `npm run test:node`
- Smoke test `init --preset standard`, `status`, `spawn coder`, and `compact` in a temporary directory (`/tmp/octo-test`).
