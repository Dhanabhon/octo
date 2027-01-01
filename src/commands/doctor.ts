import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import {
  DEFAULT_MEMORY_THRESHOLDS,
  getAiDir,
  getConfigPath,
  loadConfig,
  type OctoConfig,
} from '../core/config.ts';
import { hasOctoGovernanceInAgentsMd } from '../core/detect.ts';
import {
  isOpenIssue,
  scanHandoffTasks,
  scanIssues,
  type TaskItem,
} from '../core/frontmatter.ts';
import { countLines, getMemoryHealth } from '../core/memory.ts';
import { buildTaskLookup } from '../core/queue.ts';
import { execCapture } from '../core/version.ts';

export type FindingLevel = 'error' | 'warn';

export interface DoctorFinding {
  level: FindingLevel;
  code: string;
  message: string;
  hint?: string;
}

export interface DoctorCommandOptions {
  cwd?: string;
  json?: boolean;
  strict?: boolean;
}

export interface DoctorReport {
  ok: boolean;
  errors: DoctorFinding[];
  warnings: DoctorFinding[];
  checked: {
    tasks: number;
    issues: number;
    adrs: number;
    rolesOnDisk: number;
  };
}

const HANDOFF_BLOAT_LINE_WARNING = 300;

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function listMarkdownNames(dirPath: string): Promise<string[]> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    return entries
      .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.md'))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

export function detectDependencyCycles(tasks: readonly TaskItem[]): string[] {
  const lookup = buildTaskLookup(tasks);
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const cycles = new Set<string>();

  function dfs(task: TaskItem): void {
    const key = task.id.toLowerCase();
    state.set(key, 1);
    stack.push(task.id);

    for (const rawDep of task.depends_on) {
      const depKey = rawDep.trim().toLowerCase().replace(/\.md$/i, '');
      const target = lookup.get(depKey);
      if (!target) {
        continue;
      }
      const targetKey = target.id.toLowerCase();
      const targetState = state.get(targetKey) ?? 0;

      if (targetState === 1) {
        const idx = stack.findIndex((id) => id.toLowerCase() === targetKey);
        const loop =
          idx >= 0
            ? [...stack.slice(idx), target.id]
            : [task.id, target.id];
        cycles.add(loop.join(' -> '));
      } else if (targetState === 0) {
        dfs(target);
      }
    }

    stack.pop();
    state.set(key, 2);
  }

  for (const task of tasks) {
    const key = task.id.toLowerCase();
    if ((state.get(key) ?? 0) === 0) {
      dfs(task);
    }
  }

  return [...cycles];
}

interface ParsedWorktree {
  worktreePath: string;
  branch: string | null;
  prunable: boolean;
}

export function parseGitWorktreePorcelain(output: string): ParsedWorktree[] {
  const blocks = output
    .trim()
    .split(/\r?\n\r?\n/)
    .map((b) => b.trim())
    .filter((b) => b.length > 0);

  const items: ParsedWorktree[] = [];
  for (const block of blocks) {
    let worktreePath = '';
    let branch: string | null = null;
    let prunable = false;

    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('worktree ')) {
        worktreePath = line.slice('worktree '.length).trim();
      } else if (line.startsWith('branch ')) {
        const ref = line.slice('branch '.length).trim();
        branch = ref.replace(/^refs\/heads\//, '');
      } else if (line.startsWith('prunable ')) {
        prunable = true;
      }
    }

    if (worktreePath.length > 0) {
      items.push({ worktreePath, branch, prunable });
    }
  }

  return items;
}

