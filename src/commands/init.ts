import path from 'node:path';
import * as p from '@clack/prompts';
import { isValidPreset, PRESETS, PRESET_ROLES, type PresetName } from '../core/config.ts';
import { scaffoldProject } from '../core/scaffold.ts';
import { readCliVersionSync } from '../core/version.ts';

export interface InitCommandOptions {
  preset?: string;
  force?: boolean;
  name?: string;
  verify?: string;
  yes?: boolean;
  cwd?: string;
}

const DEFAULT_VERIFY_COMMAND = 'npm run typecheck && npm test';

function parseVerificationCommands(raw: string): string[] {
  const parts = raw
    .split(/[\n,]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts.length > 0 ? parts : [DEFAULT_VERIFY_COMMAND];
}

export async function runInitCommand(options: InitCommandOptions = {}): Promise<void> {
  const cwd = options.cwd ?? process.cwd();
  const force = Boolean(options.force);

  if (options.preset !== undefined && !isValidPreset(options.preset)) {
    console.error(
      `Invalid preset "${options.preset}". Expected one of: ${PRESETS.join(', ')}.`,
    );
    process.exitCode = 1;
    return;
  }

  let projectName = options.name?.trim() || path.basename(cwd);
  let preset: PresetName =
    options.preset && isValidPreset(options.preset) ? options.preset : 'standard';
  let verificationInput = options.verify?.trim() || DEFAULT_VERIFY_COMMAND;

  const interactive = Boolean(process.stdin.isTTY) && !options.yes;

  if (interactive) {
    p.intro(`Octopus (octo) v${readCliVersionSync()} — Project Scaffolder`);

    if (!options.name) {
      const nameAnswer = await p.text({
        message: 'Project name',
        placeholder: projectName,
        defaultValue: projectName,
      });

      if (p.isCancel(nameAnswer)) {
        p.cancel('Initialization cancelled.');
        return;
      }

      const trimmed = nameAnswer.trim();
      if (trimmed.length > 0) {
        projectName = trimmed;
      }
    }

    if (!options.preset) {
      const presetAnswer = await p.select<PresetName>({
        message: 'Select preset tier',
        initialValue: 'standard',
        options: [
          {
            value: 'solo',
            label: 'solo',
            hint: PRESET_ROLES.solo.join(', '),
          },
          {
            value: 'standard',
            label: 'standard',
            hint: PRESET_ROLES.standard.join(', '),
          },
          {
            value: 'full',
            label: 'full',
            hint: PRESET_ROLES.full.join(', '),
          },
        ],
      });

      if (p.isCancel(presetAnswer)) {
        p.cancel('Initialization cancelled.');
        return;
      }

      preset = presetAnswer;
    }

    if (!options.verify) {
      const verifyAnswer = await p.text({
        message: 'Verification command(s) (comma-separated for multiple)',
        placeholder: DEFAULT_VERIFY_COMMAND,
        defaultValue: DEFAULT_VERIFY_COMMAND,
      });

      if (p.isCancel(verifyAnswer)) {
        p.cancel('Initialization cancelled.');
        return;
      }

      const trimmed = verifyAnswer.trim();
      if (trimmed.length > 0) {
        verificationInput = trimmed;
      }
    }
  }

  const verificationCommands = parseVerificationCommands(verificationInput);
  const result = await scaffoldProject({
    cwd,
    projectName,
    preset,
    verificationCommands,
    force,
  });

  const summaryLines = [
    `Project: ${projectName}`,
    `Preset:  ${preset} (${result.roles.length} roles: ${result.roles.join(', ')})`,
    `Verify:  ${verificationCommands.join(' | ')}`,
    '',
    `Created:     ${result.created.length}`,
    `Overwritten: ${result.overwritten.length}`,
    `Skipped:     ${result.skipped.length}`,
  ];

  if (result.skipped.length > 0) {
    summaryLines.push('', 'Skipped existing files (pass --force to overwrite):');
    for (const file of result.skipped) {
      summaryLines.push(`  - ${file}`);
    }
  }

  summaryLines.push('', 'Next steps:', '  octo status', '  octo spawn orchestrator');

  if (interactive) {
    p.note(summaryLines.join('\n'), 'Scaffold complete');
    p.outro('Octopus workspace is ready.');
  } else {
    console.log(summaryLines.join('\n'));
  }
}
