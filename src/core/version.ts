import { execFile, spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const OCTO_REPO_SLUG = 'Dhanabhon/octo';
export const OCTO_GIT_URL = `https://github.com/${OCTO_REPO_SLUG}.git`;
export const OCTO_NPM_PACKAGE = 'octo-ai';

export type InstallChannel = 'bun-global' | 'git-checkout' | 'package';

export interface LocalInstallInfo {
  version: string;
  commit: string | null;
  channel: InstallChannel;
  packageRoot: string;
  runtime: string;
}

export interface RemoteVersionInfo {
  version: string;
  commit: string;
  shortCommit: string;
  ref: string;
}

export interface VersionComparison {
  upToDate: boolean;
  aheadOfRemote: boolean;
  semverDiff: -1 | 0 | 1;
}

const PACKAGE_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

export function getPackageRoot(): string {
  return PACKAGE_ROOT;
}

export function readCliVersionSync(packageRoot: string = PACKAGE_ROOT): string {
  try {
    const raw = readFileSync(path.join(packageRoot, 'package.json'), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    if (typeof parsed.version === 'string' && parsed.version.trim().length > 0) {
      return parsed.version.trim();
    }
  } catch {
    // Fall back to default version string if package.json is unreadable.
  }
  return '0.4.0';
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export function execCapture(
  command: string,
  args: string[],
  options: { cwd?: string; timeoutMs?: number } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        cwd: options.cwd,
        timeout: options.timeoutMs ?? 6000,
        maxBuffer: 1024 * 1024,
      },
      (error, stdout, stderr) => {
        if (error) {
          const exitCode =
            typeof (error as { code?: unknown }).code === 'number'
              ? ((error as { code: number }).code)
              : 1;
          resolve({
            code: exitCode,
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? error.message ?? ''),
          });
          return;
        }
        resolve({
          code: 0,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
        });
      },
    );
  });
}

export function runInheritedCommand(
  command: string,
  args: string[],
  cwd?: string,
): Promise<number> {
  return new Promise((resolve, reject) => {
    const needsCmdShim =
      process.platform === 'win32' &&
      (command.toLowerCase() === 'npm' ||
        command.toLowerCase().endsWith('.cmd') ||
        command.toLowerCase().endsWith('.bat'));
    const spawnCmd = needsCmdShim ? 'cmd.exe' : command;
    const spawnArgs = needsCmdShim ? ['/d', '/s', '/c', command, ...args] : args;

    const child = spawn(spawnCmd, spawnArgs, {
      cwd,
      stdio: 'inherit',
      shell: false,
    });

    child.once('error', (err) => {
      reject(err);
    });

    child.once('close', (code) => {
      resolve(code ?? 1);
    });
  });
}

function detectRuntimeLabel(): string {
  const bunGlobal = (globalThis as { Bun?: { version?: unknown } }).Bun;
  if (bunGlobal && typeof bunGlobal.version === 'string') {
    return `bun ${bunGlobal.version}`;
  }
  return `node ${process.versions.node}`;
}

