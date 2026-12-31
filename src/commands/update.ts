import { findExecutableOnPath } from '../core/launcher.ts';
import {
  compareInstallWithRemote,
  detectLocalInstall,
  execCapture,
  fetchRemoteVersionInfo,
  OCTO_NPM_PACKAGE,
  OCTO_REPO_SLUG,
  runInheritedCommand,
} from '../core/version.ts';

export interface UpdateCommandOptions {
  check?: boolean;
  dryRun?: boolean;
  force?: boolean;
  ref?: string;
}

export interface PackageUpdatePlan {
  command: string;
  args: string[];
  display: string;
}

export function resolvePackageUpdatePlan(options: {
  packageRoot: string;
  ref: string;
  shortCommit: string;
  hasNpm: boolean;
  hasBun: boolean;
}): PackageUpdatePlan | null {
  const normalizedRoot = options.packageRoot.replace(/\\/g, '/');
  const isBunGlobalPath = normalizedRoot.includes('/.bun/');

  if (options.ref !== 'main') {
    const githubSpec = `github:${OCTO_REPO_SLUG}#${options.shortCommit}`;
    if (options.hasBun) {
      return {
        command: 'bun',
        args: ['add', '-g', githubSpec],
        display: `bun add -g "${githubSpec}"`,
      };
    }
    if (options.hasNpm) {
      return {
        command: 'npm',
        args: ['install', '-g', githubSpec],
        display: `npm install -g "${githubSpec}"`,
      };
    }
    return null;
  }

  const latestSpec = `${OCTO_NPM_PACKAGE}@latest`;
  if (isBunGlobalPath && options.hasBun) {
    return {
      command: 'bun',
      args: ['add', '-g', latestSpec],
      display: `bun add -g ${latestSpec}`,
    };
  }
  if (options.hasNpm) {
    return {
      command: 'npm',
      args: ['install', '-g', latestSpec],
      display: `npm install -g ${latestSpec}`,
    };
  }
  if (options.hasBun) {
    return {
      command: 'bun',
      args: ['add', '-g', latestSpec],
      display: `bun add -g ${latestSpec}`,
    };
  }
  return null;
}

