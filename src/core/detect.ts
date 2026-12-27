import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

export interface ProjectDetection {
  isExistingProject: boolean;
  hasExistingOctoConfig: boolean;
  detectedVerifyCommands: string[];
}

const IGNORED_TOP_LEVEL_ENTRIES = new Set([
  '.git',
  '.gitignore',
  '.gitattributes',
  '.DS_Store',
  '.ai',
  '.archify',
  'node_modules',
]);

const DEFAULT_NPM_TEST_PLACEHOLDER = 'echo "error: no test specified" && exit 1';

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function readTextIfExists(targetPath: string): Promise<string | null> {
  try {
    return await readFile(targetPath, 'utf8');
  } catch {
    return null;
  }
}

type JsRunner = 'bun' | 'pnpm' | 'yarn' | 'npm';

async function detectJsRunner(dir: string, rootRunner?: JsRunner): Promise<JsRunner> {
  if (
    (await pathExists(path.join(dir, 'bun.lock'))) ||
    (await pathExists(path.join(dir, 'bun.lockb')))
  ) {
    return 'bun';
  }
  if (await pathExists(path.join(dir, 'pnpm-lock.yaml'))) {
    return 'pnpm';
  }
  if (await pathExists(path.join(dir, 'yarn.lock'))) {
    return 'yarn';
  }
  if (await pathExists(path.join(dir, 'package-lock.json'))) {
    return 'npm';
  }
  return rootRunner ?? 'npm';
}

function formatJsScriptCommand(
  runner: JsRunner,
  relDir: string,
  scriptName: string,
): string {
  const isRoot = relDir === '' || relDir === '.';

  if (runner === 'bun') {
    if (isRoot) {
      return scriptName === 'test' ? 'bun test' : `bun run ${scriptName}`;
    }
    return `bun --cwd ${relDir} run ${scriptName}`;
  }

  if (runner === 'pnpm') {
    if (isRoot) {
      return scriptName === 'test' ? 'pnpm test' : `pnpm run ${scriptName}`;
    }
    return `pnpm --dir ${relDir} run ${scriptName}`;
  }

  if (runner === 'yarn') {
    if (isRoot) {
      return `yarn ${scriptName}`;
    }
    return `yarn --cwd ${relDir} ${scriptName}`;
  }

  // npm
  if (isRoot) {
    return scriptName === 'test' ? 'npm test' : `npm run ${scriptName}`;
  }
  return scriptName === 'test'
    ? `npm --prefix ${relDir} test`
    : `npm --prefix ${relDir} run ${scriptName}`;
}

interface PackageJsonScripts {
  relDir: string;
  runner: JsRunner;
  scripts: Record<string, string>;
}

async function readPackageScripts(
  cwd: string,
  relDir: string,
  rootRunner: JsRunner,
): Promise<PackageJsonScripts | null> {
  const dirPath = relDir.length > 0 ? path.join(cwd, relDir) : cwd;
  const raw = await readTextIfExists(path.join(dirPath, 'package.json'));
  if (!raw) {
    return null;
  }

  try {
    const parsed = JSON.parse(raw) as { scripts?: unknown };
    if (!parsed.scripts || typeof parsed.scripts !== 'object') {
      return null;
    }
    const scripts: Record<string, string> = {};
    for (const [key, val] of Object.entries(parsed.scripts as Record<string, unknown>)) {
      if (typeof val === 'string' && val.trim().length > 0) {
        scripts[key] = val.trim();
      }
    }
    const runner = await detectJsRunner(dirPath, rootRunner);
    return {
      relDir: relDir.split(path.sep).join('/'),
      runner,
      scripts,
    };
  } catch {
    return null;
  }
}

async function findNestedAppPackageDirs(cwd: string): Promise<string[]> {
  const candidates: string[] = [];

  for (const direct of ['ui', 'frontend', 'web', 'client']) {
    if (await pathExists(path.join(cwd, direct, 'package.json'))) {
      candidates.push(direct);
    }
  }

  for (const container of ['apps', 'packages']) {
    const containerPath = path.join(cwd, container);
    let entries;
    try {
      entries = await readdir(containerPath, { withFileTypes: true });
    } catch {
      continue;
    }

    const sortedDirs = entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));

    for (const child of sortedDirs) {
      const childRel = path.posix.join(container, child);
      if (await pathExists(path.join(cwd, container, child, 'package.json'))) {
        candidates.push(childRel);
      }
      const nestedUiRel = path.posix.join(container, child, 'ui');
      if (await pathExists(path.join(cwd, container, child, 'ui', 'package.json'))) {
        candidates.push(nestedUiRel);
      }
    }
  }

  return candidates;
}

