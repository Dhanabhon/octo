import path from 'node:path';
import {
  DEFAULT_MEMORY_THRESHOLDS,
  type MemoryThresholds,
  type ToolName,
} from './config.ts';
import {
  scanHandoffTasks,
  type Priority,
  type TaskItem,
  type TaskStatus,
} from './frontmatter.ts';
import {
  buildLaunchPlan,
  executeLaunchPlan,
  formatLaunchCommand,
  getHeadlessStallHint,
  type LaunchPlan,
} from './launcher.ts';
import { getMemoryHealth } from './memory.ts';

export type QueueStepKind = 'implement' | 'review' | 'rework' | 'hitl_brief';

export interface QueueStep {
  kind: QueueStepKind;
  role: string;
  task: TaskItem;
  retryNumber?: number;
  maxRetries?: number;
}

export interface QueuePromptParams {
  role: string;
  roleRelativePath: string;
  projectLabel: string;
  taskRelativePath: string;
  verificationCommands: string[];
  resolvedTool: ToolName;
  step: QueueStep;
}

export interface DependencyCheck {
  ready: boolean;
  unmet: Array<{ id: string; status: string }>;
}

export interface AutoQueueOptions {
  cwd: string;
  tool: ToolName;
  model?: string;
  roleFilter?: string;
  taskFilter?: string;
  dryRun: boolean;
  maxTasks: number;
  maxRetries: number;
  autoReview: boolean;
  adviseHitl: boolean;
  projectLabel: string;
  verificationCommands: string[];
  memoryThresholds?: MemoryThresholds;
  availableRoles: ReadonlySet<string>;
  buildPrompt: (params: QueuePromptParams) => string;
  executePlan?: (plan: LaunchPlan) => Promise<number>;
}

export interface AutoQueueResult {
  dispatched: number;
  completedIds: string[];
  hitlIds: string[];
  blockedIds: string[];
  stoppedOnError: boolean;
}

const PRIORITY_RANK: Record<Priority, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

const NON_AUTO_REVIEW_OWNERS = new Set(['code-reviewer', 'orchestrator', 'advisor']);

export function compareQueueTasks(a: TaskItem, b: TaskItem): number {
  const rankDiff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
  if (rankDiff !== 0) {
    return rankDiff;
  }
  return a.id.localeCompare(b.id);
}

export function buildTaskLookup(tasks: readonly TaskItem[]): Map<string, TaskItem> {
  const map = new Map<string, TaskItem>();
  for (const task of tasks) {
    map.set(task.id.toLowerCase(), task);
    const stem = path.basename(task.fileName, '.md').toLowerCase();
    if (!map.has(stem)) {
      map.set(stem, task);
    }
  }
  return map;
}

export function evaluateTaskDependencies(
  task: TaskItem,
  lookup: ReadonlyMap<string, TaskItem>,
): DependencyCheck {
  const unmet: Array<{ id: string; status: string }> = [];

  for (const rawDep of task.depends_on) {
    const key = rawDep.trim().toLowerCase().replace(/\.md$/i, '');
    if (key.length === 0) {
      continue;
    }
    const target = lookup.get(key);
    if (!target) {
      unmet.push({ id: rawDep, status: 'missing' });
    } else if (target.status !== 'done') {
      unmet.push({ id: target.id, status: target.status });
    }
  }

  return {
    ready: unmet.length === 0,
    unmet,
  };
}

function matchesTaskFilter(task: TaskItem, taskFilter: string | undefined): boolean {
  if (!taskFilter) {
    return true;
  }
  const normalized = taskFilter.trim().toLowerCase().replace(/\.md$/i, '');
  const stem = path.basename(task.fileName, '.md').toLowerCase();
  return task.id.toLowerCase() === normalized || stem === normalized;
}

