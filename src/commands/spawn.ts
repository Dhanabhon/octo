import { access, readdir } from 'node:fs/promises';
import path from 'node:path';
import clipboard from 'clipboardy';
import {
  getAiDir,
  isValidTool,
  loadConfig,
  TOOLS,
  type ToolName,
} from '../core/config.ts';
import { findTaskFile, isSafeIdentifier, listHandoffFiles } from '../core/frontmatter.ts';
import {
  buildLaunchPlan,
  checkLaunchRecursion,
  detectInstalledTool,
  executeLaunchPlan,
  findExecutableOnPath,
  formatLaunchCommand,
  TOOL_BINARIES,
} from '../core/launcher.ts';

export interface SpawnCommandOptions {
  task?: string;
  tool?: string;
  next?: boolean;
  run?: boolean;
  dryRun?: boolean;
  raw?: boolean;
  model?: string;
  cwd?: string;
}

const TOOL_HINTS: Record<ToolName, string> = {
  antigravity: 'Tool hint (Antigravity): Follow workspace rules and verify with terminal output before closing.',
  claude: 'Tool hint (Claude Code): Start by confirming CLAUDE.md pointer and AGENTS.md rules.',
  codex: 'Tool hint (Codex): Keep edits scoped to the active task and report exact verification command output.',
};

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function listAvailableRoles(cwd: string): Promise<string[]> {
  const rolesDir = path.join(getAiDir(cwd), 'roles');
  try {
    const entries = await readdir(rolesDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
      .map((entry) => path.basename(entry.name, '.md'))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

function buildStarterPrompt(params: {
  role: string;
  roleRelativePath: string;
  projectLabel: string;
  taskRelativePath: string | null;
  verificationCommands: string[];
  resolvedTool?: ToolName;
}): string {
  const {
    role,
    roleRelativePath,
    projectLabel,
    taskRelativePath,
    verificationCommands,
    resolvedTool,
  } = params;

  const readList: string[] = [];
  if (resolvedTool === 'claude') {
    readList.push('- `CLAUDE.md`');
  }
  readList.push(
    '- `AGENTS.md`',
    `- \`${roleRelativePath}\``,
    '- `.ai/memory/core.md`',
    '- `.ai/memory/active-state.md`',
  );
  if (taskRelativePath) {
    readList.push(`- \`${taskRelativePath}\``);
  }

  const lines: string[] = [
    `You are acting as the **${role}** agent for **${projectLabel}**.`,
    '',
    'Read these files first:',
    ...readList,
    '',
    'Operating rules:',
    '- Follow the Autonomy Matrix in `AGENTS.md` (🟢 Autonomous / 🟡 Inform / 🔴 HITL Required).',
    '- Stop immediately and set `status: hitl_required` before any 🔴 action (DB schema/migrations, deleting real data/critical files, handling secrets/API keys, production deploys).',
  ];

  if (verificationCommands.length > 0) {
    lines.push(
      `- Run verification gate(s) before marking any task \`review\` or \`done\`: ${verificationCommands.map((cmd) => `\`${cmd}\``).join(', ')}.`,
    );
  } else {
    lines.push('- Run all Verification Gates defined in `AGENTS.md` before handoff.');
  }

  if (taskRelativePath) {
    lines.push(
      `- Work strictly within the scope of \`${taskRelativePath}\` and record concise progress/output in its Handoff Notes.`,
    );
  }

  if (role === 'orchestrator') {
    lines.push(
      '- **One role per context window:** Never execute tasks owned by another role in this chat. Dispatch ready tasks via `octo spawn <role> --task <id> --run`, or print `octo spawn <role> --task <id> [--next]` for the human to paste into that role\'s dedicated chat room.',
    );
  } else {
    lines.push(
      `- **One role per context window:** Stay strictly in the \`${role}\` role. Do NOT call \`octo spawn --run\` or execute tasks owned by other roles in this chat; stop at handoff and note the next role/task.`,
    );
  }

  lines.push(
    '- At task end, update task frontmatter (`status`, `updated_at`) and `.ai/memory/active-state.md` (keep under 250 lines).',
  );

  if (resolvedTool) {
    lines.push('', TOOL_HINTS[resolvedTool]);
  }

  return lines.join('\n');
}

function buildNextPrompt(params: {
  role: string;
  projectLabel: string;
  taskRelativePath: string | null;
  verificationCommands: string[];
  resolvedTool?: ToolName;
}): string {
  const { role, projectLabel, taskRelativePath, verificationCommands, resolvedTool } = params;

  const header = taskRelativePath
    ? `Continue as the **${role}** agent for **${projectLabel}** on \`${taskRelativePath}\`.`
    : `Continue as the **${role}** agent for **${projectLabel}**.`;

  const readList: string[] = ['- `.ai/memory/active-state.md`'];
  if (taskRelativePath) {
    readList.push(`- \`${taskRelativePath}\``);
  } else {
    readList.push('- `.ai/handoff/` (run `octo status` to inspect tasks, HITL queue, and memory health)');
  }

  const lines: string[] = [
    header,
    '',
    'Re-read updated state before acting:',
    ...readList,
    '',
    'Checklist:',
    '- Sync with the latest Git state (`git status` / `git checkout main`) before starting or switching branches for this task.',
    `- Stay strictly in the \`${role}\` role (\`1 Role = 1 Chat Room\`); stop at handoff and set \`status: hitl_required\` before any 🔴 action.`,
  ];

  if (verificationCommands.length > 0) {
    lines.push(
      `- Run verification gate(s) before marking \`review\` or \`done\`: ${verificationCommands.map((cmd) => `\`${cmd}\``).join(', ')}.`,
    );
  } else {
    lines.push('- Run all Verification Gates defined in `AGENTS.md` before handoff.');
  }

  if (taskRelativePath) {
    lines.push(
      `- Update \`${taskRelativePath}\` (\`status\`, \`updated_at\`, concise Handoff Notes) and \`.ai/memory/active-state.md\` (<250 lines).`,
    );
  } else {
    lines.push(
      '- Update task frontmatter (`status`, `updated_at`) and `.ai/memory/active-state.md` (<250 lines), then output the next `octo spawn <role> --task <id> --next` command.',
    );
  }

  if (resolvedTool) {
    lines.push('', TOOL_HINTS[resolvedTool]);
  }

  return lines.join('\n');
}

