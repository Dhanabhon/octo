import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import clipboard from 'clipboardy';
import {
  DEFAULT_MEMORY_THRESHOLDS,
  getAiDir,
  isValidTool,
  loadConfig,
  TOOLS,
  type ToolName,
} from '../core/config.ts';
import { hasOctoGovernanceInAgentsMd } from '../core/detect.ts';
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
import { runAutoQueue, type QueuePromptParams } from '../core/queue.ts';

export interface SpawnCommandOptions {
  task?: string;
  tool?: string;
  next?: boolean;
  run?: boolean;
  auto?: boolean;
  dryRun?: boolean;
  raw?: boolean;
  model?: string;
  maxTasks?: string | number;
  maxRetries?: string | number;
  review?: boolean;
  adviseHitl?: boolean;
  cwd?: string;
}

const DEFAULT_MAX_TASKS = 20;
const DEFAULT_MAX_RETRIES = 2;

const TOOL_HINTS: Record<ToolName, string> = {
  antigravity: 'Tool hint (Antigravity): Follow workspace rules and verify with terminal output before closing.',
  claude: 'Tool hint (Claude Code): Start by confirming CLAUDE.md pointer and AGENTS.md rules.',
  codex: 'Tool hint (Codex): Keep edits scoped to the active task, summarize verification exit codes/counts in Handoff Notes, and write verbose raw logs to .ai/handoff/verification-*.txt.',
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

function parseIntegerOption(
  raw: string | number | undefined,
  fallback: number,
  minValue: number,
  flagName: string,
): { ok: true; value: number } | { ok: false; error: string } {
  if (raw === undefined) {
    return { ok: true, value: fallback };
  }
  const str = typeof raw === 'number' ? String(raw) : raw.trim();
  if (!/^-?\d+$/.test(str)) {
    return {
      ok: false,
      error: `Invalid ${flagName} "${String(raw)}". Expected an integer >= ${minValue}.`,
    };
  }
  const parsed = Number.parseInt(str, 10);
  if (!Number.isSafeInteger(parsed) || parsed < minValue) {
    return {
      ok: false,
      error: `Invalid ${flagName} "${String(raw)}". Expected an integer >= ${minValue}.`,
    };
  }
  return { ok: true, value: parsed };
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
    '- Post-merge Git hygiene: when an authorized task merges a feature branch into `main`, delete the merged branch (`git branch -d`, never `-D`) and remove/prune any temporary `git worktree` in that same task.',
  ];

  if (role === 'orchestrator') {
    if (verificationCommands.length > 0) {
      lines.push(
        `- Confirm implementing/reviewing roles report passing verification gate(s) before accepting a task as \`done\` (do not run full test suites yourself while planning or triaging): ${verificationCommands.map((cmd) => `\`${cmd}\``).join(', ')}.`,
      );
    } else {
      lines.push(
        '- Confirm implementing/reviewing roles report passing Verification Gates defined in `AGENTS.md` before accepting a task as `done` (do not run full test suites yourself while planning or triaging).',
      );
    }
  } else if (verificationCommands.length > 0) {
    lines.push(
      `- Run verification gate(s) before marking any task \`review\` or \`done\`: ${verificationCommands.map((cmd) => `\`${cmd}\``).join(', ')}.`,
    );
  } else {
    lines.push('- Run all Verification Gates defined in `AGENTS.md` before handoff.');
  }

  if (taskRelativePath) {
    lines.push(
      `- Work strictly within the scope of \`${taskRelativePath}\`. Keep Handoff Notes concise (<150 lines); save verbose raw test/build logs to local ignored \`.ai/handoff/verification-*.txt\` files instead of pasting walls of output into \`${taskRelativePath}\`.`,
    );
  }

  if (role === 'orchestrator') {
    lines.push(
      '- **One role per context window:** Never execute tasks owned by another role in this chat. Dispatch ready tasks via `octo spawn --auto` / `octo spawn <role> --task <id> --run`, or print `octo spawn <role> --task <id> [--next]` for the human to paste into that role\'s dedicated chat room.',
    );
  } else {
    lines.push(
      `- **One role per context window:** Stay strictly in the \`${role}\` role. Do NOT call \`octo spawn --run\` or \`octo spawn --auto\` or execute tasks owned by other roles in this chat; stop at handoff and note the next role/task.`,
    );
  }

  lines.push(
    '- At task end, update task frontmatter (`status`, `updated_at`) and `.ai/memory/active-state.md` (keep under 250 lines and ~2,000 tokens; drop verbose details of already-`done` tasks from Current Focus).',
  );

  if (resolvedTool) {
    lines.push('', TOOL_HINTS[resolvedTool]);
  }

  return lines.join('\n');
}

