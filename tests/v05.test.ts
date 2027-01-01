import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { runDoctorCommand } from '../src/commands/doctor.ts';
import { runInitCommand } from '../src/commands/init.ts';
import { loadConfig, PRESET_ROLES } from '../src/core/config.ts';
import { recommendPreset } from '../src/core/detect.ts';

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'octo-v05-test-'));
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

describe('v0.5 adaptive presets (--preset auto)', () => {
  it('recommends standard for empty repos, solo for compact code, standard for DB/medium apps, and full for monorepo+infra', async () => {
    await withTempDir(async (root) => {
      // 1. Empty repo -> standard (safe balanced default)
      const emptyDir = path.join(root, 'empty');
      await mkdir(emptyDir, { recursive: true });
      const emptyRec = await recommendPreset(emptyDir);
      assert.equal(emptyRec.preset, 'standard');
      assert.equal(emptyRec.isEmptyRepo, true);
      assert.equal(emptyRec.sourceFileCount, 0);

      // 2. Compact codebase -> solo
      const soloDir = path.join(root, 'compact');
      await mkdir(path.join(soloDir, 'src'), { recursive: true });
      for (const name of ['index.ts', 'util.ts', 'cli.ts']) {
        await writeFile(path.join(soloDir, 'src', name), 'export const x = 1;\n', 'utf8');
      }
      const soloRec = await recommendPreset(soloDir);
      assert.equal(soloRec.preset, 'solo');
      assert.equal(soloRec.isEmptyRepo, false);
      assert.equal(soloRec.sourceFileCount, 3);

      // 3. DB/medium app -> standard
      const stdDir = path.join(root, 'medium');
      await mkdir(path.join(stdDir, 'prisma'), { recursive: true });
      await mkdir(path.join(stdDir, 'src'), { recursive: true });
      await writeFile(path.join(stdDir, 'prisma', 'schema.prisma'), '// schema\n', 'utf8');
      for (let i = 0; i < 18; i += 1) {
        await writeFile(path.join(stdDir, 'src', `mod-${i}.ts`), 'export {};\n', 'utf8');
      }
      const stdRec = await recommendPreset(stdDir);
      assert.equal(stdRec.preset, 'standard');
      assert.equal(stdRec.reasons.some((r) => r.includes('prisma')), true);

      // 4. Monorepo + infra -> full
      const fullDir = path.join(root, 'monorepo');
      await mkdir(path.join(fullDir, 'apps', 'web'), { recursive: true });
      await mkdir(path.join(fullDir, 'packages', 'core'), { recursive: true });
      await writeFile(path.join(fullDir, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n', 'utf8');
      await writeFile(path.join(fullDir, 'Dockerfile'), 'FROM node:22\n', 'utf8');
      await writeFile(path.join(fullDir, 'apps', 'web', 'index.ts'), 'export {};\n', 'utf8');
      await writeFile(path.join(fullDir, 'packages', 'core', 'index.ts'), 'export {};\n', 'utf8');
      const fullRec = await recommendPreset(fullDir);
      assert.equal(fullRec.preset, 'full');
      assert.equal(fullRec.reasons.some((r) => r.includes('monorepo')), true);
      assert.equal(fullRec.reasons.some((r) => r.includes('Dockerfile')), true);
    });
  });

  it('resolves --preset auto to a concrete preset in .ai/config.yaml and prints reasons', async () => {
    await withTempDir(async (dir) => {
      await mkdir(path.join(dir, 'src'), { recursive: true });
      await writeFile(path.join(dir, 'src', 'index.ts'), 'console.log("hi");\n', 'utf8');

      const out = await captureConsole(() =>
        runInitCommand({ cwd: dir, preset: 'auto', yes: true }),
      );
      assert.equal(out.stdout.includes('Auto-preset: solo'), true);

      const cfg = await loadConfig(dir);
      assert.ok(cfg);
      assert.equal(cfg.preset, 'solo');
      assert.deepEqual(cfg.roles, [...PRESET_ROLES.solo]);
    });
  });
});

describe('v0.5 safe preset scaling up and down (--prune-roles)', () => {
  it('validates --prune-roles requires --upgrade and rejects --force', async () => {
    await withTempDir(async (dir) => {
      const noUpgrade = await captureConsole(() =>
        runInitCommand({ cwd: dir, preset: 'solo', pruneRoles: true, yes: true }),
      );
      assert.equal(process.exitCode, 1);
      assert.equal(noUpgrade.stderr.includes('--prune-roles requires --upgrade'), true);
      process.exitCode = 0;

      const withForce = await captureConsole(() =>
        runInitCommand({
          cwd: dir,
          preset: 'solo',
          upgrade: true,
          pruneRoles: true,
          force: true,
          yes: true,
        }),
      );
      assert.equal(process.exitCode, 1);
      assert.equal(withForce.stderr.includes('--force cannot be combined'), true);
    });
  });

  it('scales solo -> full and safely downgrades full -> solo with active owner guard and custom role preservation', async () => {
    await withTempDir(async (root) => {
      const dir = path.join(root, 'project');
      const tplDir = path.join(root, 'team-tpl');
      const fakeHome = path.join(root, 'home');
      await mkdir(dir, { recursive: true });
      await mkdir(path.join(tplDir, 'roles'), { recursive: true });
      await mkdir(fakeHome, { recursive: true });
      await writeFile(
        path.join(tplDir, 'roles', 'data-engineer.md'),
        '# Role: Data Engineer\n\nManage pipelines.\n',
        'utf8',
      );

      // Start as solo, then scale UP to full + custom team role
      await captureConsole(() =>
        runInitCommand({ cwd: dir, preset: 'solo', env: {}, homeDir: fakeHome, yes: true }),
      );
      await captureConsole(() =>
        runInitCommand({
          cwd: dir,
          preset: 'full',
          upgrade: true,
          merge: true,
          templates: tplDir,
          env: {},
          homeDir: fakeHome,
          yes: true,
        }),
      );
      const fullCfg = await loadConfig(dir);
      assert.ok(fullCfg);
      assert.equal(fullCfg.preset, 'full');
      assert.equal(fullCfg.roles.length, 10); // 9 built-in + data-engineer

      const customCore = '# Core Memory\n- Keep me intact.\n';
      await writeFile(path.join(dir, '.ai', 'memory', 'core.md'), customCore, 'utf8');

      // 1. Downgrade WITHOUT --prune-roles keeps all 9 built-in roles and prints a tip
      const keepOut = await captureConsole(() =>
        runInitCommand({
          cwd: dir,
          preset: 'solo',
          upgrade: true,
          env: {},
          homeDir: fakeHome,
          yes: true,
        }),
      );
      assert.equal(keepOut.stdout.includes('--prune-roles'), true);
      assert.equal(await exists(path.join(dir, '.ai', 'roles', 'devops.md')), true);

      // 2. Add active task and open issue owned by devops -> --prune-roles MUST block
      await writeFile(
        path.join(dir, '.ai', 'handoff', 'TASK-001.md'),
        '---\nid: TASK-001\ntitle: Setup deploy\nowner: devops\nstatus: todo\npriority: high\ndepends_on: []\n---\n',
        'utf8',
      );
      await writeFile(
        path.join(dir, '.ai', 'issues', 'ISSUE-001.md'),
        '---\nid: ISSUE-001\ntitle: CI flake\nowner: devops\nstatus: open\nseverity: medium\npriority: medium\n---\n',
        'utf8',
      );
      const blockedOut = await captureConsole(() =>
        runInitCommand({
          cwd: dir,
          preset: 'solo',
          upgrade: true,
          pruneRoles: true,
          env: {},
          homeDir: fakeHome,
          yes: true,
        }),
      );
      assert.equal(process.exitCode, 1);
      assert.equal(blockedOut.stderr.includes('TASK-001'), true);
      assert.equal(blockedOut.stderr.includes('ISSUE-001'), true);
      assert.equal(await exists(path.join(dir, '.ai', 'roles', 'devops.md')), true);
      process.exitCode = 0;

      // 3. Complete task and close issue -> --dry-run previews pruning without deleting
      await writeFile(
        path.join(dir, '.ai', 'handoff', 'TASK-001.md'),
        '---\nid: TASK-001\ntitle: Setup deploy\nowner: devops\nstatus: done\npriority: high\ndepends_on: []\n---\n',
        'utf8',
      );
      await writeFile(
        path.join(dir, '.ai', 'issues', 'ISSUE-001.md'),
        '---\nid: ISSUE-001\ntitle: CI flake\nowner: devops\nstatus: resolved\nseverity: medium\npriority: medium\n---\n',
        'utf8',
      );
      const dryOut = await captureConsole(() =>
        runInitCommand({
          cwd: dir,
          preset: 'solo',
          upgrade: true,
          pruneRoles: true,
          dryRun: true,
          env: {},
          homeDir: fakeHome,
          yes: true,
        }),
      );
      assert.equal(dryOut.stdout.includes('Would prune roles:'), true);
      assert.equal(dryOut.stdout.includes('.ai/roles/devops.md'), true);
      assert.equal(await exists(path.join(dir, '.ai', 'roles', 'devops.md')), true);

      // 4. Execute prune cleanly: 5 extra built-in roles removed, custom role + core.md preserved, doctor healthy
      const pruneOut = await captureConsole(() =>
        runInitCommand({
          cwd: dir,
          preset: 'solo',
          upgrade: true,
          pruneRoles: true,
          merge: true,
          env: {},
          homeDir: fakeHome,
          yes: true,
        }),
      );
      assert.equal(pruneOut.stdout.includes('Pruned:      5'), true);

      for (const removed of [
        'security-redteam',
        'code-reviewer',
        'advisor',
        'architect',
        'devops',
      ]) {
        assert.equal(
          await exists(path.join(dir, '.ai', 'roles', `${removed}.md`)),
          false,
        );
      }

      assert.equal(await exists(path.join(dir, '.ai', 'roles', 'data-engineer.md')), true);
      assert.equal(
        await readFile(path.join(dir, '.ai', 'memory', 'core.md'), 'utf8'),
        customCore,
      );

      const finalCfg = await loadConfig(dir);
      assert.ok(finalCfg);
      assert.equal(finalCfg.preset, 'solo');
      assert.deepEqual(finalCfg.roles, [...PRESET_ROLES.solo, 'data-engineer']);

      const doctorOut = await captureConsole(() =>
        runDoctorCommand({ cwd: dir, json: true }),
      );
      const report = JSON.parse(doctorOut.stdout) as {
        ok: boolean;
        errors: unknown[];
        warnings: unknown[];
      };
      assert.equal(report.ok, true);
      assert.equal(report.errors.length, 0);
      assert.equal(report.warnings.length, 0);
    });
  });
});