function isEligibleForAutoReview(
  task: TaskItem,
  options: {
    autoReview: boolean;
    availableRoles: ReadonlySet<string>;
    roleFilter?: string;
    taskFilter?: string;
    touchedIds: ReadonlySet<string>;
  },
): boolean {
  if (!options.autoReview || !options.availableRoles.has('code-reviewer')) {
    return false;
  }

  if (options.roleFilter && options.roleFilter !== 'code-reviewer') {
    // When scoped to a specific implementation role (e.g. `octo spawn coder --auto`),
    // only auto-review tasks that this run moved into `review`.
    if (!options.touchedIds.has(task.id)) {
      return false;
    }
  }

  const explicitlyForced =
    options.roleFilter === 'code-reviewer' && options.taskFilter !== undefined;
  if (!explicitlyForced && NON_AUTO_REVIEW_OWNERS.has(task.owner)) {
    return false;
  }

  return true;
}

interface QueueSelectionState {
  initialInProgressIds: ReadonlySet<string>;
  activeReworkIds: ReadonlySet<string>;
  reworkCounts: ReadonlyMap<string, number>;
  newlyHitlIds: ReadonlySet<string>;
  briefedHitlIds: ReadonlySet<string>;
  touchedIds: ReadonlySet<string>;
  skippedTaskRoleKeys: ReadonlySet<string>;
  warnings: string[];
}

function selectNextStep(
  tasks: readonly TaskItem[],
  lookup: ReadonlyMap<string, TaskItem>,
  options: AutoQueueOptions,
  state: QueueSelectionState,
  warnedMissingRoleKeys: Set<string>,
): QueueStep | null {
  const candidates = [...tasks]
    .filter((task) => matchesTaskFilter(task, options.taskFilter))
    .sort(compareQueueTasks);

  // 1. Optional 1-minute Advisor brief on newly hit HITL tasks
  if (options.adviseHitl && options.availableRoles.has('advisor')) {
    for (const task of candidates) {
      if (
        task.status === 'hitl_required' &&
        state.newlyHitlIds.has(task.id) &&
        !state.briefedHitlIds.has(task.id)
      ) {
        const key = `${task.id}:advisor:hitl_brief`;
        if (!state.skippedTaskRoleKeys.has(key)) {
          return {
            kind: 'hitl_brief',
            role: 'advisor',
            task,
          };
        }
      }
    }
  }

  // 2. Rework tasks returned to `in_progress` by code-reviewer (or explicitly targeted via --task)
  if (options.roleFilter !== 'code-reviewer') {
    for (const task of candidates) {
      if (task.status !== 'in_progress') {
        continue;
      }
      if (options.roleFilter && task.owner !== options.roleFilter) {
        continue;
      }
      const isTargeted = options.taskFilter !== undefined;
      const isRework = state.activeReworkIds.has(task.id);
      if (!isRework && !isTargeted) {
        continue;
      }

      const deps = evaluateTaskDependencies(task, lookup);
      if (!deps.ready) {
        continue;
      }

      if (!options.availableRoles.has(task.owner)) {
        const warnKey = `${task.id}:${task.owner}`;
        if (!warnedMissingRoleKeys.has(warnKey)) {
          warnedMissingRoleKeys.add(warnKey);
          state.warnings.push(
            `Skipping [${task.id}]: owner role "${task.owner}" is missing from .ai/roles/.`,
          );
        }
        continue;
      }

      const retryNumber = state.reworkCounts.get(task.id) ?? 1;
      if (isRework && retryNumber > options.maxRetries) {
        continue;
      }

      const key = `${task.id}:${task.owner}:in_progress:${retryNumber}`;
      if (state.skippedTaskRoleKeys.has(key)) {
        continue;
      }

      return {
        kind: 'rework',
        role: task.owner,
        task,
        retryNumber: isRework ? retryNumber : undefined,
        maxRetries: isRework ? options.maxRetries : undefined,
      };
    }
  }

  // 3. Review queue (`status: review` -> `code-reviewer`)
  for (const task of candidates) {
    if (task.status !== 'review') {
      continue;
    }
    if (
      !isEligibleForAutoReview(task, {
        autoReview: options.autoReview,
        availableRoles: options.availableRoles,
        roleFilter: options.roleFilter,
        taskFilter: options.taskFilter,
        touchedIds: state.touchedIds,
      })
    ) {
      continue;
    }
    const deps = evaluateTaskDependencies(task, lookup);
    if (!deps.ready) {
      continue;
    }
    const key = `${task.id}:code-reviewer:review`;
    if (state.skippedTaskRoleKeys.has(key)) {
      continue;
    }
    return {
      kind: 'review',
      role: 'code-reviewer',
      task,
    };
  }

  // 4. Ready `todo` tasks
  if (options.roleFilter !== 'code-reviewer') {
    for (const task of candidates) {
      if (task.status !== 'todo') {
        continue;
      }
      if (options.roleFilter && task.owner !== options.roleFilter) {
        continue;
      }
      const deps = evaluateTaskDependencies(task, lookup);
      if (!deps.ready) {
        continue;
      }
      if (!options.availableRoles.has(task.owner)) {
        const warnKey = `${task.id}:${task.owner}`;
        if (!warnedMissingRoleKeys.has(warnKey)) {
          warnedMissingRoleKeys.add(warnKey);
          state.warnings.push(
            `Skipping [${task.id}]: owner role "${task.owner}" is missing from .ai/roles/.`,
          );
        }
        continue;
      }
      const key = `${task.id}:${task.owner}:todo`;
      if (state.skippedTaskRoleKeys.has(key)) {
        continue;
      }
      return {
        kind: 'implement',
        role: task.owner,
        task,
      };
    }
  }

  return null;
}