async function checkGitHygiene(cwd: string, findings: DoctorFinding[]): Promise<void> {
  const inside = await execCapture('git', ['rev-parse', '--is-inside-work-tree'], {
    cwd,
    timeoutMs: 6000,
  });
  if (inside.code !== 0 || inside.stdout.trim() !== 'true') {
    return;
  }

  // Detect trunk branch (main or master)
  let trunk: string | null = null;
  for (const candidate of ['main', 'master']) {
    const verify = await execCapture(
      'git',
      ['show-ref', '--verify', '--quiet', `refs/heads/${candidate}`],
      { cwd, timeoutMs: 6000 },
    );
    if (verify.code === 0) {
      trunk = candidate;
      break;
    }
  }

  if (trunk) {
    const upstreamRef = `origin/${trunk}`;
    const hasUpstream = await execCapture(
      'git',
      ['show-ref', '--verify', '--quiet', `refs/remotes/${upstreamRef}`],
      { cwd, timeoutMs: 6000 },
    );
    if (hasUpstream.code === 0) {
      const behindRes = await execCapture(
        'git',
        ['rev-list', '--count', `${trunk}..${upstreamRef}`],
        { cwd, timeoutMs: 6000 },
      );
      const behindCount =
        behindRes.code === 0 ? Number.parseInt(behindRes.stdout.trim(), 10) : 0;
      if (Number.isFinite(behindCount) && behindCount > 0) {
        findings.push({
          level: 'warn',
          code: 'git/behind-upstream',
          message: `Local "${trunk}" is ${behindCount} commit(s) behind "${upstreamRef}" (bootstrap and merged-branch checks may reflect stale code).`,
          hint: `Run \`git pull --ff-only origin ${trunk}\` before bootstrapping or cleaning up merged worktrees.`,
        });
      }
    }
  }

  const headRes = await execCapture('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd,
    timeoutMs: 6000,
  });
  const currentBranch = headRes.code === 0 ? headRes.stdout.trim() : '';

  const mergedBranches = new Set<string>();
  if (trunk) {
    const mergedRes = await execCapture(
      'git',
      ['branch', '--format=%(refname:short)', '--merged', trunk],
      { cwd, timeoutMs: 6000 },
    );
    if (mergedRes.code === 0) {
      for (const raw of mergedRes.stdout.split(/\r?\n/)) {
        const name = raw.trim();
        if (name.length > 0 && name !== trunk && name !== 'HEAD') {
          mergedBranches.add(name);
        }
      }
    }
  }

  // Check linked worktrees
  const wtRes = await execCapture('git', ['worktree', 'list', '--porcelain'], {
    cwd,
    timeoutMs: 6000,
  });
  const worktrees = wtRes.code === 0 ? parseGitWorktreePorcelain(wtRes.stdout) : [];
  const linkedWorktrees = worktrees.slice(1);
  const branchesInWorktrees = new Set<string>();

  for (const wt of linkedWorktrees) {
    if (wt.branch) {
      branchesInWorktrees.add(wt.branch);
    }
    if (wt.prunable) {
      findings.push({
        level: 'warn',
        code: 'git/prunable-worktree',
        message: `Stale git worktree metadata for missing directory "${wt.worktreePath}".`,
        hint: 'Run `git worktree prune` to clean up stale worktree entries.',
      });
    } else if (wt.branch && mergedBranches.has(wt.branch)) {
      findings.push({
        level: 'warn',
        code: 'git/merged-worktree',
        message: `Linked git worktree at "${wt.worktreePath}" (branch "${wt.branch}") is already merged into ${trunk} and may consume significant disk space.`,
        hint: `Run \`git worktree remove "${wt.worktreePath}" && git branch -d ${wt.branch}\` to reclaim disk space.`,
      });
    } else {
      const label = wt.branch ? `branch "${wt.branch}"` : 'detached HEAD';
      let aheadCount: number | null = null;
      if (trunk) {
        const aheadRes = await execCapture(
          'git',
          ['rev-list', '--count', `${trunk}..HEAD`],
          { cwd: wt.worktreePath, timeoutMs: 6000 },
        );
        if (aheadRes.code === 0) {
          const parsed = Number.parseInt(aheadRes.stdout.trim(), 10);
          if (Number.isFinite(parsed)) {
            aheadCount = parsed;
          }
        }
      }
      if (aheadCount !== null && aheadCount > 0) {
        findings.push({
          level: 'warn',
          code: 'git/active-worktree',
          message: `Linked git worktree present at "${wt.worktreePath}" (${label}, ${aheadCount} commit(s) ahead of ${trunk}).`,
          hint: `Keep until its commits are merged or pushed; do not delete unmerged work. Only after merging run \`git worktree remove "${wt.worktreePath}"\` to reclaim disk space.`,
        });
      } else {
        findings.push({
          level: 'warn',
          code: 'git/active-worktree',
          message: `Linked git worktree present at "${wt.worktreePath}" (${label}).`,
          hint: `Verify no unmerged or unpushed work remains, then remove after merging (\`git worktree remove "${wt.worktreePath}"\`) so build caches do not accumulate on disk.`,
        });
      }
    }
  }

  const removableBranches = [...mergedBranches].filter(
    (b) => b !== currentBranch && !branchesInWorktrees.has(b),
  );
  if (removableBranches.length > 0 && trunk) {
    findings.push({
      level: 'warn',
      code: 'git/merged-branches',
      message: `${removableBranches.length} local branch(es) already merged into ${trunk}: ${removableBranches.join(', ')}.`,
      hint: `Run \`git branch -d ${removableBranches.join(' ')}\` to delete merged branches safely.`,
    });
  }
}

