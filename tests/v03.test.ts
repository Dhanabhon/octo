import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  detectDependencyCycles,
  parseGitWorktreePorcelain,
  runDoctorCommand,
} from '../src/commands/doctor.ts';
import { runInitCommand } from '../src/commands/init.ts';
import { runNewCommand } from '../src/commands/new.ts';
import { runStatusCommand } from '../src/commands/status.ts';
import { execCapture } from '../src/core/version.ts';

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'octo-v03-test-'));
  try {
    await fn(dir);
  } finally {
    process.exitCode = 0;
    await rm(dir, { recursive: true, force: true });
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

describe('commands/new & dependency-aware status', () => {
  it('generates sequential TASK, ISSUE, and ADR contracts and formats ready/waiting/compact status', async () => {
    await withTempDir(async (dir) => {
      await captureConsole(() =>
        runInitCommand({ cwd: dir, preset: 'standard', yes: true }),
      );

      const t1 = await captureConsole(() =>
        runNewCommand('task', 'Build parser', {
          cwd: dir,
          owner: 'coder',
          priority: 'high',
        }),
      );
      assert.equal(t1.result?.id, 'TASK-001');

      const t2 = await captureConsole(() =>
        runNewCommand('task', 'Build UI', {
          cwd: dir,
          owner: 'ux-ui',
          dependsOn: '1',
        }),
      );
      assert.equal(t2.result?.id, 'TASK-002');
      assert.equal(t2.result?.content.includes('depends_on: [TASK-001]'), true);

      const issue1 = await captureConsole(() =>
        runNewCommand('issue', 'Handle empty PDF', {
          cwd: dir,
          severity: 'high',
        }),
      );
      assert.equal(issue1.result?.id, 'ISSUE-001');

      const adr1 = await captureConsole(() =>
        runNewCommand('adr', 'Keep storage in plain Markdown', { cwd: dir }),
      );
      assert.equal(adr1.result?.id, 'ADR-001');

      // Add 6 done tasks + 1 hitl task to test collapsing & --hitl / --json
      for (let i = 3; i <= 8; i += 1) {
        const id = `TASK-00${i}`;
        await writeFile(
          path.join(dir, '.ai', 'handoff', `${id}.md`),
          `---\nid: ${id}\ntitle: Done ${i}\nowner: coder\nstatus: done\npriority: low\ndepends_on: []\n---\n`,
          'utf8',
        );
      }
      await writeFile(
        path.join(dir, '.ai', 'handoff', 'TASK-009.md'),
        '---\nid: TASK-009\ntitle: Approve schema\nowner: coder\nstatus: hitl_required\npriority: critical\ndepends_on: []\n---\n',
        'utf8',
      );

      const statusDefault = await captureConsole(() => runStatusCommand({ cwd: dir }));
      assert.equal(statusDefault.stdout.includes('todo: 2 (1 ready, 1 waiting)'), true);
      assert.equal(statusDefault.stdout.includes('[TASK-001] Build parser'), true);
      assert.equal(statusDefault.stdout.includes('[ready]'), true);
      assert.equal(statusDefault.stdout.includes('[waiting on TASK-001 (todo)]'), true);
      assert.equal(statusDefault.stdout.includes('showing latest 5, 1 earlier hidden'), true);

      const statusAll = await captureConsole(() =>
        runStatusCommand({ cwd: dir, all: true }),
      );
      assert.equal(statusAll.stdout.includes('[TASK-003]'), true);

      const statusHitl = await captureConsole(() =>
        runStatusCommand({ cwd: dir, hitl: true }),
      );
      assert.equal(statusHitl.stdout.includes('TASK-009'), true);
      assert.equal(statusHitl.stdout.includes('TASK-001'), false);

      const statusJson = await captureConsole(() =>
        runStatusCommand({ cwd: dir, json: true }),
      );
      const parsed = JSON.parse(statusJson.stdout) as {
        counts: { todoReady: number; todoWaiting: number; done: number };
      };
      assert.equal(parsed.counts.todoReady, 1);
      assert.equal(parsed.counts.todoWaiting, 1);
      assert.equal(parsed.counts.done, 6);
    });
  });
});

describe('commands/doctor workspace, DAG, and Git branch/worktree checks', () => {
  it('detects dependency cycles, broken references, missing role files, and merged Git branches/worktrees', async () => {
    assert.equal(
      parseGitWorktreePorcelain(
        'worktree /repo\nbranch refs/heads/main\n\nworktree /repo-wt\nbranch refs/heads/feat/ui\nprunable gitdir file points to non-existent location\n',
      ).length,
      2,
    );

    await withTempDir(async (dir) => {
      await captureConsole(() =>
        runInitCommand({ cwd: dir, preset: 'standard', yes: true }),
      );

      // Healthy workspace passes with 0 errors and 0 warnings
      const healthy = await captureConsole(() => runDoctorCommand({ cwd: dir }));
      assert.equal(healthy.result.ok, true);
      assert.equal(healthy.result.errors.length, 0);
      assert.equal(healthy.result.warnings.length, 0);

      // Introduce cycle (TASK-001 <-> TASK-002), broken dependency (TASK-999), and missing role file
      await writeFile(
        path.join(dir, '.ai', 'handoff', 'TASK-001.md'),
        '---\nid: TASK-001\ntitle: A\nowner: coder\nstatus: todo\ndepends_on: [TASK-002]\n---\n',
        'utf8',
      );
      await writeFile(
        path.join(dir, '.ai', 'handoff', 'TASK-002.md'),
        '---\nid: TASK-002\ntitle: B\nowner: coder\nstatus: todo\ndepends_on: [TASK-001, TASK-999]\n---\n',
        'utf8',
      );
      await unlink(path.join(dir, '.ai', 'roles', 'advisor.md'));

      const broken = await captureConsole(() =>
        runDoctorCommand({ cwd: dir, json: true }),
      );
      assert.equal(broken.result.ok, false);
      const errorCodes = broken.result.errors.map((e) => e.code);
      assert.equal(errorCodes.includes('tasks/dependency-cycle'), true);
      assert.equal(errorCodes.includes('tasks/broken-depends-on'), true);
      assert.equal(errorCodes.includes('roles/missing-file'), true);

      // Restore healthy files and verify Git merged-branch & merged-worktree warnings
      await rm(path.join(dir, '.ai', 'handoff', 'TASK-001.md'));
      await rm(path.join(dir, '.ai', 'handoff', 'TASK-002.md'));
      await captureConsole(() =>
        runInitCommand({ cwd: dir, upgrade: true, yes: true }),
      );

      await execCapture('git', ['init', '-b', 'main'], { cwd: dir });
      await execCapture('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
      await execCapture('git', ['config', 'user.name', 'Octo Test'], { cwd: dir });
      await execCapture('git', ['add', '-A'], { cwd: dir });
      await execCapture('git', ['commit', '-m', 'chore: init'], { cwd: dir });

      // Create an already-merged branch AND a merged linked worktree
      await execCapture('git', ['branch', 'feat/already-merged'], { cwd: dir });
      const wtDir = await mkdtemp(path.join(os.tmpdir(), 'octo-wt-test-'));
      await rm(wtDir, { recursive: true, force: true });
      try {
        await execCapture(
          'git',
          ['worktree', 'add', '-b', 'feat/wt-merged', wtDir, 'main'],
          { cwd: dir },
        );

        const gitReport = await captureConsole(() => runDoctorCommand({ cwd: dir }));
        const warnCodes = gitReport.result.warnings.map((w) => w.code);
        assert.equal(warnCodes.includes('git/merged-branches'), true);
        assert.equal(warnCodes.includes('git/merged-worktree'), true);
      } finally {
        await execCapture('git', ['worktree', 'remove', '--force', wtDir], { cwd: dir });
        await rm(wtDir, { recursive: true, force: true });
      }
    });

    assert.equal(
      detectDependencyCycles([
        {
          id: 'TASK-001',
          title: 'A',
          owner: 'coder',
          created_by: 'human',
          status: 'todo',
          priority: 'medium',
          depends_on: ['TASK-002'],
          updated_at: '',
          fileName: 'TASK-001.md',
          relativePath: '.ai/handoff/TASK-001.md',
        },
        {
          id: 'TASK-002',
          title: 'B',
          owner: 'coder',
          created_by: 'human',
          status: 'todo',
          priority: 'medium',
          depends_on: ['TASK-001'],
          updated_at: '',
          fileName: 'TASK-002.md',
          relativePath: '.ai/handoff/TASK-002.md',
        },
      ]).length,
      1,
    );
  });

  it('includes post-merge branch/worktree cleanup rules in scaffolded AGENTS.md and coder role', async () => {
    await withTempDir(async (dir) => {
      await captureConsole(() =>
        runInitCommand({ cwd: dir, preset: 'solo', yes: true }),
      );
      const agentsRaw = await readFile(path.join(dir, 'AGENTS.md'), 'utf8');
      const coderRaw = await readFile(path.join(dir, '.ai', 'roles', 'coder.md'), 'utf8');
      assert.equal(agentsRaw.includes('git branch -d'), true);
      assert.equal(coderRaw.includes('git worktree remove'), true);
    });
  });
});