function collectPackageVerifyCommands(
  pkg: PackageJsonScripts,
  includeBuild: boolean,
): string[] {
  const commands: string[] = [];
  const { scripts, runner, relDir } = pkg;

  if (scripts.typecheck) {
    commands.push(formatJsScriptCommand(runner, relDir, 'typecheck'));
  } else if (scripts.check) {
    commands.push(formatJsScriptCommand(runner, relDir, 'check'));
  }

  if (scripts.lint) {
    commands.push(formatJsScriptCommand(runner, relDir, 'lint'));
  }

  if (
    scripts.test &&
    scripts.test.toLowerCase() !== DEFAULT_NPM_TEST_PLACEHOLDER
  ) {
    // Note: if runner is bun and root package.json has a custom "test" script, `bun test`
    // invokes Bun's test runner; use `bun run test` if the script isn't `bun test`.
    if (runner === 'bun' && relDir === '' && !scripts.test.startsWith('bun test')) {
      commands.push('bun run test');
    } else {
      commands.push(formatJsScriptCommand(runner, relDir, 'test'));
    }
  }

  if ((includeBuild || commands.length === 0) && scripts.build) {
    commands.push(formatJsScriptCommand(runner, relDir, 'build'));
  }

  return commands;
}

export async function detectVerificationCommands(cwd: string): Promise<string[]> {
  const commands: string[] = [];
  const cargoRaw = await readTextIfExists(path.join(cwd, 'Cargo.toml'));
  const hasCargo = cargoRaw !== null;
  const hasCargoLock = hasCargo && (await pathExists(path.join(cwd, 'Cargo.lock')));
  const isCargoWorkspace = Boolean(cargoRaw && /^\s*\[workspace\]/m.test(cargoRaw));

  const rootRunner = await detectJsRunner(cwd);
  const rootPkg = await readPackageScripts(cwd, '', rootRunner);
  if (rootPkg) {
    commands.push(...collectPackageVerifyCommands(rootPkg, false));
  }

  const nestedDirs = await findNestedAppPackageDirs(cwd);
  for (const relDir of nestedDirs) {
    const nestedPkg = await readPackageScripts(cwd, relDir, rootRunner);
    if (nestedPkg) {
      // When paired with a Rust/Tauri workspace, UI builds are typically required before cargo check/test.
      const includeBuild = hasCargo && relDir.endsWith('/ui');
      commands.push(...collectPackageVerifyCommands(nestedPkg, includeBuild));
    }
  }

  if (hasCargo) {
    const lockedFlag = hasCargoLock ? ' --locked' : '';
    const workspaceFlag = isCargoWorkspace ? ' --workspace' : '';
    const fmtAllFlag = isCargoWorkspace ? ' --all' : '';

    commands.push(`cargo fmt${fmtAllFlag} -- --check`);
    commands.push(`cargo test${lockedFlag}${workspaceFlag}`);
    commands.push(
      `cargo clippy${lockedFlag}${workspaceFlag} --all-targets -- -D warnings`,
    );
  }

  const pyprojectRaw = await readTextIfExists(path.join(cwd, 'pyproject.toml'));
  if (pyprojectRaw !== null) {
    if (/\bruff\b/i.test(pyprojectRaw)) {
      commands.push('ruff check .');
    }
    if (/\bmypy\b/i.test(pyprojectRaw)) {
      commands.push('mypy .');
    }
    if (
      /\bpytest\b/i.test(pyprojectRaw) ||
      (await pathExists(path.join(cwd, 'tests')))
    ) {
      commands.push('pytest');
    }
  }

  if (await pathExists(path.join(cwd, 'go.mod'))) {
    commands.push('go vet ./...');
    commands.push('go test ./...');
  }

  // Deduplicate while preserving order
  return [...new Set(commands)];
}

export async function detectProjectEnvironment(cwd: string): Promise<ProjectDetection> {
  const hasExistingOctoConfig = await pathExists(path.join(cwd, '.ai', 'config.yaml'));

  let isExistingProject = false;
  try {
    const entries = await readdir(cwd);
    isExistingProject = entries.some((name) => !IGNORED_TOP_LEVEL_ENTRIES.has(name));
  } catch {
    isExistingProject = false;
  }

  const detectedVerifyCommands = await detectVerificationCommands(cwd);

  return {
    isExistingProject,
    hasExistingOctoConfig,
    detectedVerifyCommands,
  };
}

export function hasOctoGovernanceInAgentsMd(content: string): boolean {
  if (content.includes('<!-- OCTO_START -->')) {
    return true;
  }
  const hasAiDirRef = /\.ai\/(memory|handoff|config\.yaml|roles)/i.test(content);
  const hasAutonomyMatrix = /autonomy\s+matrix/i.test(content);
  return hasAiDirRef && hasAutonomyMatrix;
}

export const EXISTING_PROJECT_BOOTSTRAP_PROMPT =
  'Inspect the existing codebase (README, package/manifest files, main source directories, and recent git log -n 15 if commits exist), then fill in BRIEF.md, DESIGN.md, ARCHITECTURE.md, .ai/memory/core.md, and .ai/memory/active-state.md from what actually exists. Do not invent features or unverified behavior. Flag anything unclear as an open question.';