export async function runSpawnCommand(
  roleInput: string,
  options: SpawnCommandOptions = {},
): Promise<void> {
  const cwd = options.cwd ?? process.cwd();
  const role = roleInput.trim().replace(/\.md$/i, '');

  if (!isSafeIdentifier(role)) {
    console.error(`Invalid role name "${roleInput}".`);
    process.exitCode = 1;
    return;
  }

  if (options.dryRun && !options.run) {
    console.error('--dry-run requires --run.');
    process.exitCode = 1;
    return;
  }

  if (options.next && options.run) {
    console.error(
      '--next cannot be combined with --run (use --next to paste into an existing role chat, or --run to launch a fresh CLI session).',
    );
    process.exitCode = 1;
    return;
  }

  let explicitTool: ToolName | undefined;
  if (options.tool !== undefined) {
    const normalizedTool = options.tool.trim().toLowerCase();
    if (!isValidTool(normalizedTool)) {
      console.error(
        `Invalid tool "${options.tool}". Expected one of: ${TOOLS.join(', ')}.`,
      );
      process.exitCode = 1;
      return;
    }
    explicitTool = normalizedTool;
  }

  if (options.run) {
    const recursion = checkLaunchRecursion();
    if (!recursion.allowed) {
      console.error(recursion.reason ?? 'Nested `octo spawn --run` is not allowed.');
      process.exitCode = 1;
      return;
    }
  }

  const aiDir = getAiDir(cwd);
  if (!(await exists(aiDir))) {
    console.error('No .ai/ directory found in current directory. Run `octo init` first.');
    process.exitCode = 1;
    return;
  }

  const roleRelativePath = path.posix.join('.ai', 'roles', `${role}.md`);
  const roleFullPath = path.join(aiDir, 'roles', `${role}.md`);
  if (!(await exists(roleFullPath))) {
    const available = await listAvailableRoles(cwd);
    const listText = available.length > 0 ? available.join(', ') : '(none)';
    console.error(`Role file not found: ${roleRelativePath}`);
    console.error(`Available roles: ${listText}`);
    process.exitCode = 1;
    return;
  }

  let taskRelativePath: string | null = null;
  if (options.task !== undefined) {
    try {
      const match = await findTaskFile(options.task, cwd);
      if (!match) {
        const files = await listHandoffFiles(cwd);
        const listText = files.length > 0 ? files.join(', ') : '(none)';
        console.error(`Task file not found for "${options.task}" in .ai/handoff/.`);
        console.error(`Existing handoff files: ${listText}`);
        process.exitCode = 1;
        return;
      }
      taskRelativePath = match.relativePath;
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
      return;
    }
  }

  const config = await loadConfig(cwd);
  let resolvedTool: ToolName | undefined = explicitTool ?? config?.default_tool;

  if (options.run && !resolvedTool) {
    const detected = await detectInstalledTool();
    if (!detected) {
      console.error(
        'No supported AI CLI found on PATH. Install one of: agy (antigravity), claude, or codex, or specify --tool.',
      );
      process.exitCode = 1;
      return;
    }
    resolvedTool = detected;
  }

  const projectLabel = config ? config.project_name : path.basename(cwd);
  const verificationCommands =
    config && config.verification.commands.length > 0
      ? config.verification.commands
      : [];

  const prompt = options.next
    ? buildNextPrompt({
        role,
        projectLabel,
        taskRelativePath,
        verificationCommands,
        resolvedTool,
      })
    : buildStarterPrompt({
        role,
        roleRelativePath,
        projectLabel,
        taskRelativePath,
        verificationCommands,
        resolvedTool,
      });

  if (options.run && resolvedTool) {
    const plan = buildLaunchPlan({
      tool: resolvedTool,
      role,
      prompt,
      cwd,
      model: options.model,
    });

    const formatted = formatLaunchCommand(plan);

    if (options.dryRun) {
      console.log(`Tool:    ${plan.tool} (${plan.command})`);
      console.log(`CWD:     ${plan.cwd}`);
      console.log(`Command: ${formatted}`);
      console.log(`Env:     OCTO_SPAWN_DEPTH=${plan.env.OCTO_SPAWN_DEPTH} OCTO_SPAWN_ROLE=${plan.env.OCTO_SPAWN_ROLE}`);
      console.log('');
      console.log(prompt);
      return;
    }

    const binaryPath = await findExecutableOnPath(plan.command);
    if (!binaryPath) {
      console.error(
        `CLI binary "${plan.command}" for tool "${plan.tool}" was not found on PATH. Install it or pick another --tool (${Object.values(TOOL_BINARIES).join(', ')}).`,
      );
      process.exitCode = 1;
      return;
    }

    console.error(`[octo] Launching fresh ${plan.tool} session for role "${role}": ${formatted}`);

    try {
      const exitCode = await executeLaunchPlan(plan);
      process.exitCode = exitCode;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[octo] Failed to launch "${plan.command}": ${message}`);
      process.exitCode = 1;
    }
    return;
  }

  console.log(prompt);

  if (options.raw) {
    return;
  }

  try {
    await clipboard.write(prompt);
    if (options.next) {
      console.error(
        `\n[octo] Next-task prompt copied to clipboard. Paste it into your existing "${role}" role chat.`,
      );
    } else {
      console.error(
        `\n[octo] Starter prompt copied to clipboard. Paste it into your "${role}" role chat (1 Role = 1 Chat Room).`,
      );
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\n[octo] Warning: could not copy to clipboard (${message}).`);
  }
}
