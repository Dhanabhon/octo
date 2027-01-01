import { access, readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { PresetName } from './config.ts';

export interface ProjectDetection {
  isExistingProject: boolean;
  hasExistingOctoConfig: boolean;
  detectedVerifyCommands: string[];
}

export interface PresetRecommendation {
  preset: PresetName;
  reasons: string[];
  sourceFileCount: number;
  isEmptyRepo: boolean;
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

interface RootVerifyCoverage {
  typecheck?: boolean;
  lint?: boolean;
  test?: boolean;
  build?: boolean;
}

async function isJsWorkspaceMonorepo(cwd: string): Promise<boolean> {
  for (const marker of ['pnpm-workspace.yaml', 'turbo.json', 'nx.json']) {
    if (await pathExists(path.join(cwd, marker))) {
      return true;
    }
  }
  const rawPkg = await readTextIfExists(path.join(cwd, 'package.json'));
  if (!rawPkg) {
    return false;
  }
  try {
    const parsed = JSON.parse(rawPkg) as { workspaces?: unknown };
    if (Array.isArray(parsed.workspaces)) {
      return parsed.workspaces.length > 0;
    }
    return Boolean(parsed.workspaces && typeof parsed.workspaces === 'object');
  } catch {
    return false;
  }
}

function collectPackageVerifyCommands(
  pkg: PackageJsonScripts,
  includeBuild: boolean,
  coveredByRoot?: RootVerifyCoverage,
): string[] {
  const commands: string[] = [];
  const { scripts, runner, relDir } = pkg;

  if (!coveredByRoot?.typecheck) {
    if (scripts.typecheck) {
      commands.push(formatJsScriptCommand(runner, relDir, 'typecheck'));
    } else if (scripts.check) {
      commands.push(formatJsScriptCommand(runner, relDir, 'check'));
    }
  }

  if (!coveredByRoot?.lint && scripts.lint) {
    commands.push(formatJsScriptCommand(runner, relDir, 'lint'));
  }

  if (
    !coveredByRoot?.test &&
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

  const rootCoversAny = Boolean(
    coveredByRoot &&
      (coveredByRoot.typecheck ||
        coveredByRoot.lint ||
        coveredByRoot.test ||
        coveredByRoot.build),
  );
  if ((includeBuild || (commands.length === 0 && !rootCoversAny)) && scripts.build) {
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
  const jsWorkspaceMonorepo = await isJsWorkspaceMonorepo(cwd);
  let coveredByRoot: RootVerifyCoverage | undefined;
  if (rootPkg) {
    commands.push(...collectPackageVerifyCommands(rootPkg, false));
    if (jsWorkspaceMonorepo) {
      const rootHasTest = Boolean(
        rootPkg.scripts.test &&
          rootPkg.scripts.test.toLowerCase() !== DEFAULT_NPM_TEST_PLACEHOLDER,
      );
      coveredByRoot = {
        typecheck: Boolean(rootPkg.scripts.typecheck || rootPkg.scripts.check),
        lint: Boolean(rootPkg.scripts.lint),
        test: rootHasTest,
        build: Boolean(rootPkg.scripts.build),
      };
    }
  }

  const nestedDirs = await findNestedAppPackageDirs(cwd);
  for (const relDir of nestedDirs) {
    const nestedPkg = await readPackageScripts(cwd, relDir, rootRunner);
    if (nestedPkg) {
      // When paired with a Rust/Tauri workspace, UI builds are typically required before cargo check/test.
      const includeBuild = hasCargo && relDir.endsWith('/ui');
      commands.push(
        ...collectPackageVerifyCommands(
          nestedPkg,
          includeBuild,
          includeBuild ? undefined : coveredByRoot,
        ),
      );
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

const SOURCE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.svelte',
  '.vue',
  '.rs',
  '.py',
  '.go',
  '.java',
  '.kt',
  '.swift',
  '.cs',
  '.rb',
  '.php',
  '.c',
  '.cc',
  '.cpp',
  '.h',
  '.hpp',
  '.sql',
]);

const SKIP_SCAN_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'target',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.venv',
  'venv',
  '__pycache__',
  '.ai',
  '.archify',
  'coverage',
  'vendor',
  '.turbo',
  '.cache',
  'out',
]);

const MAX_SCAN_FILES = 250;
const MAX_SCAN_DEPTH = 5;

async function countSourceFiles(cwd: string): Promise<number> {
  let count = 0;

  async function walk(dir: string, depth: number): Promise<void> {
    if (count >= MAX_SCAN_FILES || depth > MAX_SCAN_DEPTH) {
      return;
    }

    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (count >= MAX_SCAN_FILES) {
        return;
      }
      if (entry.isDirectory()) {
        if (SKIP_SCAN_DIRS.has(entry.name)) {
          continue;
        }
        await walk(path.join(dir, entry.name), depth + 1);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (SOURCE_EXTENSIONS.has(ext)) {
          count += 1;
        }
      }
    }
  }

  await walk(cwd, 0);
  return count;
}

async function anyPathExists(cwd: string, relPaths: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  for (const rel of relPaths) {
    if (await pathExists(path.join(cwd, rel))) {
      found.push(rel);
    }
  }
  return found;
}

async function countWorkflowFiles(cwd: string): Promise<number> {
  const workflowsDir = path.join(cwd, '.github', 'workflows');
  try {
    const entries = await readdir(workflowsDir, { withFileTypes: true });
    return entries.filter((entry) => {
      if (!entry.isFile()) {
        return false;
      }
      const lower = entry.name.toLowerCase();
      return lower.endsWith('.yml') || lower.endsWith('.yaml');
    }).length;
  } catch {
    return 0;
  }
}

export async function recommendPreset(cwd: string): Promise<PresetRecommendation> {
  let isExistingProject = false;
  try {
    const entries = await readdir(cwd);
    isExistingProject = entries.some((name) => !IGNORED_TOP_LEVEL_ENTRIES.has(name));
  } catch {
    isExistingProject = false;
  }

  if (!isExistingProject) {
    return {
      preset: 'standard',
      reasons: [
        'empty or greenfield directory (balanced default with reviewer, security, and advisor)',
      ],
      sourceFileCount: 0,
      isEmptyRepo: true,
    };
  }

  const sourceFileCount = await countSourceFiles(cwd);
  const fullSignals: string[] = [];
  const standardSignals: string[] = [];

  // Monorepo / multi-workspace signals
  const monorepoFiles = await anyPathExists(cwd, [
    'pnpm-workspace.yaml',
    'turbo.json',
    'nx.json',
    'lerna.json',
  ]);
  const rootPkgRaw = await readTextIfExists(path.join(cwd, 'package.json'));
  let hasPkgWorkspaces = false;
  if (rootPkgRaw) {
    try {
      const parsed = JSON.parse(rootPkgRaw) as { workspaces?: unknown };
      hasPkgWorkspaces = Boolean(parsed.workspaces);
    } catch {
      hasPkgWorkspaces = false;
    }
  }
  const cargoRaw = await readTextIfExists(path.join(cwd, 'Cargo.toml'));
  const hasCargoWorkspace = Boolean(cargoRaw && /^\s*\[workspace\]/m.test(cargoRaw));
  const hasAppsDir = await pathExists(path.join(cwd, 'apps'));
  const hasPackagesDir = await pathExists(path.join(cwd, 'packages'));
  const hasCratesDir = await pathExists(path.join(cwd, 'crates'));
  const hasServicesDir = await pathExists(path.join(cwd, 'services'));

  const hasMonorepo =
    monorepoFiles.length > 0 ||
    hasPkgWorkspaces ||
    hasCargoWorkspace ||
    (hasAppsDir && (hasPackagesDir || hasCratesDir)) ||
    hasServicesDir;

  if (hasMonorepo) {
    if (monorepoFiles.length > 0) {
      fullSignals.push(`monorepo (${monorepoFiles[0]})`);
    } else if (hasPkgWorkspaces) {
      fullSignals.push('monorepo (package.json workspaces)');
    } else if (hasCargoWorkspace) {
      fullSignals.push('Cargo workspace');
    } else if (hasServicesDir) {
      fullSignals.push('multi-service layout (services/)');
    } else {
      fullSignals.push('multi-package layout (apps/ + packages/crates)');
    }
  }

  // Infra / deployment signals
  const infraMatches = await anyPathExists(cwd, [
    'Dockerfile',
    'docker-compose.yml',
    'docker-compose.yaml',
    'compose.yml',
    'compose.yaml',
    'terraform',
    'k8s',
    'kubernetes',
    'helm',
    'infra',
    'pulumi',
    'fly.toml',
    'render.yaml',
    'wrangler.toml',
    'wrangler.jsonc',
  ]);
  const workflowCount = await countWorkflowFiles(cwd);
  const hasInfra = infraMatches.length > 0 || workflowCount >= 2;
  if (infraMatches.length > 0) {
    fullSignals.push(`infra/deploy config (${infraMatches[0]})`);
  }
  if (workflowCount >= 2) {
    fullSignals.push(`${workflowCount} CI workflows`);
  } else if (workflowCount === 1) {
    standardSignals.push('CI workflow');
  }

  if (sourceFileCount >= 100) {
    const label = sourceFileCount >= MAX_SCAN_FILES ? `${MAX_SCAN_FILES}+` : `${sourceFileCount}`;
    fullSignals.push(`large codebase (${label} source files)`);
  } else if (sourceFileCount >= 15) {
    standardSignals.push(`${sourceFileCount} source files`);
  }

  // Database / schema signals
  const dbMatches = await anyPathExists(cwd, [
    'prisma',
    'drizzle',
    'supabase',
    'migrations',
    'alembic',
    'db/migrations',
    'schema.sql',
  ]);
  if (dbMatches.length > 0) {
    standardSignals.push(`database/schema (${dbMatches[0]})`);
  }

  // App / service directories
  const appMatches = await anyPathExists(cwd, [
    'src-tauri',
    'ios',
    'android',
    'apps',
    'packages',
    'crates',
    'server',
    'api',
    'backend',
  ]);
  if (appMatches.length > 0 && !hasMonorepo) {
    standardSignals.push(`app structure (${appMatches[0]})`);
  }

  if (
    fullSignals.length >= 2 ||
    (hasMonorepo && (hasInfra || sourceFileCount >= 40)) ||
    sourceFileCount >= 100
  ) {
    return {
      preset: 'full',
      reasons: fullSignals,
      sourceFileCount,
      isEmptyRepo: false,
    };
  }

  if (fullSignals.length === 1 || standardSignals.length >= 1) {
    return {
      preset: 'standard',
      reasons: [...fullSignals, ...standardSignals],
      sourceFileCount,
      isEmptyRepo: false,
    };
  }

  return {
    preset: 'solo',
    reasons: [
      `compact codebase (${sourceFileCount} source file(s), no monorepo or infra signals)`,
    ],
    sourceFileCount,
    isEmptyRepo: false,
  };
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
  'Inspect the existing codebase (README, package/manifest files, main source directories, and recent git log -n 15 if commits exist), then fill in BRIEF.md, DESIGN.md, ARCHITECTURE.md, .ai/memory/core.md, and .ai/memory/active-state.md from what actually exists. If design or architecture docs already exist elsewhere in the repo (for example under docs/ or packages/), link to them as pointers instead of creating a competing source of truth. Do not invent features or unverified behavior. Flag anything unclear as an open question.';