function describeStepKind(step: QueueStep): string {
  if (step.kind === 'review') {
    return 'code review';
  }
  if (step.kind === 'rework') {
    return step.retryNumber !== undefined && step.maxRetries !== undefined
      ? `review rework ${step.retryNumber}/${step.maxRetries}`
      : 'resume in_progress';
  }
  if (step.kind === 'hitl_brief') {
    return '1-minute HITL decision brief';
  }
  return 'implement task';
}

function printDryRunPlan(
  tasks: readonly TaskItem[],
  scanWarnings: readonly string[],
  options: AutoQueueOptions,
): void {
  const lookup = buildTaskLookup(tasks);
  const filtered = [...tasks]
    .filter((task) => matchesTaskFilter(task, options.taskFilter))
    .sort(compareQueueTasks);

  const samplePrompt = '<task prompt>';
  const samplePlan = buildLaunchPlan({
    tool: options.tool,
    role: options.roleFilter ?? 'coder',
    prompt: samplePrompt,
    cwd: options.cwd,
    model: options.model,
  });

  const lines: string[] = [];
  lines.push(`Octopus Auto-Queue Plan (dry-run) — ${options.projectLabel}`);
  lines.push('='.repeat(56));
  lines.push(`Tool:        ${options.tool} (${samplePlan.command})`);
  lines.push(`Launch cmd:  ${formatLaunchCommand(samplePlan)}`);
  lines.push(
    `Auto-review: ${options.autoReview && options.availableRoles.has('code-reviewer') ? 'enabled (code-reviewer)' : 'disabled'}`,
  );
  lines.push(`Limits:      max-tasks=${options.maxTasks}, max-retries=${options.maxRetries}`);
  if (options.roleFilter) {
    lines.push(`Role filter: ${options.roleFilter}`);
  }
  if (options.taskFilter) {
    lines.push(`Task filter: ${options.taskFilter}`);
  }

  const readyNow: string[] = [];
  const waitingDeps: string[] = [];
  const humanGated: string[] = [];
  let doneCount = 0;

  for (const task of filtered) {
    if (task.status === 'done') {
      doneCount += 1;
      continue;
    }

    const deps = evaluateTaskDependencies(task, lookup);

    if (task.status === 'hitl_required') {
      humanGated.push(
        `  ! [${task.id}] (hitl_required, owner: ${task.owner}) ${task.title}`,
      );
      continue;
    }

    if (task.status === 'blocked') {
      const unblockHint = deps.ready && task.depends_on.length > 0
        ? ' — note: all depends_on are done; set status: todo if ready'
        : '';
      humanGated.push(
        `  - [${task.id}] (blocked, owner: ${task.owner}) ${task.title}${unblockHint}`,
      );
      continue;
    }

    if (task.status === 'in_progress') {
      if (options.taskFilter && deps.ready && options.availableRoles.has(task.owner)) {
        readyNow.push(
          `  ${readyNow.length + 1}. [${task.id}] ${task.owner} (resume in_progress, priority: ${task.priority}) — ${task.title}`,
        );
      } else {
        humanGated.push(
          `  - [${task.id}] (in_progress, owner: ${task.owner}) ${task.title} — skipped to avoid colliding with an active session (pass --task ${task.id} to force)`,
        );
      }
      continue;
    }

    if (task.status === 'review') {
      const canReview = isEligibleForAutoReview(task, {
        autoReview: options.autoReview,
        availableRoles: options.availableRoles,
        roleFilter: options.roleFilter,
        taskFilter: options.taskFilter,
        touchedIds: new Set<string>(),
      });
      if (!deps.ready) {
        const depSummary = deps.unmet.map((d) => `${d.id} [${d.status}]`).join(', ');
        waitingDeps.push(
          `  - [${task.id}] (review, owner: ${task.owner}) -> waiting on ${depSummary}`,
        );
      } else if (canReview) {
        readyNow.push(
          `  ${readyNow.length + 1}. [${task.id}] code-reviewer (review ${task.owner}'s work, priority: ${task.priority}) — ${task.title}`,
        );
      } else {
        humanGated.push(
          `  - [${task.id}] (review, owner: ${task.owner}) ${task.title} — awaiting human review`,
        );
      }
      continue;
    }

    // status === 'todo'
    if (options.roleFilter && options.roleFilter !== task.owner) {
      continue;
    }

    if (!deps.ready) {
      const depSummary = deps.unmet.map((d) => `${d.id} [${d.status}]`).join(', ');
      waitingDeps.push(
        `  - [${task.id}] (${task.owner}, priority: ${task.priority}) ${task.title} -> waiting on ${depSummary}`,
      );
      continue;
    }

    if (!options.availableRoles.has(task.owner)) {
      humanGated.push(
        `  - [${task.id}] (todo, owner: ${task.owner}) ${task.title} — role file .ai/roles/${task.owner}.md missing`,
      );
      continue;
    }

    const reviewSuffix =
      options.autoReview &&
      options.availableRoles.has('code-reviewer') &&
      !NON_AUTO_REVIEW_OWNERS.has(task.owner)
        ? ' -> then code-reviewer'
        : '';

    readyNow.push(
      `  ${readyNow.length + 1}. [${task.id}] ${task.owner} (priority: ${task.priority}${reviewSuffix}) — ${task.title}`,
    );
  }

  lines.push('', `Ready to Dispatch Now (${readyNow.length})`);
  if (readyNow.length === 0) {
    lines.push('  None.');
  } else {
    lines.push(...readyNow);
  }

  lines.push('', `Downstream Queue Waiting on Dependencies (${waitingDeps.length})`);
  if (waitingDeps.length === 0) {
    lines.push('  None.');
  } else {
    lines.push(...waitingDeps);
  }

  lines.push('', `Paused / Human-Gated (${humanGated.length})`);
  if (humanGated.length === 0) {
    lines.push('  None.');
  } else {
    lines.push(...humanGated);
  }

  lines.push('', `Completed Tasks: ${doneCount} / ${filtered.length}`);

  if (scanWarnings.length > 0) {
    lines.push('', `Warnings (${scanWarnings.length})`);
    for (const warning of scanWarnings) {
      lines.push(`  - ${warning}`);
    }
  }

  console.log(lines.join('\n'));
}

