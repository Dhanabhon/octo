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
import { buildTaskLookup, evaluateTaskDependencies } from '../core/queue.ts';

export interface StatusCommandOptions {
  cwd?: string;
  hitl?: boolean;
  json?: boolean;
  all?: boolean;
}

const DEFAULT_DONE_PREVIEW_LIMIT = 5;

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

  const taskLookup = buildTaskLookup(taskScan.items);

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

  const todoEvaluations = tasksByStatus.todo.map((task) => ({
    task,
    deps: evaluateTaskDependencies(task, taskLookup),
  }));
  const readyTodoCount = todoEvaluations.filter((e) => e.deps.ready).length;
  const waitingTodoCount = todoEvaluations.length - readyTodoCount;

  const hitlTasks = tasksByStatus.hitl_required;
  const hitlIssues = issueScan.items.filter(
    (issue) => issue.status.toLowerCase() === 'hitl_required',
  );
  const hitlTotal = hitlTasks.length + hitlIssues.length;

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

  const warnings = [...taskScan.warnings, ...issueScan.warnings];

  if (options.json) {
    if (options.hitl) {
      console.log(
        JSON.stringify(
          {
            project: projectLabel,
            preset: presetLabel,
            hitlTotal,
            tasks: hitlTasks,
            issues: hitlIssues,
          },
          null,
          2,
        ),
      );
      return;
    }

    const payload = {
      project: projectLabel,
      preset: presetLabel,
      counts: {
        total: taskScan.items.length,
        todo: tasksByStatus.todo.length,
        todoReady: readyTodoCount,
        todoWaiting: waitingTodoCount,
        in_progress: tasksByStatus.in_progress.length,
        review: tasksByStatus.review.length,
        blocked: tasksByStatus.blocked.length,
        hitl_required: tasksByStatus.hitl_required.length,
        done: tasksByStatus.done.length,
      },
      tasks: taskScan.items.map((task) => {
        const deps = evaluateTaskDependencies(task, taskLookup);
        return {
          ...task,
          ready: task.status === 'todo' ? deps.ready : false,
          unmetDependencies: deps.unmet,
        };
      }),
      hitl: {
        total: hitlTotal,
        tasks: hitlTasks,
        issues: hitlIssues,
      },
      issues: {
        total: issueScan.items.length,
        open: openIssues.length,
        bySeverity: severityCounts,
        openItems: openIssues,
      },
      memory,
      warnings,
    };

    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  if (options.hitl) {
    const hitlLines: string[] = [
      `HITL Attention Queue — ${projectLabel} (${hitlTotal})`,
      '='.repeat(52),
    ];
    if (hitlTotal === 0) {
      hitlLines.push('  None — all clear.');
    } else {
      for (const task of hitlTasks) {
        hitlLines.push(
          `  ! [TASK ${task.id}] ${task.title} (owner: ${task.owner}, ${task.relativePath})`,
        );
      }
      for (const issue of hitlIssues) {
        hitlLines.push(
          `  ! [ISSUE ${issue.id}] ${issue.title} (owner: ${issue.owner}, ${issue.relativePath})`,
        );
      }
    }
    console.log(hitlLines.join('\n'));
    return;
  }

  const lines: string[] = [];
  lines.push(`Octopus Status — ${projectLabel} (preset: ${presetLabel})`);
  lines.push('='.repeat(52));

  lines.push('', `Tasks (${taskScan.items.length} total)`);
  for (const status of TASK_STATUSES) {
    const group = tasksByStatus[status];

    if (status === 'todo') {
      const breakdown =
        group.length > 0 ? ` (${readyTodoCount} ready, ${waitingTodoCount} waiting)` : '';
      lines.push(`  todo: ${group.length}${breakdown}`);
      for (const { task, deps } of todoEvaluations) {
        const depNote = deps.ready
          ? '[ready]'
          : `[waiting on ${deps.unmet.map((u) => `${u.id} (${u.status})`).join(', ')}]`;
        lines.push(
          `    - [${task.id}] ${task.title} (owner: ${task.owner}, priority: ${task.priority}) ${depNote}`,
        );
      }
      continue;
    }

    if (status === 'blocked') {
      lines.push(`  blocked: ${group.length}`);
      for (const task of group) {
        const deps = evaluateTaskDependencies(task, taskLookup);
        const hint =
          task.depends_on.length > 0 && deps.ready ? ' [all depends_on done]' : '';
        lines.push(
          `    - [${task.id}] ${task.title} (owner: ${task.owner}, priority: ${task.priority})${hint}`,
        );
      }
      continue;
    }

    if (status === 'done' && !options.all && group.length > DEFAULT_DONE_PREVIEW_LIMIT) {
      const hiddenCount = group.length - DEFAULT_DONE_PREVIEW_LIMIT;
      const recentDone = group.slice(-DEFAULT_DONE_PREVIEW_LIMIT);
      lines.push(
        `  done: ${group.length} (showing latest ${DEFAULT_DONE_PREVIEW_LIMIT}, ${hiddenCount} earlier hidden; pass --all to list all)`,
      );
      for (const task of recentDone) {
        lines.push(
          `    - [${task.id}] ${task.title} (owner: ${task.owner}, priority: ${task.priority})`,
        );
      }
      continue;
    }

    lines.push(`  ${STATUS_LABELS[status]}: ${group.length}`);
    for (const task of group) {
      lines.push(
        `    - [${task.id}] ${task.title} (owner: ${task.owner}, priority: ${task.priority})`,
      );
    }
  }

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

  if (warnings.length > 0) {
    lines.push('', `Warnings (${warnings.length})`);
    for (const warning of warnings) {
      lines.push(`  - ${warning}`);
    }
  }

  console.log(lines.join('\n'));
}
