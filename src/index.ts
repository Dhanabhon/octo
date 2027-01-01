#!/usr/bin/env bun
import { Command } from 'commander';
import { runCompactCommand } from './commands/compact.ts';
import { runDoctorCommand } from './commands/doctor.ts';
import { runInitCommand } from './commands/init.ts';
import { runNewCommand } from './commands/new.ts';
import { runSpawnCommand } from './commands/spawn.ts';
import { runStatusCommand } from './commands/status.ts';
import { runUpdateCommand } from './commands/update.ts';
import { runVersionCommand } from './commands/version.ts';
import { readCliVersionSync } from './core/version.ts';

const cliVersion = readCliVersionSync();
const program = new Command();

program
  .name('octo')
  .description(
    `Octopus (octo) v${cliVersion} — file-based context window, role, and memory manager for Antigravity, Claude Code, and Codex`,
  )
  .version(cliVersion, '-v, --version', 'Display installed octo version number');

program
  .command('init')
  .description('Scaffold AGENTS.md, CLAUDE.md, root docs, and .ai/ workspace structure')
  .option('--preset <preset>', 'Role preset tier (solo | standard | full | auto)')
  .option('--tool <tool>', 'Default target AI tool saved to .ai/config.yaml (antigravity | claude | codex)')
  .option('--merge', 'Safely merge <!-- OCTO_START --> governance blocks into existing AGENTS.md and CLAUDE.md', false)
  .option('--upgrade', 'Refresh built-in .ai/roles/, .ai/contracts/, .ai/.gitignore, and .ai/config.yaml without touching project docs or memory', false)
  .option(
    '--prune-roles',
    'Remove unused built-in roles when scaling down presets with --upgrade (blocks if active tasks/issues own them)',
    false,
  )
  .option('--dry-run', 'Preview files that would be created, merged, updated, pruned, or skipped without writing', false)
  .option('--force', 'Overwrite all scaffolded files (destructive)', false)
  .option('--name <name>', 'Project name (skips name prompt)')
  .option('--verify <command>', 'Verification command(s) (comma-separated)')
  .option(
    '--templates <dir>',
    'Custom/team template and role override directory (falls back to $OCTO_TEMPLATES_DIR or ~/.config/octo/templates)',
  )
  .option('-y, --yes', 'Skip interactive prompts and use flags/defaults', false)
  .action(async (options: {
    preset?: string;
    tool?: string;
    merge?: boolean;
    upgrade?: boolean;
    pruneRoles?: boolean;
    dryRun?: boolean;
    force?: boolean;
    name?: string;
    verify?: string;
    templates?: string;
    yes?: boolean;
  }) => {
    await runInitCommand(options);
  });

program
  .command('new <kind> [title]')
  .description('Create the next numbered task, issue, or adr contract file')
  .option('--title <title>', 'Title for the new task, issue, or ADR')
  .option('--owner <role>', 'Assigned owner role (default: coder, or architect/orchestrator for adr)')
  .option('--created-by <actor>', 'Creator role or actor (default: human)')
  .option('--priority <priority>', 'Priority (low | medium | high | critical; default: medium)')
  .option('--severity <severity>', 'Issue severity (low | medium | high | critical; default: matches priority)')
  .option('--depends-on <ids>', 'Comma-separated task IDs for depends_on (e.g. TASK-001,TASK-002)')
  .option('--dry-run', 'Preview the numbered filename and contents without writing', false)
  .action(
    async (
      kind: string,
      title: string | undefined,
      options: {
        title?: string;
        owner?: string;
        createdBy?: string;
        priority?: string;
        severity?: string;
        dependsOn?: string;
        dryRun?: boolean;
      },
    ) => {
      await runNewCommand(kind, title, options);
    },
  );

program
  .command('spawn [role]')
  .description(
    'Generate a role starter/continuation prompt, launch a CLI session, or auto-run ready tasks',
  )
  .option('--task <id>', 'Task ID or filename in .ai/handoff/')
  .option('--tool <tool>', 'Target agent tool (antigravity | claude | codex)')
  .option('--next', 'Generate a compact continuation prompt for an existing role chat room', false)
  .option('--run', 'Launch a fresh session directly via agy, claude, or codex CLI', false)
  .option(
    '--auto',
    'Automatically dispatch ready .ai/handoff/ tasks in dependency and priority order',
    false,
  )
  .option(
    '--dry-run',
    'Preview launch command(s) or auto-queue execution plan without running',
    false,
  )
  .option('--raw', 'Print only the prompt to stdout without copying to clipboard', false)
  .option('--model <model>', 'Optional model override passed through when using --run or --auto')
  .option(
    '--max-tasks <count>',
    'Max task/review dispatches in one --auto run (default: 20)',
  )
  .option(
    '--max-retries <count>',
    'Max rework retries when code-reviewer returns a task to in_progress (default: 2)',
  )
  .option('--no-review', 'Skip automatic code-reviewer dispatch in --auto mode')
  .option(
    '--advise-hitl',
    'Run advisor to append a 1-minute decision brief when a task hits hitl_required in --auto mode',
    false,
  )
  .action(
    async (
      role: string | undefined,
      options: {
        task?: string;
        tool?: string;
        next?: boolean;
        run?: boolean;
        auto?: boolean;
        dryRun?: boolean;
        raw?: boolean;
        model?: string;
        maxTasks?: string;
        maxRetries?: string;
        review?: boolean;
        adviseHitl?: boolean;
      },
    ) => {
      await runSpawnCommand(role, options);
    },
  );

program
  .command('status')
  .description('Scan tasks (ready vs. dependency-blocked), HITL queue, open issues, and memory health')
  .option('--hitl', 'Show only the HITL Attention Queue', false)
  .option('--json', 'Output status report as JSON', false)
  .option('--all', 'List all completed done tasks instead of only the latest 5', false)
  .action(async (options: { hitl?: boolean; json?: boolean; all?: boolean }) => {
    await runStatusCommand(options);
  });

program
  .command('compact')
  .description('Generate and copy a memory compaction prompt for active-state.md')
  .action(async () => {
    await runCompactCommand();
  });

program
  .command('doctor')
  .description('Validate frontmatter, task dependency graph, role consistency, and Git branch/worktree hygiene')
  .option('--json', 'Output diagnostics as JSON', false)
  .option('--strict', 'Exit with non-zero status on warnings as well as errors', false)
  .action(async (options: { json?: boolean; strict?: boolean }) => {
    await runDoctorCommand(options);
  });

program
  .command('version')
  .description('Display installed octo version, commit, runtime, and latest GitHub status')
  .option('--no-check', 'Skip remote GitHub latest-version check')
  .option('--json', 'Output version details as JSON', false)
  .option('--ref <ref>', 'Git branch, tag, or commit to check against (default: main)')
  .action(
    async (options: { check?: boolean; json?: boolean; ref?: string }) => {
      await runVersionCommand(options);
    },
  );

program
  .command('update')
  .description('Update octo to the latest version on GitHub')
  .option('--check', 'Check if an update is available without installing', false)
  .option('--dry-run', 'Print the update command without executing it', false)
  .option('--force', 'Reinstall even if already up to date', false)
  .option('--ref <ref>', 'Git branch, tag, or commit to update to (default: main)')
  .action(
    async (options: {
      check?: boolean;
      dryRun?: boolean;
      force?: boolean;
      ref?: string;
    }) => {
      await runUpdateCommand(options);
    },
  );

await program.parseAsync(process.argv);