function buildAutoQueuePrompt(params: QueuePromptParams): string {
  const base = buildStarterPrompt({
    role: params.role,
    roleRelativePath: params.roleRelativePath,
    projectLabel: params.projectLabel,
    taskRelativePath: params.taskRelativePath,
    verificationCommands: params.verificationCommands,
    resolvedTool: params.resolvedTool,
  });

  const { step, taskRelativePath } = params;
  let contextLine: string;

  if (step.kind === 'review') {
    contextLine = `Auto-queue context: Review completed work for \`${taskRelativePath}\` against acceptance criteria and Verification Gates. Set frontmatter \`status: done\` if approved, \`status: in_progress\` with concrete action items in Handoff Notes if rework is needed, or \`status: hitl_required\` if human approval is required.`;
  } else if (step.kind === 'rework') {
    const retryBadge =
      step.retryNumber !== undefined && step.maxRetries !== undefined
        ? ` (rework ${step.retryNumber} of ${step.maxRetries})`
        : '';
    contextLine = `Auto-queue context: \`code-reviewer\` returned \`${taskRelativePath}\` to \`in_progress\`${retryBadge}. Address all blocking review items in Handoff Notes, re-run all Verification Gates, and set \`status: review\` when resolved.`;
  } else if (step.kind === 'hitl_brief') {
    contextLine = `Auto-queue context: \`${taskRelativePath}\` entered \`status: hitl_required\`. Append a concise 1-minute plain-language Human Decision Brief (Decision needed, Options A/B, Recommended choice) to its Handoff Notes. Keep \`status: hitl_required\` and do NOT change \`owner\`.`;
  } else {
    contextLine = `Auto-queue context: Check \`git status\` before editing, complete \`${taskRelativePath}\`, run all Verification Gates, and set frontmatter \`status: review\` (or \`blocked\` / \`hitl_required\` if gated) before exiting.`;
  }

  return `${base}\n\n${contextLine}`;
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

  if (role === 'orchestrator') {
    if (verificationCommands.length > 0) {
      lines.push(
        `- Confirm implementing/reviewing roles report passing verification gate(s) before accepting a task as \`done\` (do not run full test suites yourself while planning or triaging): ${verificationCommands.map((cmd) => `\`${cmd}\``).join(', ')}.`,
      );
    } else {
      lines.push(
        '- Confirm implementing/reviewing roles report passing Verification Gates defined in `AGENTS.md` before accepting a task as `done` (do not run full test suites yourself while planning or triaging).',
      );
    }
  } else if (verificationCommands.length > 0) {
    lines.push(
      `- Run verification gate(s) before marking \`review\` or \`done\`: ${verificationCommands.map((cmd) => `\`${cmd}\``).join(', ')}.`,
    );
  } else {
    lines.push('- Run all Verification Gates defined in `AGENTS.md` before handoff.');
  }

  if (taskRelativePath) {
    lines.push(
      `- Update \`${taskRelativePath}\` (\`status\`, \`updated_at\`, concise Handoff Notes <150 lines with raw logs in \`.ai/handoff/verification-*.txt\`) and \`.ai/memory/active-state.md\` (<250 lines, ~2,000 tokens; prune \`done\` task logs from Current Focus).`,
    );
  } else {
    lines.push(
      '- Update task frontmatter (`status`, `updated_at`) and `.ai/memory/active-state.md` (<250 lines, ~2,000 tokens; prune `done` task logs from Current Focus), then output the next `octo spawn <role> --task <id> --next` command.',
    );
  }

  if (resolvedTool) {
    lines.push('', TOOL_HINTS[resolvedTool]);
  }

  return lines.join('\n');
}