export async function runUpdateCommand(
  options: UpdateCommandOptions = {},
): Promise<void> {
  const ref = options.ref?.trim() || 'main';
  if (ref.startsWith('-')) {
    console.error(`Invalid --ref "${ref}".`);
    process.exitCode = 1;
    return;
  }

  const local = await detectLocalInstall();

  let remote;
  try {
    remote = await fetchRemoteVersionInfo({ ref, timeoutMs: 6000 });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `[octo] Failed to check latest version from GitHub (${message}).`,
    );
    process.exitCode = 1;
    return;
  }

  const comparison = await compareInstallWithRemote(local, remote);

  console.log(
    `Current: v${local.version} (${local.commit ?? 'unknown'}, ${local.channel})`,
  );
  console.log(
    `Latest:  v${remote.version} (${remote.shortCommit} on ${remote.ref})`,
  );

  if (options.check) {
    if (comparison.aheadOfRemote) {
      console.log('\n[octo] Local checkout is ahead of remote.');
    } else if (comparison.upToDate) {
      console.log('\n[octo] Already up to date.');
    } else {
      console.log('\n[octo] Update available! Run `octo update` to install.');
    }
    return;
  }

  if (comparison.upToDate && !options.force) {
    const suffix = comparison.aheadOfRemote
      ? ' (local checkout is ahead of remote; pass --force to override)'
      : ' (pass --force to reinstall)';
    console.log(`\n[octo] Already up to date${suffix}.`);
    return;
  }

  const globalSpec = `github:${OCTO_REPO_SLUG}#${remote.shortCommit}`;

  if (local.channel === 'git-checkout') {
    if (options.dryRun) {
      console.log(`\nDry-run (git-checkout at ${local.packageRoot}):`);
      console.log(`  git -C "${local.packageRoot}" pull --ff-only origin ${remote.ref}`);
      console.log(`  bun install --cwd "${local.packageRoot}"`);
      return;
    }

    const status = await execCapture('git', ['status', '--porcelain'], {
      cwd: local.packageRoot,
      timeoutMs: 3000,
    });

    if (status.code !== 0 || status.stdout.trim().length > 0) {
      console.error(
        `\n[octo] Local git checkout at ${local.packageRoot} has uncommitted changes.`,
      );
      console.error(
        'Commit or stash them first, or install/update the global binary directly with:',
      );
      console.error(`  bun add -g "${globalSpec}"`);
      process.exitCode = 1;
      return;
    }

    const branchRes = await execCapture(
      'git',
      ['rev-parse', '--abbrev-ref', 'HEAD'],
      { cwd: local.packageRoot, timeoutMs: 2500 },
    );
    const currentBranch = branchRes.stdout.trim();

    if (currentBranch === remote.ref) {
      console.error(
        `\n[octo] Pulling latest "${remote.ref}" in ${local.packageRoot}...`,
      );
      const pullCode = await runInheritedCommand(
        'git',
        ['pull', '--ff-only', 'origin', remote.ref],
        local.packageRoot,
      );
      if (pullCode !== 0) {
        console.error(`[octo] git pull exited with code ${pullCode}.`);
        process.exitCode = pullCode;
        return;
      }
    } else {
      console.error(
        `\n[octo] Fetching and checking out ${remote.shortCommit} in ${local.packageRoot}...`,
      );
      const fetchCode = await runInheritedCommand(
        'git',
        ['fetch', 'origin', remote.ref],
        local.packageRoot,
      );
      if (fetchCode !== 0) {
        process.exitCode = fetchCode;
        return;
      }
      const checkoutCode = await runInheritedCommand(
        'git',
        ['checkout', remote.commit],
        local.packageRoot,
      );
      if (checkoutCode !== 0) {
        process.exitCode = checkoutCode;
        return;
      }
    }

    if (await findExecutableOnPath('bun')) {
      const installCode = await runInheritedCommand(
        'bun',
        ['install'],
        local.packageRoot,
      );
      if (installCode !== 0) {
        process.exitCode = installCode;
        return;
      }
    }

    console.log(
      `\n[octo] Updated git checkout to v${remote.version} (${remote.shortCommit}).`,
    );
    return;
  }

  if (local.channel === 'package') {
    const hasNpm = Boolean(await findExecutableOnPath('npm'));
    const hasBun = Boolean(await findExecutableOnPath('bun'));
    const plan = resolvePackageUpdatePlan({
      packageRoot: local.packageRoot,
      ref,
      shortCommit: remote.shortCommit,
      hasNpm,
      hasBun,
    });

    if (options.dryRun) {
      console.log('\nDry-run command:');
      if (plan) {
        console.log(`  ${plan.display}`);
      } else {
        console.log(`  npm install -g ${OCTO_NPM_PACKAGE}@latest`);
        console.log(`  # Or: bun add -g ${OCTO_NPM_PACKAGE}@latest`);
        console.log(
          `  # Or download: https://github.com/${OCTO_REPO_SLUG}/releases`,
        );
      }
      return;
    }

    if (!plan) {
      console.error(
        `\n[octo] Neither "npm" nor "bun" was found on PATH. Run manually:\n  npm install -g ${OCTO_NPM_PACKAGE}@latest\n  # Or: bun add -g ${OCTO_NPM_PACKAGE}@latest`,
      );
      process.exitCode = 1;
      return;
    }

    console.error(`\n[octo] Updating package via: ${plan.display}`);
    try {
      const exitCode = await runInheritedCommand(plan.command, plan.args);
      if (exitCode !== 0) {
        console.error(`[octo] ${plan.command} failed with exit code ${exitCode}.`);
        process.exitCode = exitCode;
        return;
      }
      console.log(
        `\n[octo] Updated octo: v${local.version} -> v${remote.version} (${remote.shortCommit}).`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[octo] Failed to run ${plan.command}: ${message}`);
      process.exitCode = 1;
    }
    return;
  }

  if (options.dryRun) {
    console.log('\nDry-run command:');
    console.log(`  bun add -g "${globalSpec}"`);
    return;
  }

  const bunPath = await findExecutableOnPath('bun');
  if (!bunPath) {
    console.error(
      `\n[octo] "bun" was not found on PATH. Install Bun (https://bun.sh) or run manually:\n  bun add -g "${globalSpec}"`,
    );
    process.exitCode = 1;
    return;
  }

  console.error(`\n[octo] Updating global octo via: bun add -g "${globalSpec}"`);
  try {
    const exitCode = await runInheritedCommand('bun', ['add', '-g', globalSpec]);
    if (exitCode !== 0) {
      console.error(`[octo] bun add -g failed with exit code ${exitCode}.`);
      process.exitCode = exitCode;
      return;
    }
    console.log(
      `\n[octo] Updated octo: v${local.version} -> v${remote.version} (${remote.shortCommit}).`,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[octo] Failed to run bun: ${message}`);
    process.exitCode = 1;
  }
}
