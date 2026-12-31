import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { runCompactCommand } from '../src/commands/compact.ts';
import { runInitCommand } from '../src/commands/init.ts';
import { runSpawnCommand } from '../src/commands/spawn.ts';
import { runStatusCommand } from '../src/commands/status.ts';
import { runVersionCommand } from '../src/commands/version.ts';
import { loadConfig, PRESET_ROLES } from '../src/core/config.ts';
import { scanHandoffTasks } from '../src/core/frontmatter.ts';
import { runAutoQueue } from '../src/core/queue.ts';

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'octo-cmd-test-'));
  try {
    await fn(dir);
  } finally {
    process.exitCode = 0;
    await rm(dir, { recursive: true, force: true });
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function captureConsole<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; stdout: string; stderr: string }> {
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  const origLog = console.log;
  const origErr = console.error;

  console.log = (...args: unknown[]) => {
    outChunks.push(args.map((a) => String(a)).join(' '));
  };
  console.error = (...args: unknown[]) => {
    errChunks.push(args.map((a) => String(a)).join(' '));
  };

  try {
    const result = await fn();
    return {
      result,
      stdout: outChunks.join('\n'),
      stderr: errChunks.join('\n'),
    };
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
}

describe('commands/init existing-project ergonomics & preset upgrades', () => {
  it('supports --dry-run, auto-detects verify commands, merges AGENTS.md, and stops spawn warnings', async () => {
    await withTempDir(async (dir) => {
      await writeFile(
        path.join(dir, 'AGENTS.md'),
        '# Custom Project Rules\n\nKeep domain core pure.\n',
        'utf8',
      );
      await writeFile(
        path.join(dir, 'package.json'),
        JSON.stringify({
          name: 'existing-service',
          scripts: {
            typecheck: 'tsc --noEmit',
            test: 'node --test',
          },
        }),
        'utf8',
      );

      // 1. Dry-run writes nothing to disk
      const dryOut = await captureConsole(() =>
        runInitCommand({ cwd: dir, preset: 'solo', dryRun: true, yes: true }),
      );
      assert.equal(dryOut.stdout.includes('DRY-RUN'), true);
      assert.equal(await exists(path.join(dir, '.ai')), false);

      // 2. Non-destructive init preserves AGENTS.md, detects verify commands, and prints bootstrap prompt
      const initOut = await captureConsole(() =>
        runInitCommand({ cwd: dir, preset: 'solo', yes: true }),
      );
      assert.equal(initOut.stdout.includes('Existing project detected'), true);
      assert.equal(initOut.stdout.includes('octo init --merge'), true);

      const cfg = await loadConfig(dir);
      assert.ok(cfg);
      assert.equal(cfg.preset, 'solo');
      assert.deepEqual(cfg.verification.commands, ['npm run typecheck', 'npm test']);

      // 3. `octo spawn` warns when existing AGENTS.md lacks octo governance section
      const spawnBeforeMerge = await captureConsole(() =>
        runSpawnCommand('coder', { cwd: dir, raw: true }),
      );
      assert.equal(
        spawnBeforeMerge.stderr.includes('AGENTS.md does not mention both'),
        true,
      );

      // 4. `octo init --merge` appends marker block safely without overwriting original rules
      const mergeOut = await captureConsole(() =>
        runInitCommand({ cwd: dir, merge: true, yes: true }),
      );
      assert.equal(mergeOut.stdout.includes('Merged:      1'), true);

      const mergedAgents = await readFile(path.join(dir, 'AGENTS.md'), 'utf8');
      assert.equal(mergedAgents.includes('Keep domain core pure.'), true);
      assert.equal(mergedAgents.includes('<!-- OCTO_START -->'), true);

      // 5. `octo spawn` warning clears after --merge
      const spawnAfterMerge = await captureConsole(() =>
        runSpawnCommand('coder', { cwd: dir, raw: true }),
      );
      assert.equal(
        spawnAfterMerge.stderr.includes('AGENTS.md does not mention both'),
        false,
      );
    });
  });

  it('upgrades preset from solo to standard and refreshes role templates without touching memory', async () => {
    await withTempDir(async (dir) => {
      await captureConsole(() =>
        runInitCommand({ cwd: dir, preset: 'solo', yes: true }),
      );

      // Customize memory and simulate an outdated role template
      const customCore = '# Custom Core Memory\n- Never lose user edits.\n';
      await writeFile(path.join(dir, '.ai', 'memory', 'core.md'), customCore, 'utf8');
      await writeFile(path.join(dir, '.ai', 'roles', 'coder.md'), '# Outdated coder\n', 'utf8');

      assert.equal(await exists(path.join(dir, '.ai', 'roles', 'advisor.md')), false);

      // Upgrade preset to standard + --upgrade protocol templates
      await captureConsole(() =>
        runInitCommand({
          cwd: dir,
          preset: 'standard',
          upgrade: true,
          yes: true,
        }),
      );

      const upgradedCfg = await loadConfig(dir);
      assert.ok(upgradedCfg);
      assert.equal(upgradedCfg.preset, 'standard');
      assert.deepEqual(upgradedCfg.roles, [...PRESET_ROLES.standard]);

      // New roles added, outdated role refreshed, and core.md preserved untouched!
      assert.equal(await exists(path.join(dir, '.ai', 'roles', 'advisor.md')), true);
      assert.equal(await exists(path.join(dir, '.ai', 'roles', 'code-reviewer.md')), true);

      const refreshedCoder = await readFile(
        path.join(dir, '.ai', 'roles', 'coder.md'),
        'utf8',
      );
      assert.equal(refreshedCoder.includes('# Role: Coder'), true);

      const preservedCore = await readFile(
        path.join(dir, '.ai', 'memory', 'core.md'),
        'utf8',
      );
      assert.equal(preservedCore, customCore);
    });
  });
});

describe('core/queue & commands/status/compact/version', () => {
  it('executes dependency queue, review rework loop, HITL advisor brief, and skips pre-existing in_progress', async () => {
    await withTempDir(async (dir) => {
      await captureConsole(() =>
        runInitCommand({ cwd: dir, preset: 'standard', yes: true }),
      );

      const writeTask = async (
        id: string,
        owner: string,
        status: string,
        priority: string,
        dependsOn: string[] = [],
      ) => {
        await writeFile(
          path.join(dir, '.ai', 'handoff', `${id}.md`),
          [
            '---',
            `id: ${id}`,
            `title: Task ${id}`,
            `owner: ${owner}`,
            'created_by: orchestrator',
            `status: ${status}`,
            `priority: ${priority}`,
            `depends_on: [${dependsOn.join(', ')}]`,
            'updated_at: 2026-12-27T00:00:00Z',
            '---',
            '',
            '## Handoff Notes',
            '- Ready.',
          ].join('\n'),
          'utf8',
        );
      };

      await writeTask('TASK-001', 'coder', 'todo', 'high');
      await writeTask('TASK-002', 'ux-ui', 'todo', 'medium', ['TASK-001']);
      await writeTask('TASK-003', 'coder', 'todo', 'critical');
      await writeTask('TASK-004', 'coder', 'in_progress', 'critical'); // Pre-existing active session

      const dispatches: string[] = [];
      let reviewerPassOn001 = 0;

      const queueOut = await captureConsole(() =>
        runAutoQueue({
          cwd: dir,
          tool: 'codex',
          dryRun: false,
          maxTasks: 20,
          maxRetries: 2,
          autoReview: true,
          adviseHitl: true,
          projectLabel: 'test-proj',
          verificationCommands: ['bun test'],
          availableRoles: new Set(PRESET_ROLES.standard),
          buildPrompt: (p) => `${p.role}:${p.taskRelativePath}:${p.step.kind}`,
          executePlan: async (plan) => {
            const role = plan.env.OCTO_SPAWN_ROLE ?? '';
            const prompt = plan.args[plan.args.length - 1] ?? '';
            const match = prompt.match(/(TASK-\d+)\.md/);
            assert.ok(match?.[1]);
            const taskId = match[1];
            dispatches.push(`${role}:${taskId}`);

            const filePath = path.join(dir, '.ai', 'handoff', `${taskId}.md`);
            const raw = await readFile(filePath, 'utf8');
            const updateStatus = async (next: string) => {
              await writeFile(
                filePath,
                raw.replace(/^status:\s*\S+/m, `status: ${next}`),
                'utf8',
              );
            };

            if (taskId === 'TASK-003') {
              if (role === 'coder') {
                await updateStatus('hitl_required');
              }
            } else if (taskId === 'TASK-001') {
              if (role === 'coder') {
                await updateStatus('review');
              } else if (role === 'code-reviewer') {
                reviewerPassOn001 += 1;
                await updateStatus(reviewerPassOn001 === 1 ? 'in_progress' : 'done');
              }
            } else if (taskId === 'TASK-002') {
              await updateStatus(role === 'ux-ui' ? 'review' : 'done');
            }
            return 0;
          },
        }),
      );

      assert.equal(queueOut.result.stoppedOnError, false);
      assert.deepEqual(dispatches, [
        'coder:TASK-003',
        'advisor:TASK-003',
        'coder:TASK-001',
        'code-reviewer:TASK-001',
        'coder:TASK-001',
        'code-reviewer:TASK-001',
        'ux-ui:TASK-002',
        'code-reviewer:TASK-002',
      ]);
      assert.deepEqual(queueOut.result.completedIds, ['TASK-001', 'TASK-002']);
      assert.deepEqual(queueOut.result.hitlIds, ['TASK-003']);

      // TASK-004 (pre-existing in_progress) was never touched
      const scanAfter = await scanHandoffTasks(dir);
      const task4 = scanAfter.items.find((t) => t.id === 'TASK-004');
      assert.equal(task4?.status, 'in_progress');

      // Status, compact, and offline version JSON all run cleanly
      const statusOut = await captureConsole(() => runStatusCommand({ cwd: dir }));
      assert.equal(statusOut.stdout.includes('HITL Attention Queue (1)'), true);

      const compactOut = await captureConsole(() => runCompactCommand({ cwd: dir }));
      assert.equal(compactOut.stdout.includes('milestone-01.md'), true);

      const versionOut = await captureConsole(() =>
        runVersionCommand({ check: false, json: true }),
      );
      const parsedVersion = JSON.parse(versionOut.stdout) as { version: string };
      assert.equal(parsedVersion.version, '0.4.2');
    });
  });

  it('prints permission hint when antigravity exits 0 without advancing task status', async () => {
    await withTempDir(async (dir) => {
      await captureConsole(() =>
        runInitCommand({ cwd: dir, preset: 'standard', yes: true }),
      );

      await writeFile(
        path.join(dir, '.ai', 'handoff', 'TASK-001.md'),
        [
          '---',
          'id: TASK-001',
          'title: Task TASK-001',
          'owner: coder',
          'created_by: orchestrator',
          'status: todo',
          'priority: high',
          'depends_on: []',
          'updated_at: 2026-12-28T00:00:00Z',
          '---',
          '',
          '## Handoff Notes',
          '- Ready.',
        ].join('\n'),
        'utf8',
      );

      const queueOut = await captureConsole(() =>
        runAutoQueue({
          cwd: dir,
          tool: 'antigravity',
          dryRun: false,
          maxTasks: 5,
          maxRetries: 2,
          autoReview: true,
          adviseHitl: false,
          projectLabel: 'test-proj',
          verificationCommands: ['bun test'],
          availableRoles: new Set(PRESET_ROLES.standard),
          buildPrompt: (p) => `${p.role}:${p.taskRelativePath}:${p.step.kind}`,
          executePlan: async () => 0,
        }),
      );

      assert.equal(queueOut.result.stoppedOnError, true);
      assert.equal(process.exitCode, 1);
      assert.equal(queueOut.stderr.includes('permissions.allow'), true);
      assert.equal(queueOut.stderr.includes('--tool codex'), true);
      assert.equal(queueOut.stdout.includes('Hint:'), true);
      assert.equal(queueOut.stdout.includes('permissions.allow'), true);
    });
  });
});
