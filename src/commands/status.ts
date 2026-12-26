import { access } from 'node:fs/promises';
import path from 'node:path';
import {
  DEFAULT_MEMORY_THRESHOLDS,
  getAiDir,
  loadConfig,
} from '../core/config.ts';
import {
  isOpenIssue,
  scanHandoffTasks,
  scanIssues,
  SEVERITIES,
  TASK_STATUSES,
  type IssueSeverity,
  type TaskItem,
  type TaskStatus,
} from '../core/frontmatter.ts';
import { getMemoryHealth } from '../core/memory.ts';

export interface StatusCommandOptions {
  cwd?: string;
}

const STATUS_LABELS: Record<TaskStatus, string> = {
  todo: 'todo',
  in_progress: 'in_progress',
  review: 'review',
  blocked: 'blocked',
  hitl_required: 'hitl_required',
  done: 'done',
};

async function dirExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export async function runStatusCommand(options: StatusCommandOptions = {}): Promise<void> {
  const cwd = options.cwd ?? process.cwd();
  const aiDir = getAiDir(cwd);

  if (!(await dirExists(aiDir))) {
    console.error('No .ai/ directory found in current directory. Run `octo init` first.');
    process.exitCode = 1;
    return;
  }

  const config = await loadConfig(cwd);
  const thresholds = config?.memory ?? DEFAULT_MEMORY_THRESHOLDS;
  const projectLabel = config ? config.project_name : path.basename(cwd);
  const presetLabel = config ? config.preset : 'unknown';

  const [taskScan, issueScan, memory] = await Promise.all([
    scanHandoffTasks(cwd),
    scanIssues(cwd),
    getMemoryHealth(cwd, thresholds),
  ]);

  const tasksByStatus: Record<TaskStatus, TaskItem[]> = {
    todo: [],
    in_progress: [],
    review: [],
    blocked: [],
    hitl_required: [],
    done: [],
  };

  for (const task of taskScan.items) {
    tasksByStatus[task.status].push(task);
  }

  const hitlTasks = tasksByStatus.hitl_required;
  const hitlIssues = issueScan.items.filter(
    (issue) => issue.status.toLowerCase() === 'hitl_required',
  );

  const openIssues = issueScan.items.filter(isOpenIssue);
  const severityCounts: Record<IssueSeverity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
  };
  for (const issue of openIssues) {
    severityCounts[issue.severity] += 1;
  }

  const lines: string[] = [];
  lines.push(`Octopus Status — ${projectLabel} (preset: ${presetLabel})`);
  lines.push('='.repeat(52));

  lines.push('', `Tasks (${taskScan.items.length} total)`);
  for (const status of TASK_STATUSES) {
    const group = tasksByStatus[status];
    lines.push(`  ${STATUS_LABELS[status]}: ${group.length}`);
    for (const task of group) {
      lines.push(`    - [${task.id}] ${task.title} (owner: ${task.owner}, priority: ${task.priority})`);
    }
  }

  const hitlTotal = hitlTasks.length + hitlIssues.length;
  lines.push('', `HITL Attention Queue (${hitlTotal})`);
  if (hitlTotal === 0) {
    lines.push('  None — all clear.');
  } else {
    for (const task of hitlTasks) {
      lines.push(`  ! [TASK ${task.id}] ${task.title} (${task.relativePath})`);
    }
    for (const issue of hitlIssues) {
      lines.push(`  ! [ISSUE ${issue.id}] ${issue.title} (${issue.relativePath})`);
    }
  }

  lines.push('', `Open Issues (${openIssues.length} open / ${issueScan.items.length} total)`);
  lines.push(
    `  ${SEVERITIES.map((severity) => `${severity}: ${severityCounts[severity]}`).join(' | ')}`,
  );
  for (const issue of openIssues) {
    lines.push(
      `    - [${issue.id}] (${issue.severity}) ${issue.title} [status: ${issue.status}]`,
    );
  }

  lines.push('', 'Memory Health (.ai/memory/active-state.md)');
  if (!memory.exists) {
    lines.push('  MISSING — .ai/memory/active-state.md not found.');
  } else {
    const statusTag = memory.needsCompaction ? 'WARNING (compact recommended)' : 'OK';
    lines.push(`  Status: ${statusTag}`);
    lines.push(`  Lines:  ${memory.lines} / ${memory.maxLines}`);
    lines.push(`  Tokens: ~${memory.estimatedTokens} / ${memory.maxTokens}`);
    if (memory.needsCompaction) {
      lines.push('  Action: Run `octo compact` to generate a compaction prompt.');
    }
  }

  const warnings = [...taskScan.warnings, ...issueScan.warnings];
  if (warnings.length > 0) {
    lines.push('', `Warnings (${warnings.length})`);
    for (const warning of warnings) {
      lines.push(`  - ${warning}`);
    }
  }

  console.log(lines.join('\n'));
}