export async function runDoctorChecks(cwd: string = process.cwd()): Promise<DoctorReport> {
  const findings: DoctorFinding[] = [];
  const aiDir = getAiDir(cwd);

  if (!(await pathExists(aiDir))) {
    findings.push({
      level: 'error',
      code: 'workspace/missing-ai-dir',
      message: 'No .ai/ directory found in current directory.',
      hint: 'Run `octo init` to initialize the workspace.',
    });
    return {
      ok: false,
      errors: findings,
      warnings: [],
      checked: { tasks: 0, issues: 0, adrs: 0, rolesOnDisk: 0 },
    };
  }

  // 1. Config validation
  let config: OctoConfig | null = null;
  const configPath = getConfigPath(cwd);
  if (!(await pathExists(configPath))) {
    findings.push({
      level: 'error',
      code: 'config/missing',
      message: 'Missing .ai/config.yaml.',
      hint: 'Run `octo init` to generate .ai/config.yaml.',
    });
  } else {
    try {
      config = await loadConfig(cwd);
    } catch (error) {
      findings.push({
        level: 'error',
        code: 'config/invalid-yaml',
        message: `Invalid YAML in .ai/config.yaml (${error instanceof Error ? error.message : String(error)}).`,
      });
    }
  }

  if (config && config.verification.commands.length === 0) {
    findings.push({
      level: 'warn',
      code: 'config/empty-verification',
      message: 'No verification commands configured in .ai/config.yaml.',
      hint: 'Add at least one test/typecheck command under `verification.commands`.',
    });
  }

  // 2. Governance & pointer files
  const agentsPath = path.join(cwd, 'AGENTS.md');
  if (!(await pathExists(agentsPath))) {
    findings.push({
      level: 'warn',
      code: 'governance/missing-agents-md',
      message: 'Missing AGENTS.md at project root.',
      hint: 'Run `octo init` to create AGENTS.md.',
    });
  } else {
    const agentsRaw = await readFile(agentsPath, 'utf8');
    if (!hasOctoGovernanceInAgentsMd(agentsRaw)) {
      findings.push({
        level: 'warn',
        code: 'governance/incomplete-agents-md',
        message: 'AGENTS.md is missing an octo `.ai/` pointer or Autonomy Matrix.',
        hint: 'Run `octo init --merge` to append the octo governance block safely.',
      });
    }
  }

  const claudePath = path.join(cwd, 'CLAUDE.md');
  if (!(await pathExists(claudePath))) {
    findings.push({
      level: 'warn',
      code: 'governance/missing-claude-md',
      message: 'Missing CLAUDE.md pointer file at project root.',
      hint: 'Run `octo init` to create CLAUDE.md for Claude Code compatibility.',
    });
  } else {
    const claudeRaw = await readFile(claudePath, 'utf8');
    if (
      !/AGENTS\.md/i.test(claudeRaw) ||
      !/\.ai\/memory\/active-state\.md/i.test(claudeRaw)
    ) {
      findings.push({
        level: 'warn',
        code: 'governance/incomplete-claude-md',
        message: 'CLAUDE.md does not reference both AGENTS.md and .ai/memory/active-state.md.',
        hint: 'Run `octo init --merge` to append the octo pointer line.',
      });
    }
  }

  if (!(await pathExists(path.join(aiDir, '.gitignore')))) {
    // Only warn if root .gitignore doesn't already cover handoff/*.txt
    let coveredByRootIgnore = false;
    try {
      const rootIgnore = await readFile(path.join(cwd, '.gitignore'), 'utf8');
      coveredByRootIgnore = /handoff\/\*\.txt/.test(rootIgnore);
    } catch {
      coveredByRootIgnore = false;
    }
    if (!coveredByRootIgnore) {
      findings.push({
        level: 'warn',
        code: 'hygiene/missing-ai-gitignore',
        message: 'Missing .ai/.gitignore for raw verification logs (handoff/*.txt).',
        hint: 'Run `octo init --upgrade` to add .ai/.gitignore safely.',
      });
    }
  }

  // 3. Roles consistency
  const roleFiles = await listMarkdownNames(path.join(aiDir, 'roles'));
  const diskRoles = new Set(roleFiles.map((name) => path.basename(name, '.md')));

  if (config) {
    const configRoles = new Set(config.roles);
    for (const role of configRoles) {
      if (!diskRoles.has(role)) {
        findings.push({
          level: 'error',
          code: 'roles/missing-file',
          message: `Role "${role}" is listed in .ai/config.yaml, but .ai/roles/${role}.md does not exist.`,
          hint: 'Run `octo init --upgrade` or remove the role from .ai/config.yaml.',
        });
      }
    }
    for (const diskRole of diskRoles) {
      if (!configRoles.has(diskRole)) {
        findings.push({
          level: 'warn',
          code: 'roles/unlisted-in-config',
          message: `.ai/roles/${diskRole}.md exists on disk, but "${diskRole}" is not listed in .ai/config.yaml.`,
          hint: `Add "- ${diskRole}" under roles in .ai/config.yaml.`,
        });
      }
    }
  }

  // 4. Tasks, Issues, ADRs frontmatter & DAG validation
  const [taskScan, issueScan, adrFiles] = await Promise.all([
    scanHandoffTasks(cwd),
    scanIssues(cwd),
    listMarkdownNames(path.join(aiDir, 'adr')),
  ]);

  for (const w of [...taskScan.warnings, ...issueScan.warnings]) {
    const isParseError = w.includes('failed to parse frontmatter');
    findings.push({
      level: isParseError ? 'error' : 'warn',
      code: isParseError ? 'frontmatter/parse-error' : 'frontmatter/invalid-enum',
      message: w,
    });
  }

  // Validate ADR frontmatter
  const seenAdrIds = new Map<string, string>();
  for (const adrName of adrFiles) {
    const relPath = path.posix.join('.ai', 'adr', adrName);
    try {
      const raw = await readFile(path.join(aiDir, 'adr', adrName), 'utf8');
      const parsed = matter(raw);
      const id =
        typeof parsed.data.id === 'string' && parsed.data.id.trim().length > 0
          ? parsed.data.id.trim()
          : path.basename(adrName, '.md');
      const prev = seenAdrIds.get(id.toLowerCase());
      if (prev) {
        findings.push({
          level: 'error',
          code: 'adr/duplicate-id',
          message: `Duplicate ADR id "${id}" in ${relPath} and ${prev}.`,
        });
      } else {
        seenAdrIds.set(id.toLowerCase(), relPath);
      }
    } catch (error) {
      findings.push({
        level: 'error',
        code: 'frontmatter/parse-error',
        message: `${relPath}: failed to parse frontmatter (${error instanceof Error ? error.message : String(error)})`,
      });
    }
  }

  // Duplicate task IDs, unknown owners, broken depends_on, bloat check
  const seenTaskIds = new Map<string, string>();
  for (const task of taskScan.items) {
    const lowerId = task.id.toLowerCase();
    const prev = seenTaskIds.get(lowerId);
    if (prev) {
      findings.push({
        level: 'error',
        code: 'tasks/duplicate-id',
        message: `Duplicate task id "${task.id}" in ${task.relativePath} and ${prev}.`,
      });
    } else {
      seenTaskIds.set(lowerId, task.relativePath);
    }

    if (
      task.status !== 'done' &&
      task.owner !== 'human' &&
      task.owner !== 'unassigned' &&
      diskRoles.size > 0 &&
      !diskRoles.has(task.owner)
    ) {
      findings.push({
        level: 'warn',
        code: 'tasks/unknown-owner',
        message: `${task.relativePath} (${task.id}) assigns owner "${task.owner}", which is not in .ai/roles/.`,
      });
    }

    // Check task file bloat on active tasks
    if (task.status !== 'done') {
      try {
        const raw = await readFile(path.join(cwd, task.relativePath), 'utf8');
        const lines = countLines(raw);
        if (lines > HANDOFF_BLOAT_LINE_WARNING) {
          findings.push({
            level: 'warn',
            code: 'hygiene/bloated-task-file',
            message: `${task.relativePath} is ${lines} lines long (recommended <150 lines).`,
            hint: 'Move raw command output into local ignored .ai/handoff/verification-*.txt files.',
          });
        }
      } catch {
        // Ignore unreadable file.
      }
    }
  }

  const lookup = buildTaskLookup(taskScan.items);
  for (const task of taskScan.items) {
    for (const rawDep of task.depends_on) {
      const depKey = rawDep.trim().toLowerCase().replace(/\.md$/i, '');
      if (depKey.length === 0) {
        continue;
      }
      if (depKey === task.id.toLowerCase()) {
        findings.push({
          level: 'error',
          code: 'tasks/self-dependency',
          message: `${task.relativePath} (${task.id}) lists itself in depends_on.`,
        });
      } else if (!lookup.has(depKey)) {
        findings.push({
          level: 'error',
          code: 'tasks/broken-depends-on',
          message: `${task.relativePath} (${task.id}) depends on "${rawDep}", which does not exist in .ai/handoff/.`,
        });
      }
    }
  }

  const cycles = detectDependencyCycles(taskScan.items);
  for (const cycle of cycles) {
    findings.push({
      level: 'error',
      code: 'tasks/dependency-cycle',
      message: `Circular task dependency detected: ${cycle}`,
    });
  }

  // Duplicate issue IDs & active issue owners
  const seenIssueIds = new Map<string, string>();
  for (const issue of issueScan.items) {
    const lowerId = issue.id.toLowerCase();
    const prev = seenIssueIds.get(lowerId);
    if (prev) {
      findings.push({
        level: 'error',
        code: 'issues/duplicate-id',
        message: `Duplicate issue id "${issue.id}" in ${issue.relativePath} and ${prev}.`,
      });
    } else {
      seenIssueIds.set(lowerId, issue.relativePath);
    }

    if (
      isOpenIssue(issue) &&
      issue.owner !== 'human' &&
      issue.owner !== 'unassigned' &&
      diskRoles.size > 0 &&
      !diskRoles.has(issue.owner)
    ) {
      findings.push({
        level: 'warn',
        code: 'issues/unknown-owner',
        message: `${issue.relativePath} (${issue.id}) assigns owner "${issue.owner}", which is not in .ai/roles/.`,
      });
    }
  }

  // 5. Memory health
  const thresholds = config?.memory ?? DEFAULT_MEMORY_THRESHOLDS;
  const memory = await getMemoryHealth(cwd, thresholds);
  if (!memory.exists) {
    findings.push({
      level: 'error',
      code: 'memory/missing-active-state',
      message: 'Missing .ai/memory/active-state.md.',
      hint: 'Run `octo init` to create .ai/memory/active-state.md.',
    });
  } else if (memory.needsCompaction) {
    findings.push({
      level: 'warn',
      code: 'memory/needs-compaction',
      message: `.ai/memory/active-state.md exceeds thresholds (${memory.lines}/${memory.maxLines} lines, ~${memory.estimatedTokens}/${memory.maxTokens} tokens).`,
      hint: 'Run `octo compact` to archive completed items and reset working memory.',
    });
  }

  if (!(await pathExists(path.join(aiDir, 'memory', 'core.md')))) {
    findings.push({
      level: 'warn',
      code: 'memory/missing-core',
      message: 'Missing .ai/memory/core.md.',
      hint: 'Run `octo init` to create .ai/memory/core.md.',
    });
  }

  // 6. Git branch & worktree hygiene
  await checkGitHygiene(cwd, findings);

  const errors = findings.filter((f) => f.level === 'error');
  const warnings = findings.filter((f) => f.level === 'warn');

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    checked: {
      tasks: taskScan.items.length,
      issues: issueScan.items.length,
      adrs: adrFiles.length,
      rolesOnDisk: diskRoles.size,
    },
  };
}

