import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  isValidPreset,
  isValidTool,
  loadConfig,
  PRESET_ROLES,
  saveConfig,
} from '../src/core/config.ts';
import {
  detectVerificationCommands,
  hasOctoGovernanceInAgentsMd,
} from '../src/core/detect.ts';
import {
  findTaskFile,
  isOpenIssue,
  isSafeIdentifier,
  scanHandoffTasks,
  scanIssues,
} from '../src/core/frontmatter.ts';
import {
  buildLaunchPlan,
  checkLaunchRecursion,
  formatLaunchCommand,
  getHeadlessStallHint,
} from '../src/core/launcher.ts';
import {
  countLines,
  estimateTokens,
  getMemoryHealth,
  getNextArchivePath,
} from '../src/core/memory.ts';
import {
  buildAgentsMergeBlock,
  buildTemplateVars,
  mergeMarkerBlock,
} from '../src/core/scaffold.ts';
import { commitsMatch, compareSemver, readGitHeadShortCommit } from '../src/core/version.ts';

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'octo-core-test-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

describe('core/config', () => {
  it('validates presets, tools, and role tier counts', () => {
    assert.equal(isValidPreset('solo'), true);
    assert.equal(isValidPreset('standard'), true);
    assert.equal(isValidPreset('full'), true);
    assert.equal(isValidPreset('enterprise'), false);

    assert.equal(isValidTool('antigravity'), true);
    assert.equal(isValidTool('claude'), true);
    assert.equal(isValidTool('codex'), true);
    assert.equal(isValidTool('vim'), false);

    assert.equal(PRESET_ROLES.solo.length, 4);
    assert.equal(PRESET_ROLES.standard.length, 7);
    assert.equal(PRESET_ROLES.standard.includes('advisor'), true);
    assert.equal(PRESET_ROLES.full.length, 9);
  });

  it('saves and loads .ai/config.yaml cleanly', async () => {
    await withTempDir(async (dir) => {
      assert.equal(await loadConfig(dir), null);

      await saveConfig(
        {
          version: '0.1',
          project_name: 'demo-app',
          preset: 'standard',
          default_tool: 'codex',
          roles: [...PRESET_ROLES.standard],
          memory: { max_lines: 250, max_tokens: 2000 },
          verification: { commands: ['bun run typecheck', 'bun test'] },
        },
        dir,
      );

      const loaded = await loadConfig(dir);
      assert.ok(loaded);
      assert.equal(loaded.project_name, 'demo-app');
      assert.equal(loaded.preset, 'standard');
      assert.equal(loaded.default_tool, 'codex');
      assert.deepEqual(loaded.verification.commands, ['bun run typecheck', 'bun test']);
    });
  });
});

describe('core/frontmatter', () => {
  it('scans tasks and issues, normalizes dates, and blocks path traversal', async () => {
    assert.equal(isSafeIdentifier('TASK-001'), true);
    assert.equal(isSafeIdentifier('../secret'), false);
    assert.equal(isSafeIdentifier('sub/task'), false);

    await withTempDir(async (dir) => {
      await mkdir(path.join(dir, '.ai', 'handoff'), { recursive: true });
      await mkdir(path.join(dir, '.ai', 'issues'), { recursive: true });

      await writeFile(
        path.join(dir, '.ai', 'handoff', 'TASK-001.md'),
        [
          '---',
          'id: TASK-001',
          'title: Setup parser',
          'owner: coder',
          'created_by: orchestrator',
          'status: review',
          'priority: high',
          'depends_on: []',
          'updated_at: 2026-12-27T00:00:00Z',
          '---',
          'Notes',
        ].join('\n'),
        'utf8',
      );

      await writeFile(
        path.join(dir, '.ai', 'issues', 'ISSUE-001.md'),
        [
          '---',
          'id: ISSUE-001',
          'title: Edge crash',
          'owner: coder',
          'created_by: qa-edge-tester',
          'status: open',
          'severity: high',
          'priority: high',
          '---',
          'Details',
        ].join('\n'),
        'utf8',
      );

      const taskScan = await scanHandoffTasks(dir);
      assert.equal(taskScan.warnings.length, 0);
      assert.equal(taskScan.items.length, 1);
      assert.equal(taskScan.items[0]?.status, 'review');

      const found = await findTaskFile('task-001', dir);
      assert.ok(found);
      assert.equal(found.relativePath, '.ai/handoff/TASK-001.md');

      await assert.rejects(() => findTaskFile('../AGENTS.md', dir));

      const issueScan = await scanIssues(dir);
      assert.equal(issueScan.items.length, 1);
      assert.equal(isOpenIssue(issueScan.items[0]!), true);
    });
  });
});