export async function runSpawnCommand(
  roleInput: string | undefined,
  options: SpawnCommandOptions = {},
): Promise<void> {
  const cwd = options.cwd ?? process.cwd();
  const isAuto = Boolean(options.auto);
  const role = roleInput ? roleInput.trim().replace(/\.md$/i, '') : undefined;

  if (!isAuto && !role) {
    console.error(
      'Missing required argument <role> (or pass --auto to dispatch ready tasks from .ai/handoff/).',
    );
    process.exitCode = 1;
    return;
  }

  if (role !== undefined && !isSafeIdentifier(role)) {
    console.error(`Invalid role name "${roleInput}".`);
    process.exitCode = 1;
    return;
  }

  if (
    !isAuto &&
    (options.maxTasks !== undefined ||
      options.maxRetries !== undefined ||
      options.review === false ||
      Boolean(options.adviseHitl))
  ) {
    console.error(
      '--max-tasks, --max-retries, --no-review, and --advise-hitl require --auto.',
    );
    process.exitCode = 1;
    return;
  }

  if (options.dryRun && !options.run && !isAuto) {
    console.error('--dry-run requires --run or --auto.');
    process.exitCode = 1;
    return;
  }

  if (options.next && (options.run || isAuto)) {
    console.error(
      '--next cannot be combined with --run or --auto (use --next to paste into an existing role chat, or --run / --auto to launch CLI sessions).',
    );
    process.exitCode = 1;
    return;
  }

  if (isAuto && options.raw) {
    console.error('--raw cannot be combined with --auto.');
    process.exitCode = 1;
    return;
  }

  const maxTasksParsed = parseIntegerOption(
    options.maxTasks,
    DEFAULT_MAX_TASKS,
    1,
    '--max-tasks',
  );
  if (!maxTasksParsed.ok) {
    console.error(maxTasksParsed.error);
    process.exitCode = 1;
    return;
  }

  const maxRetriesParsed = parseIntegerOption(
    options.maxRetries,
    DEFAULT_MAX_RETRIES,
    0,
    '--max-retries',
  );
  if (!maxRetriesParsed.ok) {
    console.error(maxRetriesParsed.error);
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

  if (options.run || isAuto) {
    const recursion = checkLaunchRecursion();
    if (!recursion.allowed) {
      console.error(recursion.reason ?? 'Nested `octo spawn --run` / `--auto` is not allowed.');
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

  const agentsPath = path.join(cwd, 'AGENTS.md');
  if (!(await exists(agentsPath))) {
    console.error(
      '[octo] Warning: AGENTS.md not found in project root. Run `octo init` to create it.',
    );
  } else {
    try {
      const agentsRaw = await readFile(agentsPath, 'utf8');
      if (!hasOctoGovernanceInAgentsMd(agentsRaw)) {
        console.error(
          '[octo] Warning: AGENTS.md does not mention both `.ai/` and the Autonomy Matrix. Run `octo init --merge` to append the octo governance block safely.',
        );
      }
    } catch {
      // Ignore unreadable AGENTS.md while spawning.
    }
  }

  const availableRolesList = await listAvailableRoles(cwd);
  const availableRoles = new Set(availableRolesList);

  if (role !== undefined) {
    const roleRelativePath = path.posix.join('.ai', 'roles', `${role}.md`);
    const roleFullPath = path.join(aiDir, 'roles', `${role}.md`);
    if (!(await exists(roleFullPath))) {
      const listText = availableRolesList.length > 0 ? availableRolesList.join(', ') : '(none)';
      console.error(`Role file not found: ${roleRelativePath}`);
      console.error(`Available roles: ${listText}`);
      process.exitCode = 1;
      return;
    }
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

  if ((options.run || isAuto) && !resolvedTool) {
    const detected = await detectInstalledTool();
    if (!detected) {
      if (isAuto && options.dryRun) {
        resolvedTool = 'codex';
      } else {
        console.error(
          'No supported AI CLI found on PATH. Install one of: agy (antigravity), claude, or codex, or specify --tool.',
        );
        process.exitCode = 1;
        return;
      }
    } else {
      resolvedTool = detected;
    }
  }

  const projectLabel = config ? config.project_name : path.basename(cwd);
  const verificationCommands =
    config && config.verification.commands.length > 0
      ? config.verification.commands
      : [];

  if (isAuto && resolvedTool) {
    if (!options.dryRun) {
      const binaryName = TOOL_BINARIES[resolvedTool];
      const binaryPath = await findExecutableOnPath(binaryName);
      if (!binaryPath) {
        console.error(
          `CLI binary "${binaryName}" for tool "${resolvedTool}" was not found on PATH. Install it or pick another --tool (${Object.values(TOOL_BINARIES).join(', ')}).`,
        );
        process.exitCode = 1;
        return;
      }
    }

    await runAutoQueue({
      cwd,
      tool: resolvedTool,
      model: options.model,
      roleFilter: role,
      taskFilter: options.task,
      dryRun: Boolean(options.dryRun),
      maxTasks: maxTasksParsed.value,
      maxRetries: maxRetriesParsed.value,
      autoReview: options.review !== false,
      adviseHitl: Boolean(options.adviseHitl),
      projectLabel,
      verificationCommands,
      memoryThresholds: config?.memory ?? DEFAULT_MEMORY_THRESHOLDS,
      availableRoles,
      buildPrompt: buildAutoQueuePrompt,
    });
    return;
  }

  if (!role) {
    return;
  }

  const roleRelativePath = path.posix.join('.ai', 'roles', `${role}.md`);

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
