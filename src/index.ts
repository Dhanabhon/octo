#!/usr/bin/env bun
import { Command } from 'commander';
import { runCompactCommand } from './commands/compact.ts';
import { runInitCommand } from './commands/init.ts';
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
  .option('--preset <preset>', 'Role preset tier (solo | standard | full)')
  .option('--merge', 'Safely merge <!-- OCTO_START --> governance blocks into existing AGENTS.md and CLAUDE.md', false)
  .option('--upgrade', 'Refresh built-in .ai/roles/, .ai/contracts/, .ai/.gitignore, and .ai/config.yaml without touching project docs or memory', false)
  .option('--dry-run', 'Preview files that would be created, merged, updated, or skipped without writing', false)
  .option('--force', 'Overwrite all scaffolded files (destructive)', false)
  .option('--name <name>', 'Project name (skips name prompt)')
  .option('--verify <command>', 'Verification command(s) (comma-separated)')
  .option('-y, --yes', 'Skip interactive prompts and use flags/defaults', false)
  .action(async (options: {
    preset?: string;
    merge?: boolean;
    upgrade?: boolean;
    dryRun?: boolean;
    force?: boolean;
    name?: string;
    verify?: string;
    yes?: boolean;
  }) => {
    await runInitCommand(options);
  });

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
  .description('Scan tasks, HITL queue, open issues, and active-state memory health')
  .action(async () => {
    await runStatusCommand();
  });

program
  .command('compact')
  .description('Generate and copy a memory compaction prompt for active-state.md')
  .action(async () => {
    await runCompactCommand();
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