describe('core/memory', () => {
  it('computes line/token thresholds and increments archive filenames', async () => {
    assert.equal(countLines('a\nb\nc\n'), 3);
    assert.equal(estimateTokens('12345678'), 2);

    await withTempDir(async (dir) => {
      const memDir = path.join(dir, '.ai', 'memory', 'archive');
      await mkdir(memDir, { recursive: true });
      await writeFile(
        path.join(dir, '.ai', 'memory', 'active-state.md'),
        'line\n'.repeat(10),
        'utf8',
      );

      const health = await getMemoryHealth(dir, { max_lines: 250, max_tokens: 2000 });
      assert.equal(health.exists, true);
      assert.equal(health.needsCompaction, false);

      assert.equal(await getNextArchivePath(dir), '.ai/memory/archive/milestone-01.md');
      await writeFile(path.join(memDir, 'milestone-01.md'), '# M1', 'utf8');
      assert.equal(await getNextArchivePath(dir), '.ai/memory/archive/milestone-02.md');
    });
  });
});

describe('core/detect & marker merging', () => {
  it('auto-detects nested UI + Rust workspace verification commands', async () => {
    await withTempDir(async (dir) => {
      await writeFile(
        path.join(dir, 'Cargo.toml'),
        '[workspace]\nmembers = ["crates/core", "apps/desktop"]\n',
        'utf8',
      );
      await writeFile(path.join(dir, 'Cargo.lock'), '# lock\n', 'utf8');
      await mkdir(path.join(dir, 'apps', 'desktop', 'ui'), { recursive: true });
      await writeFile(
        path.join(dir, 'apps', 'desktop', 'ui', 'package.json'),
        JSON.stringify({
          name: 'desktop-ui',
          scripts: {
            check: 'svelte-check',
            test: 'node --test',
            build: 'vite build',
          },
        }),
        'utf8',
      );

      const detected = await detectVerificationCommands(dir);
      assert.deepEqual(detected, [
        'npm --prefix apps/desktop/ui run check',
        'npm --prefix apps/desktop/ui test',
        'npm --prefix apps/desktop/ui run build',
        'cargo fmt --all -- --check',
        'cargo test --locked --workspace',
        'cargo clippy --locked --workspace --all-targets -- -D warnings',
      ]);
    });
  });

  it('auto-detects Python and Go verification commands', async () => {
    await withTempDir(async (dir) => {
      await writeFile(
        path.join(dir, 'pyproject.toml'),
        '[tool.ruff]\n[tool.mypy]\n[tool.pytest.ini_options]\n',
        'utf8',
      );
      await writeFile(path.join(dir, 'go.mod'), 'module example.com/app\n', 'utf8');

      const detected = await detectVerificationCommands(dir);
      assert.deepEqual(detected, [
        'ruff check .',
        'mypy .',
        'pytest',
        'go vet ./...',
        'go test ./...',
      ]);
    });
  });

  it('merges and updates OCTO marker blocks idempotently without disturbing other sections', () => {
    const vars = buildTemplateVars({
      projectName: 'demo',
      preset: 'solo',
      verificationCommands: ['bun test'],
    });
    const blockSolo = buildAgentsMergeBlock(vars);

    const existing = [
      '# Project Contributor Rules',
      '',
      '<!-- OTHER_TOOL_START -->',
      'Keep this block intact.',
      '<!-- OTHER_TOOL_END -->',
      '',
    ].join('\n');

    assert.equal(hasOctoGovernanceInAgentsMd(existing), false);

    const firstMerge = mergeMarkerBlock(existing, blockSolo, hasOctoGovernanceInAgentsMd);
    assert.equal(firstMerge.changed, true);
    assert.equal(firstMerge.content.includes('Keep this block intact.'), true);
    assert.equal(hasOctoGovernanceInAgentsMd(firstMerge.content), true);

    // Second merge with identical block is a no-op
    const secondMerge = mergeMarkerBlock(
      firstMerge.content,
      blockSolo,
      hasOctoGovernanceInAgentsMd,
    );
    assert.equal(secondMerge.changed, false);

    // Upgrading preset updates the marker block in-place while preserving any custom Autonomy Matrix rules
    const customizedContent = firstMerge.content.replace(
      'Modifying DB schemas/migrations',
      'Modifying custom encrypted archive format v3',
    );
    const varsFull = buildTemplateVars({
      projectName: 'demo',
      preset: 'full',
      verificationCommands: ['bun test'],
    });
    const thirdMerge = mergeMarkerBlock(
      customizedContent,
      buildAgentsMergeBlock(varsFull),
      hasOctoGovernanceInAgentsMd,
    );
    assert.equal(thirdMerge.changed, true);
    assert.equal(thirdMerge.content.includes('Preset: `full`'), true);
    assert.equal(
      thirdMerge.content.includes('Modifying custom encrypted archive format v3'),
      true,
    );
    assert.equal(thirdMerge.content.includes('Keep this block intact.'), true);
  });
});

