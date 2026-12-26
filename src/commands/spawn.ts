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

export interface SpawnCommandOptions {
  task?: string;
  tool?: string;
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

  let tool: ToolName | undefined;
  if (options.tool !== undefined) {
    const normalizedTool = options.tool.trim().toLowerCase();
    if (!isValidTool(normalizedTool)) {
      console.error(
        `Invalid tool "${options.tool}". Expected one of: ${TOOLS.join(', ')}.`,
      );
      process.exitCode = 1;
      return;
    }
    tool = normalizedTool;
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
  const projectLabel = config ? config.project_name : path.basename(cwd);
  const verificationCommands =
    config && config.verification.commands.length > 0
      ? config.verification.commands
      : [];

  const readList: string[] = [];
  if (tool === 'claude') {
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
      `- Work strictly within the scope of \`${taskRelativePath}\` and record progress/output in its Handoff Notes.`,
    );
  }

  lines.push(
    '- **One role per session:** Stay strictly in the `' +
      role +
      '` role. Do NOT execute tasks owned by another role in this context window; stop at handoff and print the next `octo spawn <role> --task <id>` command for a new session.',
    '- At session end, update task frontmatter (`status`, `updated_at`) and `.ai/memory/active-state.md` (keep under 250 lines).',
  );

  if (tool) {
    lines.push('', TOOL_HINTS[tool]);
  }

  const prompt = lines.join('\n');
  console.log(prompt);

  try {
    await clipboard.write(prompt);
    console.error('\n[octo] Starter prompt copied to clipboard. Open a NEW session/chat and paste it.');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`\n[octo] Warning: could not copy to clipboard (${message}).`);
  }
}