export async function runAutoQueue(options: AutoQueueOptions): Promise<AutoQueueResult> {
  const execute = options.executePlan ?? executeLaunchPlan;
  const initialScan = await scanHandoffTasks(options.cwd);

  if (options.dryRun) {
    printDryRunPlan(initialScan.items, initialScan.warnings, options);
    return {
      dispatched: 0,
      completedIds: [],
      hitlIds: initialScan.items
        .filter((t) => t.status === 'hitl_required')
        .map((t) => t.id),
      blockedIds: initialScan.items.filter((t) => t.status === 'blocked').map((t) => t.id),
      stoppedOnError: false,
    };
  }

  const initialInProgressIds = new Set<string>(
    initialScan.items.filter((t) => t.status === 'in_progress').map((t) => t.id),
  );
  const initialDoneIds = new Set<string>(
    initialScan.items.filter((t) => t.status === 'done').map((t) => t.id),
  );

  for (const preExistingId of initialInProgressIds) {
    const preTask = initialScan.items.find((t) => t.id === preExistingId);
    if (preTask && !matchesTaskFilter(preTask, options.taskFilter)) {
      continue;
    }
    if (!options.taskFilter) {
      console.error(
        `[octo auto] Note: skipping pre-existing in_progress task ${preExistingId} to avoid colliding with an active session (use --task ${preExistingId} to resume it).`,
      );
    }
  }

  const activeReworkIds = new Set<string>();
  const reworkCounts = new Map<string, number>();
  const newlyHitlIds = new Set<string>();
  const briefedHitlIds = new Set<string>();
  const touchedIds = new Set<string>();
  const skippedTaskRoleKeys = new Set<string>();
  const warnedMissingRoleKeys = new Set<string>();
  const warnings: string[] = [...initialScan.warnings];

  let dispatched = 0;
  let stoppedOnError = false;
  let stopReason: string | null = null;
  let stopHint: string | null = null;

  while (dispatched < options.maxTasks) {
    const currentScan = await scanHandoffTasks(options.cwd);
    const lookup = buildTaskLookup(currentScan.items);

    const step = selectNextStep(
      currentScan.items,
      lookup,
      options,
      {
        initialInProgressIds,
        activeReworkIds,
        reworkCounts,
        newlyHitlIds,
        briefedHitlIds,
        touchedIds,
        skippedTaskRoleKeys,
        warnings,
      },
      warnedMissingRoleKeys,
    );

    if (!step) {
      break;
    }

    dispatched += 1;
    const prevStatus: TaskStatus = step.task.status;
    const roleRelativePath = path.posix.join('.ai', 'roles', `${step.role}.md`);

    const prompt = options.buildPrompt({
      role: step.role,
      roleRelativePath,
      projectLabel: options.projectLabel,
      taskRelativePath: step.task.relativePath,
      verificationCommands: options.verificationCommands,
      resolvedTool: options.tool,
      step,
    });

    const plan = buildLaunchPlan({
      tool: options.tool,
      role: step.role,
      prompt,
      cwd: options.cwd,
      model: options.model,
    });

    console.error(
      `\n[octo auto ${dispatched}/${options.maxTasks}] Dispatching "${step.role}" on ${step.task.id} (${describeStepKind(step)}: ${step.task.title})`,
    );
    console.error(`[octo auto] Command: ${formatLaunchCommand(plan)}`);

    let exitCode: number;
    try {
      exitCode = await execute(plan);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      stopReason = `Failed to launch "${plan.command}" for ${step.task.id} (${step.role}): ${message}`;
      console.error(`[octo auto] ${stopReason}`);
      stoppedOnError = true;
      process.exitCode = 1;
      break;
    }

    if (exitCode !== 0) {
      stopReason = `Session for ${step.task.id} (${step.role}) exited with code ${exitCode}. Stopping queue so you can inspect the workspace.`;
      console.error(`[octo auto] ${stopReason}`);
      stoppedOnError = true;
      process.exitCode = exitCode;
      break;
    }

    const afterScan = await scanHandoffTasks(options.cwd);
    const afterLookup = buildTaskLookup(afterScan.items);
    const updatedTask = afterLookup.get(step.task.id.toLowerCase());

    if (!updatedTask) {
      stopReason = `Task ${step.task.id} could not be found after session completed. Stopping queue.`;
      console.error(`[octo auto] ${stopReason}`);
      stoppedOnError = true;
      process.exitCode = 1;
      break;
    }

    const newStatus = updatedTask.status;
    console.error(`[octo auto] ${updatedTask.id}: ${prevStatus} -> ${newStatus}`);

    if (step.kind === 'hitl_brief') {
      briefedHitlIds.add(updatedTask.id);
      continue;
    }

    if (step.kind === 'review') {
      if (newStatus === 'done') {
        activeReworkIds.delete(updatedTask.id);
        continue;
      }

      if (newStatus === 'in_progress') {
        const nextRetry = (reworkCounts.get(updatedTask.id) ?? 0) + 1;
        reworkCounts.set(updatedTask.id, nextRetry);
        if (nextRetry <= options.maxRetries) {
          activeReworkIds.add(updatedTask.id);
          console.error(
            `[octo auto] code-reviewer returned ${updatedTask.id} to in_progress (queued rework ${nextRetry}/${options.maxRetries}).`,
          );
        } else {
          activeReworkIds.delete(updatedTask.id);
          console.error(
            `[octo auto] ${updatedTask.id} reached max review retries (${options.maxRetries}). Leaving in_progress for human inspection.`,
          );
        }
        continue;
      }

      if (newStatus === 'hitl_required') {
        activeReworkIds.delete(updatedTask.id);
        newlyHitlIds.add(updatedTask.id);
        console.error(`[octo auto] ${updatedTask.id} escalated to hitl_required.`);
        continue;
      }

      if (newStatus === 'blocked') {
        activeReworkIds.delete(updatedTask.id);
        console.error(`[octo auto] ${updatedTask.id} marked blocked.`);
        continue;
      }

      // Status remained `review` (or moved back to `todo` unexpectedly).
      stopReason = `code-reviewer exited with ${updatedTask.id} in status "${newStatus}" (expected "done", "in_progress", "blocked", or "hitl_required"). Stopping queue so you can inspect.`;
      console.error(`[octo auto] ${stopReason}`);
      stopHint = getHeadlessStallHint(options.tool);
      if (stopHint) {
        console.error(`[octo auto] ${stopHint}`);
      }
      stoppedOnError = true;
      process.exitCode = 1;
      break;
    }

    // step.kind === 'implement' | 'rework'
    touchedIds.add(updatedTask.id);

    if (newStatus === 'review' || newStatus === 'done') {
      activeReworkIds.delete(updatedTask.id);
      continue;
    }

    if (newStatus === 'hitl_required') {
      activeReworkIds.delete(updatedTask.id);
      newlyHitlIds.add(updatedTask.id);
      console.error(`[octo auto] ${updatedTask.id} paused for human approval (hitl_required).`);
      continue;
    }

    if (newStatus === 'blocked') {
      activeReworkIds.delete(updatedTask.id);
      console.error(`[octo auto] ${updatedTask.id} marked blocked.`);
      continue;
    }

    // Task stayed in `todo` or stopped mid-flight in `in_progress`: halt rather than running
    // subsequent tasks on a potentially half-edited working tree.
    stopReason = `Role "${step.role}" exited with ${updatedTask.id} still in status "${newStatus}" (expected "review", "done", "blocked", or "hitl_required"). Stopping queue to protect the working tree.`;
    console.error(`[octo auto] ${stopReason}`);
    stopHint = getHeadlessStallHint(options.tool);
    if (stopHint) {
      console.error(`[octo auto] ${stopHint}`);
    }
    stoppedOnError = true;
    process.exitCode = 1;
    break;
  }

  const finalScan = await scanHandoffTasks(options.cwd);
  const finalLookup = buildTaskLookup(finalScan.items);
  const finalTasks = finalScan.items.filter((t) => matchesTaskFilter(t, options.taskFilter));

  const newlyCompleted = finalTasks
    .filter((t) => t.status === 'done' && !initialDoneIds.has(t.id))
    .map((t) => t.id);
  const awaitingReview = finalTasks.filter((t) => t.status === 'review');
  const hitlTasks = finalTasks.filter((t) => t.status === 'hitl_required');
  const blockedTasks = finalTasks.filter((t) => t.status === 'blocked');
  const remainingTodo = finalTasks.filter((t) => t.status === 'todo');

  const memory = await getMemoryHealth(
    options.cwd,
    options.memoryThresholds ?? DEFAULT_MEMORY_THRESHOLDS,
  );

  const summary: string[] = [];
  summary.push('', `Octopus Auto-Queue Summary — ${options.projectLabel}`);
  summary.push('='.repeat(52));
  summary.push(`Dispatches run:   ${dispatched}`);
  summary.push(
    `Completed in run: ${newlyCompleted.length > 0 ? newlyCompleted.join(', ') : 'none'}`,
  );

  if (dispatched >= options.maxTasks) {
    summary.push(
      `Note:             Reached --max-tasks limit (${options.maxTasks}). Re-run \`octo spawn --auto\` to continue.`,
    );
  }
  if (stopReason) {
    summary.push(`Stopped early:    ${stopReason}`);
  }
  if (stopHint) {
    summary.push(`Hint:             ${stopHint}`);
  }

  if (awaitingReview.length > 0) {
    summary.push('', `Awaiting Review (${awaitingReview.length})`);
    for (const task of awaitingReview) {
      summary.push(`  - [${task.id}] ${task.title} (owner: ${task.owner})`);
    }
  }

  if (hitlTasks.length > 0) {
    summary.push('', `HITL Attention Queue (${hitlTasks.length})`);
    for (const task of hitlTasks) {
      summary.push(`  ! [${task.id}] ${task.title} (${task.relativePath})`);
    }
    if (options.availableRoles.has('advisor') && !options.adviseHitl) {
      const sampleId = hitlTasks[0]?.id ?? 'TASK-001';
      summary.push(
        `  Tip: Run \`octo spawn advisor --task ${sampleId} --run\` (or pass \`--advise-hitl\`) for a 1-minute decision brief.`,
      );
    }
  }

  if (blockedTasks.length > 0) {
    summary.push('', `Blocked (${blockedTasks.length})`);
    for (const task of blockedTasks) {
      const deps = evaluateTaskDependencies(task, finalLookup);
      const hint =
        deps.ready && task.depends_on.length > 0
          ? ' (all depends_on are done; set status: todo if ready)'
          : '';
      summary.push(`  - [${task.id}] ${task.title}${hint}`);
    }
  }

  if (remainingTodo.length > 0) {
    summary.push('', `Remaining Todo (${remainingTodo.length})`);
    for (const task of remainingTodo) {
      const deps = evaluateTaskDependencies(task, finalLookup);
      const reason = deps.ready
        ? 'ready'
        : `waiting on ${deps.unmet.map((d) => `${d.id} [${d.status}]`).join(', ')}`;
      summary.push(`  - [${task.id}] (${task.owner}) ${task.title} — ${reason}`);
    }
  }

  if (warnings.length > 0) {
    summary.push('', `Warnings (${warnings.length})`);
    for (const warning of warnings) {
      summary.push(`  - ${warning}`);
    }
  }

  if (memory.exists && memory.needsCompaction) {
    summary.push(
      '',
      `Memory Health: WARNING (${memory.lines}/${memory.maxLines} lines, ~${memory.estimatedTokens}/${memory.maxTokens} tokens). Run \`octo compact\`.`,
    );
  }

  console.log(summary.join('\n'));

  return {
    dispatched,
    completedIds: newlyCompleted,
    hitlIds: hitlTasks.map((t) => t.id),
    blockedIds: blockedTasks.map((t) => t.id),
    stoppedOnError,
  };
}