describe('core/launcher & core/version', () => {
  it('enforces spawn recursion depth and role guards', () => {
    assert.equal(checkLaunchRecursion({}).allowed, true);
    assert.equal(
      checkLaunchRecursion({ OCTO_SPAWN_DEPTH: '1', OCTO_SPAWN_ROLE: 'orchestrator' }).allowed,
      true,
    );
    assert.equal(
      checkLaunchRecursion({ OCTO_SPAWN_DEPTH: '1', OCTO_SPAWN_ROLE: 'coder' }).allowed,
      false,
    );
    assert.equal(
      checkLaunchRecursion({ OCTO_SPAWN_DEPTH: '2', OCTO_SPAWN_ROLE: 'orchestrator' }).allowed,
      false,
    );

    const plan = buildLaunchPlan({
      tool: 'codex',
      role: 'coder',
      prompt: 'hello',
      cwd: '/tmp/demo',
      model: 'gpt-5',
      env: {},
    });
    assert.equal(plan.command, 'codex');
    assert.equal(plan.env.OCTO_SPAWN_DEPTH, '1');
    assert.equal(plan.env.OCTO_SPAWN_ROLE, 'coder');
    assert.equal(plan.args.includes('--model'), true);
  });

  it('places -p immediately before the prompt for antigravity (agy) with sandboxed auto mode', () => {
    const plan = buildLaunchPlan({
      tool: 'antigravity',
      role: 'coder',
      prompt: 'Run TASK-001',
      cwd: '/tmp/demo',
      env: {},
    });
    assert.equal(plan.command, 'agy');
    assert.deepEqual(plan.args, ['--mode', 'auto', '--sandbox', '-p', 'Run TASK-001']);
    assert.equal(
      formatLaunchCommand(plan),
      'agy --mode auto --sandbox -p <prompt (12 chars)>',
    );

    const planWithModel = buildLaunchPlan({
      tool: 'antigravity',
      role: 'coder',
      prompt: 'Run TASK-001',
      cwd: '/tmp/demo',
      model: 'Gemini Neon (Medium)',
      env: {},
    });
    assert.deepEqual(planWithModel.args, [
      '--mode',
      'auto',
      '--sandbox',
      '--model',
      'Gemini Neon (Medium)',
      '-p',
      'Run TASK-001',
    ]);
    assert.equal(
      formatLaunchCommand(planWithModel),
      'agy --mode auto --sandbox --model "Gemini Neon (Medium)" -p <prompt (12 chars)>',
    );
  });

  it('returns actionable headless stall hints per tool', () => {
    const agyHint = getHeadlessStallHint('antigravity');
    assert.ok(agyHint);
    assert.equal(agyHint.includes('permissions.allow'), true);
    assert.equal(agyHint.includes('--tool codex'), true);

    const claudeHint = getHeadlessStallHint('claude');
    assert.ok(claudeHint);
    assert.equal(claudeHint.includes('acceptEdits'), true);
    assert.equal(claudeHint.includes('.claude/settings.json'), true);

    assert.equal(getHeadlessStallHint('codex'), null);
  });

  it('compares SemVer and short/full commit hashes accurately', () => {
    assert.equal(compareSemver('0.2.1', '0.2.0'), 1);
    assert.equal(compareSemver('0.2.0', '0.2.0'), 0);
    assert.equal(compareSemver('0.1.9', '0.2.0'), -1);

    assert.equal(
      commitsMatch(
        '4d40c29a7680',
        '4d40c29a76803574b780a3b902ff918ae12049ff4768a6d70428665c8c3c0321',
      ),
      true,
    );
    assert.equal(commitsMatch('83e4b4b', '4d40c29a7680'), false);
  });

  it('reads short commit SHAs directly from .git without spawning git', async () => {
    const sha256Hash =
      'A1B2C3D4E5F60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0';
    const branchHash = 'deadbeefcafe1234567890abcdef1234567890ab';
    const packedHash = '0123456789abcdef0123456789abcdef01234567';

    // 1. Detached HEAD (SHA-256)
    await withTempDir(async (dir) => {
      await mkdir(path.join(dir, '.git'), { recursive: true });
      await writeFile(path.join(dir, '.git', 'HEAD'), `${sha256Hash}\n`, 'utf8');
      assert.equal(await readGitHeadShortCommit(dir), 'a1b2c3d4e5f6');
    });

    // 2. Branch ref
    await withTempDir(async (dir) => {
      await mkdir(path.join(dir, '.git', 'refs', 'heads'), { recursive: true });
      await writeFile(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');
      await writeFile(
        path.join(dir, '.git', 'refs', 'heads', 'main'),
        `${branchHash}\n`,
        'utf8',
      );
      assert.equal(await readGitHeadShortCommit(dir), 'deadbeefcafe');
    });

    // 3. Packed ref (skips comments and peeled tag lines)
    await withTempDir(async (dir) => {
      await mkdir(path.join(dir, '.git'), { recursive: true });
      await writeFile(path.join(dir, '.git', 'HEAD'), 'ref: refs/heads/release\n', 'utf8');
      await writeFile(
        path.join(dir, '.git', 'packed-refs'),
        [
          '# pack-refs with: peeled fully-peeled sorted',
          `${branchHash} refs/tags/v0.1.0`,
          `^${sha256Hash}`,
          `${packedHash} refs/heads/release`,
        ].join('\n'),
        'utf8',
      );
      assert.equal(await readGitHeadShortCommit(dir), '0123456789ab');
    });

    // 4. Worktree .git file with commondir
    await withTempDir(async (dir) => {
      const commonDir = path.join(dir, 'repo', '.git');
      const wtGitDir = path.join(commonDir, 'worktrees', 'wt-1');
      const wtRoot = path.join(dir, 'wt-1');
      await mkdir(path.join(commonDir, 'refs', 'heads'), { recursive: true });
      await mkdir(wtGitDir, { recursive: true });
      await mkdir(wtRoot, { recursive: true });

      await writeFile(path.join(wtRoot, '.git'), `gitdir: ${wtGitDir}\n`, 'utf8');
      await writeFile(path.join(wtGitDir, 'commondir'), '../..\n', 'utf8');
      await writeFile(path.join(wtGitDir, 'HEAD'), 'ref: refs/heads/feat\n', 'utf8');
      await writeFile(
        path.join(commonDir, 'refs', 'heads', 'feat'),
        `${branchHash}\n`,
        'utf8',
      );
      assert.equal(await readGitHeadShortCommit(wtRoot), 'deadbeefcafe');
    });
  });
});
