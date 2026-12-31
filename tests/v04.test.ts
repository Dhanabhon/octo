import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { promisify } from 'node:util';
import { runDoctorCommand } from '../src/commands/doctor.ts';
import { runInitCommand } from '../src/commands/init.ts';
import { runSpawnCommand } from '../src/commands/spawn.ts';
import { resolvePackageUpdatePlan } from '../src/commands/update.ts';
import { loadConfig } from '../src/core/config.ts';
import { discoverCustomRoles, resolveTemplatesDir } from '../src/core/scaffold.ts';

const execFileAsync = promisify(execFile);

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'octo-v04-test-'));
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

describe('v0.4 custom/team template and role overrides', () => {
  it('resolves template override directory in flag > env > user-default > none order', async () => {
    await withTempDir(async (root) => {
      const flagDir = path.join(root, 'flag-tpl');
      const envDir = path.join(root, 'env-tpl');
      const xdgHome = path.join(root, 'xdg');
      const xdgDir = path.join(xdgHome, 'octo', 'templates');
      const fakeHome = path.join(root, 'home');
      const homeDefaultDir = path.join(fakeHome, '.config', 'octo', 'templates');

      await mkdir(flagDir, { recursive: true });
      await mkdir(envDir, { recursive: true });
      await mkdir(xdgDir, { recursive: true });
      await mkdir(homeDefaultDir, { recursive: true });

      const fromFlag = await resolveTemplatesDir({
        explicitDir: flagDir,
        env: { OCTO_TEMPLATES_DIR: envDir, XDG_CONFIG_HOME: xdgHome },
        homeDir: fakeHome,
        cwd: root,
      });
      assert.deepEqual(fromFlag, { dir: flagDir, source: 'flag' });

      const fromEnv = await resolveTemplatesDir({
        env: { OCTO_TEMPLATES_DIR: envDir, XDG_CONFIG_HOME: xdgHome },
        homeDir: fakeHome,
        cwd: root,
      });
      assert.deepEqual(fromEnv, { dir: envDir, source: 'env' });

      const fromXdg = await resolveTemplatesDir({
        env: { XDG_CONFIG_HOME: xdgHome },
        homeDir: fakeHome,
        cwd: root,
      });
      assert.deepEqual(fromXdg, { dir: xdgDir, source: 'user-default' });

      const fromHome = await resolveTemplatesDir({
        env: {},
        homeDir: fakeHome,
        cwd: root,
      });
      assert.deepEqual(fromHome, { dir: homeDefaultDir, source: 'user-default' });

      const none = await resolveTemplatesDir({
        env: {},
        homeDir: path.join(root, 'empty-home'),
        cwd: root,
      });
      assert.deepEqual(none, { dir: null, source: 'none' });

      await assert.rejects(() =>
        resolveTemplatesDir({
          explicitDir: path.join(root, 'does-not-exist'),
          env: {},
          homeDir: fakeHome,
          cwd: root,
        }),
      );
      await assert.rejects(() =>
        resolveTemplatesDir({
          env: { OCTO_TEMPLATES_DIR: path.join(root, 'env-missing') },
          homeDir: fakeHome,
          cwd: root,
        }),
      );
    });
  });

  it('overrides built-in templates, adds custom team roles, upgrades cleanly, and passes doctor', async () => {
    await withTempDir(async (root) => {
      const templatesDir = path.join(root, 'team-templates');
      const projectDir = path.join(root, 'project');
      const fakeHome = path.join(root, 'home');
      await mkdir(path.join(templatesDir, 'roles'), { recursive: true });
      await mkdir(path.join(templatesDir, 'contracts'), { recursive: true });
      await mkdir(projectDir, { recursive: true });
      await mkdir(fakeHome, { recursive: true });

      // Override active built-in coder role and task template
      await writeFile(
        path.join(templatesDir, 'roles', 'coder.md'),
        '# Role: Team Coder\n\nFollow internal service conventions v1.\n',
        'utf8',
      );
      await writeFile(
        path.join(templatesDir, 'contracts', 'task-template.md'),
        '---\nid: TASK-XXX\n---\n\n## Team Task Checklist\n',
        'utf8',
      );
      // Override inactive built-in role (devops is NOT in solo preset)
      await writeFile(
        path.join(templatesDir, 'roles', 'devops.md'),
        '# Role: Team DevOps\n',
        'utf8',
      );
      // Add a custom team role
      await writeFile(
        path.join(templatesDir, 'roles', 'data-engineer.md'),
        '# Role: Data Engineer\n\nOwn ETL pipelines and data quality checks.\n',
        'utf8',
      );

      const customRoles = await discoverCustomRoles(templatesDir);
      assert.deepEqual(customRoles, ['data-engineer']);

      // 1. Missing --templates fails cleanly
      const missingOut = await captureConsole(() =>
        runInitCommand({
          cwd: projectDir,
          preset: 'solo',
          templates: path.join(root, 'missing-dir'),
          env: {},
          homeDir: fakeHome,
          yes: true,
        }),
      );
      assert.equal(process.exitCode, 1);
      assert.equal(missingOut.stderr.includes('not found'), true);
      process.exitCode = 0;

      // 2. Init with --templates overrides active templates and registers custom role
      const initOut = await captureConsole(() =>
        runInitCommand({
          cwd: projectDir,
          preset: 'solo',
          templates: templatesDir,
          env: {},
          homeDir: fakeHome,
          yes: true,
        }),
      );
      assert.equal(initOut.stdout.includes('2 override(s), 1 custom role(s)'), false);
      assert.equal(initOut.stdout.includes('3 override(s), 1 custom role(s)'), true);

      const coderContent = await readFile(
        path.join(projectDir, '.ai', 'roles', 'coder.md'),
        'utf8',
      );
      assert.equal(coderContent.includes('Follow internal service conventions v1.'), true);

      const taskTemplate = await readFile(
        path.join(projectDir, '.ai', 'contracts', 'task-template.md'),
        'utf8',
      );
      assert.equal(taskTemplate.includes('## Team Task Checklist'), true);

      // Inactive built-in devops override must NOT leak into solo preset
      assert.equal(await exists(path.join(projectDir, '.ai', 'roles', 'devops.md')), false);

      // Custom role is created, added to config.yaml, and listed in AGENTS.md
      assert.equal(
        await exists(path.join(projectDir, '.ai', 'roles', 'data-engineer.md')),
        true,
      );
      const cfg = await loadConfig(projectDir);
      assert.ok(cfg);
      assert.equal(cfg.roles.includes('data-engineer'), true);
      assert.equal(cfg.roles.includes('devops'), false);

      const agents = await readFile(path.join(projectDir, 'AGENTS.md'), 'utf8');
      assert.equal(agents.includes('data-engineer'), true);

      // 3. `octo spawn data-engineer --raw` and `octo doctor` both succeed
      const spawnOut = await captureConsole(() =>
        runSpawnCommand('data-engineer', { cwd: projectDir, raw: true }),
      );
      assert.equal(spawnOut.stdout.includes('.ai/roles/data-engineer.md'), true);

      const doctorOut = await captureConsole(() =>
        runDoctorCommand({ cwd: projectDir, json: true }),
      );
      const report = JSON.parse(doctorOut.stdout) as {
        ok: boolean;
        errors: unknown[];
        warnings: unknown[];
      };
      assert.equal(report.ok, true);
      assert.equal(report.errors.length, 0);
      assert.equal(report.warnings.length, 0);

      // 4. --upgrade refreshes updated team template while preserving core.md
      const customCore = '# Custom Core\n- Preserve this line.\n';
      await writeFile(path.join(projectDir, '.ai', 'memory', 'core.md'), customCore, 'utf8');
      await writeFile(
        path.join(templatesDir, 'roles', 'coder.md'),
        '# Role: Team Coder\n\nFollow internal service conventions v2.\n',
        'utf8',
      );
      await captureConsole(() =>
        runInitCommand({
          cwd: projectDir,
          upgrade: true,
          templates: templatesDir,
          env: {},
          homeDir: fakeHome,
          yes: true,
        }),
      );
      const upgradedCoder = await readFile(
        path.join(projectDir, '.ai', 'roles', 'coder.md'),
        'utf8',
      );
      assert.equal(upgradedCoder.includes('v2'), true);
      const preservedCore = await readFile(
        path.join(projectDir, '.ai', 'memory', 'core.md'),
        'utf8',
      );
      assert.equal(preservedCore, customCore);
    });
  });

  it('runs portable bin/octo.mjs entrypoint directly on Node.js and exposes octo + octo-ai bins', async () => {
    const pkgRaw = await readFile(path.resolve(process.cwd(), 'package.json'), 'utf8');
    const pkg = JSON.parse(pkgRaw) as {
      name: string;
      bin: Record<string, string>;
    };
    assert.equal(pkg.name, 'octo-ai');
    assert.equal(pkg.bin.octo, './bin/octo.mjs');
    assert.equal(pkg.bin['octo-ai'], './bin/octo.mjs');

    const binPath = path.resolve(process.cwd(), 'bin', 'octo.mjs');
    const { stdout } = await execFileAsync(process.execPath, [
      binPath,
      'version',
      '--no-check',
      '--json',
    ]);
    const parsed = JSON.parse(stdout) as { version: string };
    assert.equal(parsed.version, '0.4.2');
  });

  it('selects the right npm or bun update command for package installs', () => {
    const npmPlan = resolvePackageUpdatePlan({
      packageRoot: '/usr/local/lib/node_modules/octo-ai',
      ref: 'main',
      shortCommit: 'abcdef123456',
      hasNpm: true,
      hasBun: true,
    });
    assert.deepEqual(npmPlan, {
      command: 'npm',
      args: ['install', '-g', 'octo-ai@latest'],
      display: 'npm install -g octo-ai@latest',
    });

    const bunGlobalNpmPlan = resolvePackageUpdatePlan({
      packageRoot: '/Users/dev/.bun/install/global/node_modules/octo-ai',
      ref: 'main',
      shortCommit: 'abcdef123456',
      hasNpm: true,
      hasBun: true,
    });
    assert.deepEqual(bunGlobalNpmPlan, {
      command: 'bun',
      args: ['add', '-g', 'octo-ai@latest'],
      display: 'bun add -g octo-ai@latest',
    });

    const refPlan = resolvePackageUpdatePlan({
      packageRoot: '/usr/local/lib/node_modules/octo-ai',
      ref: 'v0.4.2',
      shortCommit: 'abcdef123456',
      hasNpm: true,
      hasBun: false,
    });
    assert.deepEqual(refPlan, {
      command: 'npm',
      args: ['install', '-g', 'github:Dhanabhon/octo#abcdef123456'],
      display: 'npm install -g "github:Dhanabhon/octo#abcdef123456"',
    });

    const nonePlan = resolvePackageUpdatePlan({
      packageRoot: '/usr/local/lib/node_modules/octo-ai',
      ref: 'main',
      shortCommit: 'abcdef123456',
      hasNpm: false,
      hasBun: false,
    });
    assert.equal(nonePlan, null);
  });
});
