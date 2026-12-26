import {
  compareInstallWithRemote,
  detectLocalInstall,
  fetchRemoteVersionInfo,
  type RemoteVersionInfo,
} from '../core/version.ts';

export interface VersionCommandOptions {
  check?: boolean;
  json?: boolean;
  ref?: string;
}

export async function runVersionCommand(
  options: VersionCommandOptions = {},
): Promise<void> {
  const local = await detectLocalInstall();
  const shouldCheck = options.check !== false;
  const ref = options.ref?.trim() || 'main';

  if (ref.startsWith('-')) {
    console.error(`Invalid ref "${ref}".`);
    process.exitCode = 1;
    return;
  }

  let remote: RemoteVersionInfo | null = null;
  let remoteError: string | null = null;
  let upToDate: boolean | null = null;
  let aheadOfRemote = false;

  if (shouldCheck) {
    try {
      remote = await fetchRemoteVersionInfo({ ref, timeoutMs: 3500 });
      const cmp = await compareInstallWithRemote(local, remote);
      upToDate = cmp.upToDate;
      aheadOfRemote = cmp.aheadOfRemote;
    } catch (error) {
      remoteError = error instanceof Error ? error.message : String(error);
    }
  }

  if (options.json) {
    const payload = {
      version: local.version,
      commit: local.commit,
      channel: local.channel,
      runtime: local.runtime,
      packageRoot: local.packageRoot,
      remote: remote
        ? {
            version: remote.version,
            commit: remote.commit,
            shortCommit: remote.shortCommit,
            ref: remote.ref,
            upToDate,
            aheadOfRemote,
          }
        : null,
      remoteError,
    };
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  const lines: string[] = [];
  lines.push(`octo v${local.version}`);
  lines.push(
    `Commit:  ${local.commit ? `${local.commit} (${local.channel})` : `unknown (${local.channel})`}`,
  );
  lines.push(`Runtime: ${local.runtime}`);
  lines.push(`Path:    ${local.packageRoot}`);

  if (shouldCheck) {
    if (remote) {
      let statusNote: string;
      if (aheadOfRemote) {
        statusNote = 'ahead of remote';
      } else if (upToDate) {
        statusNote = 'up to date';
      } else {
        statusNote = 'update available! Run `octo update`.';
      }
      lines.push(
        `Latest:  v${remote.version} (${remote.shortCommit} on ${remote.ref}) — ${statusNote}`,
      );
    } else if (remoteError) {
      lines.push(`Latest:  unavailable (${remoteError})`);
    }
  }

  console.log(lines.join('\n'));
}
