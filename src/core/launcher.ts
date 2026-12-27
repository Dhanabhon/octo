import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import path from 'node:path';
import type { ToolName } from './config.ts';

export const TOOL_BINARIES: Record<ToolName, string> = {
  antigravity: 'agy',
  claude: 'claude',
  codex: 'codex',
};

const TOOL_DETECT_ORDER: readonly ToolName[] = ['antigravity', 'claude', 'codex'];
const MAX_SPAWN_DEPTH = 2;

export interface LaunchPlan {
  tool: ToolName;
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  nextDepth: number;
}

export interface BuildLaunchPlanOptions {
  tool: ToolName;
  role: string;
  prompt: string;
  cwd: string;
  model?: string;
  env?: NodeJS.ProcessEnv;
}

export interface RecursionCheckResult {
  allowed: boolean;
  depth: number;
  reason?: string;
}

function parseDepth(raw: string | undefined): number {
  if (!raw) {
    return 0;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function checkLaunchRecursion(env: NodeJS.ProcessEnv = process.env): RecursionCheckResult {
  const depth = parseDepth(env.OCTO_SPAWN_DEPTH);
  const callerRole = env.OCTO_SPAWN_ROLE?.trim().toLowerCase();

  if (callerRole && callerRole !== 'orchestrator') {
    return {
      allowed: false,
      depth,
      reason: `Refusing nested \`octo spawn --run\` from role "${callerRole}". Only the orchestrator may launch child sessions.`,
    };
  }

  if (depth >= MAX_SPAWN_DEPTH) {
    return {
      allowed: false,
      depth,
      reason: `Refusing nested \`octo spawn --run\`: max spawn depth (${MAX_SPAWN_DEPTH}) reached.`,
    };
  }

  return { allowed: true, depth };
}

export async function findExecutableOnPath(
  binary: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<string | null> {
  const pathValue = env.PATH ?? env.Path ?? '';
  if (pathValue.length === 0) {
    return null;
  }

  const dirs = pathValue.split(path.delimiter).filter((dir) => dir.length > 0);
  const isWindows = process.platform === 'win32';
  const extensions = isWindows ? ['', '.exe', '.cmd', '.bat'] : [''];
  const accessMode = isWindows ? constants.F_OK : constants.X_OK;

  for (const dir of dirs) {
    for (const ext of extensions) {
      const candidate = path.join(dir, `${binary}${ext}`);
      try {
        await access(candidate, accessMode);
        return candidate;
      } catch {
        // Keep scanning PATH.
      }
    }
  }

  return null;
}

export async function detectInstalledTool(
  env: NodeJS.ProcessEnv = process.env,
): Promise<ToolName | null> {
  for (const tool of TOOL_DETECT_ORDER) {
    const found = await findExecutableOnPath(TOOL_BINARIES[tool], env);
    if (found) {
      return tool;
    }
  }
  return null;
}

export function buildLaunchPlan(options: BuildLaunchPlanOptions): LaunchPlan {
  const baseEnv = options.env ?? process.env;
  const currentDepth = parseDepth(baseEnv.OCTO_SPAWN_DEPTH);
  const nextDepth = currentDepth + 1;
  const model = options.model?.trim();
  const command = TOOL_BINARIES[options.tool];
  let args: string[];

  if (options.tool === 'antigravity') {
    args = ['--mode', 'auto', '--sandbox'];
    if (model) {
      args.push('--model', model);
    }
    args.push('-p', options.prompt);
  } else if (options.tool === 'claude') {
    args = ['-p', '--permission-mode', 'acceptEdits'];
    if (model) {
      args.push('--model', model);
    }
    args.push(options.prompt);
  } else {
    args = ['exec', '-C', options.cwd, '-s', 'workspace-write'];
    if (model) {
      args.push('--model', model);
    }
    args.push(options.prompt);
  }

  return {
    tool: options.tool,
    command,
    args,
    cwd: options.cwd,
    env: {
      ...baseEnv,
      OCTO_SPAWN_DEPTH: String(nextDepth),
      OCTO_SPAWN_ROLE: options.role,
    },
    nextDepth,
  };
}

function quoteDisplayArg(arg: string): string {
  if (/^[a-zA-Z0-9_./:-]+$/.test(arg)) {
    return arg;
  }
  return JSON.stringify(arg);
}

export function formatLaunchCommand(plan: LaunchPlan): string {
  const displayArgs = plan.args.map((arg, index) => {
    if (index === plan.args.length - 1) {
      return `<prompt (${arg.length} chars)>`;
    }
    return quoteDisplayArg(arg);
  });
  return [plan.command, ...displayArgs].join(' ');
}

export function getHeadlessStallHint(tool: ToolName): string | null {
  if (tool === 'antigravity') {
    return 'Hint (Antigravity): If a terminal command was auto-denied in headless mode (for example, on an org account or outside the sandbox), add scoped command(...) rules under permissions.allow in ~/.gemini/antigravity-cli/settings.json, or re-run with --tool codex.';
  }
  if (tool === 'claude') {
    return 'Hint (Claude Code): --permission-mode acceptEdits only auto-approves file edits. Add scoped Bash(...) rules under permissions.allow in .claude/settings.json, or re-run with --tool codex or --tool antigravity.';
  }
  return null;
}

export async function executeLaunchPlan(plan: LaunchPlan): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(plan.command, plan.args, {
      cwd: plan.cwd,
      env: plan.env,
      stdio: 'inherit',
      shell: false,
    });

    child.once('error', (error) => {
      reject(error);
    });

    child.once('close', (code) => {
      resolve(code ?? 1);
    });
  });
}