export async function runDoctorCommand(
  options: DoctorCommandOptions = {},
): Promise<DoctorReport> {
  const cwd = options.cwd ?? process.cwd();
  const report = await runDoctorChecks(cwd);

  const failed =
    report.errors.length > 0 || (Boolean(options.strict) && report.warnings.length > 0);
  if (failed) {
    process.exitCode = 1;
  }

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return report;
  }

  const lines: string[] = [
    'Octopus Doctor — Workspace & Git Hygiene',
    '='.repeat(52),
    `Checked: ${report.checked.rolesOnDisk} roles, ${report.checked.tasks} tasks, ${report.checked.issues} issues, ${report.checked.adrs} ADRs`,
  ];

  if (report.errors.length === 0 && report.warnings.length === 0) {
    lines.push('', 'Status: HEALTHY (0 errors, 0 warnings)');
    console.log(lines.join('\n'));
    return report;
  }

  const statusText =
    report.errors.length > 0
      ? `FAILED (${report.errors.length} error(s), ${report.warnings.length} warning(s))`
      : `OK with warnings (0 errors, ${report.warnings.length} warning(s))`;
  lines.push(`Status:  ${statusText}`);

  if (report.errors.length > 0) {
    lines.push('', `Errors (${report.errors.length})`);
    for (const err of report.errors) {
      lines.push(`  x [${err.code}] ${err.message}`);
      if (err.hint) {
        lines.push(`      Hint: ${err.hint}`);
      }
    }
  }

  if (report.warnings.length > 0) {
    lines.push('', `Warnings (${report.warnings.length})`);
    for (const warn of report.warnings) {
      lines.push(`  ! [${warn.code}] ${warn.message}`);
      if (warn.hint) {
        lines.push(`      Hint: ${warn.hint}`);
      }
    }
  }

  console.log(lines.join('\n'));
  return report;
}
