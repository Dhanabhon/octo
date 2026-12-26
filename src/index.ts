#!/usr/bin/env bun
import { Command } from 'commander';
import { runCompactCommand } from './commands/compact.ts';
import { runInitCommand } from './commands/init.ts';
import { runSpawnCommand } from './commands/spawn.ts';
import { runStatusCommand } from './commands/status.ts';

const program = new Command();

program
  .name('octo')
  .description(
    'Octopus (octo) v0.1 — lightweight, file-based multi-agent project scaffolder and memory protocol CLI',
  )
  .version('0.1.0');

program
  .command('init')
  .description('Scaffold AGENTS.md, CLAUDE.md, root docs, and .ai/ workspace structure')
  .option('--preset <preset>', 'Role preset tier (solo | standard | full)')
  .option('--force', 'Overwrite existing files', false)
  .option('--name <name>', 'Project name (skips name prompt)')
  .option('--verify <command>', 'Verification command(s) (comma-separated)')
  .option('-y, --yes', 'Skip interactive prompts and use flags/defaults', false)
  .action(async (options: {
    preset?: string;
    force?: boolean;
    name?: string;
    verify?: string;
    yes?: boolean;
  }) => {
    await runInitCommand(options);
  });

program
  .command('spawn <role>')
  .description('Generate and copy a session starter or next-task prompt for a role')
  .option('--task <id>', 'Task ID or filename in .ai/handoff/')
  .option('--tool <tool>', 'Target agent tool (antigravity | claude | codex)')
  .option('--next', 'Generate a compact continuation prompt for an existing role chat room', false)
  .option('--run', 'Launch a fresh session directly via agy, claude, or codex CLI', false)
  .option('--dry-run', 'Print the launch command and prompt without executing (use with --run)', false)
  .option('--raw', 'Print only the prompt to stdout without copying to clipboard', false)
  .option('--model <model>', 'Optional model override passed through when using --run')
  .action(
    async (
      role: string,
      options: {
        task?: string;
        tool?: string;
        next?: boolean;
        run?: boolean;
        dryRun?: boolean;
        raw?: boolean;
        model?: string;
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

await program.parseAsync(process.argv);