async function detectBunGlobalCommit(packageRoot: string): Promise<string | null> {
  let candidate: string | null = null;

  // Check ~/.bun/install/global/package.json ("octo": "github:Dhanabhon/octo#<sha>")
  const parentPkgPath = path.resolve(packageRoot, '..', '..', 'package.json');
  try {
    const raw = await readFile(parentPkgPath, 'utf8');
    const parsed = JSON.parse(raw) as {
      dependencies?: Record<string, unknown>;
    };
    let spec = parsed.dependencies?.[OCTO_NPM_PACKAGE] ?? parsed.dependencies?.octo;
    if (typeof spec !== 'string') {
      const deps = Object.values(parsed.dependencies ?? {});
      spec = deps.find(
        (value) => typeof value === 'string' && value.includes(`${OCTO_REPO_SLUG}#`),
      );
    }
    if (typeof spec === 'string') {
      const match = spec.match(/#([0-9a-f]{7,64})$/i);
      if (match?.[1]) {
        candidate = match[1].toLowerCase();
      }
    }
  } catch {
    // Ignore if parent package.json does not exist.
  }

  // Check .bun-tag ("Dhanabhon-octo-<short-sha>")
  const bunTagPath = path.join(packageRoot, '.bun-tag');
  try {
    const tagRaw = (await readFile(bunTagPath, 'utf8')).trim();
    const match = tagRaw.match(/-([0-9a-f]{7,64})$/i);
    if (match?.[1]) {
      const tagHash = match[1].toLowerCase();
      if (!candidate || tagHash.length > candidate.length) {
        candidate = tagHash;
      } else if (!candidate.startsWith(tagHash) && !tagHash.startsWith(candidate)) {
        // .bun-tag inside node_modules/octo reflects the actual unpacked tarball.
        candidate = tagHash;
      }
    }
  } catch {
    // Ignore if .bun-tag is absent.
  }

  return candidate;
}

export async function detectLocalInstall(
  packageRoot: string = PACKAGE_ROOT,
): Promise<LocalInstallInfo> {
  const version = readCliVersionSync(packageRoot);
  const runtime = detectRuntimeLabel();

  if (await pathExists(path.join(packageRoot, '.git'))) {
    const rev = await execCapture('git', ['rev-parse', '--short=12', 'HEAD'], {
      cwd: packageRoot,
      timeoutMs: 2500,
    });
    const commit = rev.code === 0 && rev.stdout.trim().length > 0 ? rev.stdout.trim().toLowerCase() : null;
    return {
      version,
      commit,
      channel: 'git-checkout',
      packageRoot,
      runtime,
    };
  }

  const bunTagExists = await pathExists(path.join(packageRoot, '.bun-tag'));
  const bunCommit = await detectBunGlobalCommit(packageRoot);
  if (bunTagExists || bunCommit !== null) {
    return {
      version,
      commit: bunCommit,
      channel: 'bun-global',
      packageRoot,
      runtime,
    };
  }

  return {
    version,
    commit: null,
    channel: 'package',
    packageRoot,
    runtime,
  };
}

async function resolveRemoteCommitSha(ref: string, timeoutMs: number): Promise<string> {
  if (/^[0-9a-f]{40,64}$/i.test(ref)) {
    return ref.toLowerCase();
  }

  const refCandidates = ref.startsWith('refs/')
    ? [ref]
    : [`refs/heads/${ref}`, `refs/tags/${ref}`, ref];

  const lsRemote = await execCapture('git', ['ls-remote', OCTO_GIT_URL, ...refCandidates], {
    timeoutMs,
  });

  if (lsRemote.code === 0 && lsRemote.stdout.trim().length > 0) {
    const firstLine = lsRemote.stdout.trim().split(/\r?\n/)[0] ?? '';
    const sha = firstLine.split(/\s+/)[0]?.trim() ?? '';
    if (/^[0-9a-f]{40,64}$/i.test(sha)) {
      return sha.toLowerCase();
    }
  }

  // Fallback to GitHub REST API (also handles short commit SHAs like 59a825a)
  const apiUrl = `https://api.github.com/repos/${OCTO_REPO_SLUG}/commits/${encodeURIComponent(ref)}`;
  const response = await fetch(apiUrl, {
    headers: {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'octo-cli',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    throw new Error(`GitHub lookup failed for ref "${ref}" (HTTP ${response.status}).`);
  }

  const payload = (await response.json()) as { sha?: unknown };
  if (typeof payload.sha !== 'string' || !/^[0-9a-f]{40,64}$/i.test(payload.sha)) {
    throw new Error(`Unexpected commit SHA format from GitHub for ref "${ref}".`);
  }

  return payload.sha.toLowerCase();
}

export async function fetchRemoteVersionInfo(
  options: { ref?: string; timeoutMs?: number } = {},
): Promise<RemoteVersionInfo> {
  const ref = options.ref?.trim() || 'main';
  const timeoutMs = options.timeoutMs ?? 4500;

  const commit = await resolveRemoteCommitSha(ref, timeoutMs);
  const rawPkgUrl = `https://raw.githubusercontent.com/${OCTO_REPO_SLUG}/${commit}/package.json`;

  const response = await fetch(rawPkgUrl, {
    headers: { 'User-Agent': 'octo-cli' },
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!response.ok) {
    throw new Error(`Could not fetch remote package.json (HTTP ${response.status}).`);
  }

  const pkg = (await response.json()) as { version?: unknown };
  const version =
    typeof pkg.version === 'string' && pkg.version.trim().length > 0
      ? pkg.version.trim()
      : '0.0.0';

  return {
    version,
    commit,
    shortCommit: commit.slice(0, 12),
    ref,
  };
}

function parseSemverParts(version: string): [number, number, number] {
  const cleaned = version.trim().replace(/^v/i, '').split('-')[0] ?? '';
  const parts = cleaned.split('.');
  const major = Number.parseInt(parts[0] ?? '0', 10);
  const minor = Number.parseInt(parts[1] ?? '0', 10);
  const patch = Number.parseInt(parts[2] ?? '0', 10);
  return [
    Number.isFinite(major) ? major : 0,
    Number.isFinite(minor) ? minor : 0,
    Number.isFinite(patch) ? patch : 0,
  ];
}

export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemverParts(a);
  const pb = parseSemverParts(b);
  for (let i = 0; i < 3; i += 1) {
    const va = pa[i] ?? 0;
    const vb = pb[i] ?? 0;
    if (va < vb) {
      return -1;
    }
    if (va > vb) {
      return 1;
    }
  }
  return 0;
}

export function commitsMatch(a: string | null, b: string | null): boolean {
  if (!a || !b) {
    return false;
  }
  const na = a.trim().toLowerCase();
  const nb = b.trim().toLowerCase();
  if (na.length < 7 || nb.length < 7) {
    return false;
  }
  return na.startsWith(nb) || nb.startsWith(na);
}

export async function compareInstallWithRemote(
  local: LocalInstallInfo,
  remote: RemoteVersionInfo,
): Promise<VersionComparison> {
  const semverDiff = compareSemver(local.version, remote.version);

  if (commitsMatch(local.commit, remote.commit)) {
    return {
      upToDate: true,
      aheadOfRemote: false,
      semverDiff,
    };
  }

  if (local.channel === 'git-checkout' && local.commit) {
    const ancestor = await execCapture(
      'git',
      ['merge-base', '--is-ancestor', remote.commit, 'HEAD'],
      { cwd: local.packageRoot, timeoutMs: 2000 },
    );
    if (ancestor.code === 0 && semverDiff >= 0) {
      return {
        upToDate: true,
        aheadOfRemote: true,
        semverDiff,
      };
    }
  }

  if (!local.commit) {
    return {
      upToDate: semverDiff >= 0,
      aheadOfRemote: semverDiff > 0,
      semverDiff,
    };
  }

  return {
    upToDate: false,
    aheadOfRemote: false,
    semverDiff,
  };
}
