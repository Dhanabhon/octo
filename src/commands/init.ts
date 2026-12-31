import { readFile } from 'node:fs/promises';
import path from 'node:path';
import * as p from '@clack/prompts';
import {
  isValidPreset,
  loadConfig,
  PRESETS,
  PRESET_ROLES,
  type OctoConfig,
  type PresetName,
} from '../core/config.ts';
import {
  detectProjectEnvironment,
  EXISTING_PROJECT_BOOTSTRAP_PROMPT,
  hasOctoGovernanceInAgentsMd,
} from '../core/detect.ts';
import { resolveTemplatesDir, scaffoldProject } from '../core/scaffold.ts';
import { readCliVersionSync } from '../core/version.ts';

export interface InitCommandOptions {
  preset?: string;
  force?: boolean;
  merge?: boolean;
  upgrade?: boolean;
  dryRun?: boolean;
  name?: string;
  verify?: string;
  templates?: string;
  yes?: boolean;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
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
  const merge = Boolean(options.merge);
  const upgrade = Boolean(options.upgrade);
  const dryRun = Boolean(options.dryRun);

  if (force && (merge || upgrade)) {
    console.error(
      '--force cannot be combined with --merge or --upgrade (omit --force for safe non-destructive merge/upgrade).',
    );
    process.exitCode = 1;
    return;
  }

  if (options.preset !== undefined && !isValidPreset(options.preset)) {
    console.error(
      `Invalid preset "${options.preset}". Expected one of: ${PRESETS.join(', ')}.`,
    );
    process.exitCode = 1;
    return;
  }

  let existingConfig: OctoConfig | null = null;
  try {
    existingConfig = await loadConfig(cwd);
  } catch {
    existingConfig = null;
  }

  const detection = await detectProjectEnvironment(cwd);

  const explicitName = Boolean(options.name && options.name.trim().length > 0);
  const explicitPreset = options.preset !== undefined;
  const explicitVerify = Boolean(options.verify && options.verify.trim().length > 0);

  let projectName =
    options.name?.trim() || existingConfig?.project_name || path.basename(cwd);
  let preset: PresetName =
    options.preset && isValidPreset(options.preset)
      ? options.preset
      : (existingConfig?.preset ?? 'standard');

  const autoDetectedDefaultVerify =
    existingConfig && existingConfig.verification.commands.length > 0
      ? existingConfig.verification.commands.join(', ')
      : detection.detectedVerifyCommands.length > 0
        ? detection.detectedVerifyCommands.join(', ')
        : DEFAULT_VERIFY_COMMAND;

  let verificationInput = options.verify?.trim() || autoDetectedDefaultVerify;

  const skipWizardForExistingAction =
    Boolean(existingConfig) && (upgrade || merge || dryRun);
  const interactive =
    Boolean(process.stdin.isTTY) &&
    !options.yes &&
    !dryRun &&
    !skipWizardForExistingAction;

  if (interactive) {
    p.intro(`Octopus (octo) v${readCliVersionSync()} — Project Scaffolder`);

    if (!explicitName) {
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

    if (!explicitPreset) {
      const presetAnswer = await p.select<PresetName>({
        message: 'Select preset tier',
        initialValue: preset,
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

    if (!explicitVerify) {
      const verifyMessage =
        detection.detectedVerifyCommands.length > 0
          ? 'Verification command(s) (auto-detected from project manifests; comma-separated)'
          : 'Verification command(s) (comma-separated for multiple)';

      const verifyAnswer = await p.text({
        message: verifyMessage,
        placeholder: autoDetectedDefaultVerify,
        defaultValue: autoDetectedDefaultVerify,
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

  let resolvedTemplates;
  try {
    resolvedTemplates = await resolveTemplatesDir({
      explicitDir: options.templates,
      cwd,
      env: options.env,
      homeDir: options.homeDir,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
    return;
  }

  const verificationCommands = parseVerificationCommands(verificationInput);
  const effectiveExplicitName = explicitName || interactive;
  const effectiveExplicitPreset = explicitPreset || interactive;
  const effectiveExplicitVerify = explicitVerify || interactive;

  const result = await scaffoldProject({
    cwd,
    projectName,
    preset,
    verificationCommands,
    force,
    merge,
    upgrade,
    dryRun,
    explicitName: effectiveExplicitName,
    explicitPreset: effectiveExplicitPreset,
    explicitVerify: effectiveExplicitVerify,
    templatesDir: resolvedTemplates.dir,
  });

  const summaryLines: string[] = [];
  if (dryRun) {
    summaryLines.push('Mode:    DRY-RUN (no files written)');
  }
  summaryLines.push(
    `Project: ${projectName}`,
    `Preset:  ${preset} (${result.roles.length} roles: ${result.roles.join(', ')})`,
    `Verify:  ${verificationCommands.join(' | ')}`,
  );
  if (resolvedTemplates.dir) {
    summaryLines.push(
      `Templates: ${resolvedTemplates.dir} (${resolvedTemplates.source}, ${result.overriddenTemplates.length} override(s), ${result.customRoles.length} custom role(s))`,
    );
  }
  summaryLines.push(
    '',
    `Created:     ${result.created.length}`,
  );
  if (result.merged.length > 0 || merge) {
    summaryLines.push(`Merged:      ${result.merged.length}`);
  }
  if (result.updated.length > 0 || upgrade) {
    summaryLines.push(`Updated:     ${result.updated.length}`);
  }
  summaryLines.push(
    `Overwritten: ${result.overwritten.length}`,
    `Skipped:     ${result.skipped.length}`,
  );

  if (dryRun && result.created.length > 0) {
    summaryLines.push('', 'Would create:');
    for (const file of result.created) {
      summaryLines.push(`  + ${file}`);
    }
  }

  if (result.merged.length > 0) {
    summaryLines.push('', dryRun ? 'Would merge marker block:' : 'Merged marker block:');
    for (const file of result.merged) {
      summaryLines.push(`  ~ ${file}`);
    }
  }

  if (result.updated.length > 0) {
    summaryLines.push('', dryRun ? 'Would update:' : 'Updated:');
    for (const file of result.updated) {
      summaryLines.push(`  ~ ${file}`);
    }
  }

  if (result.skipped.length > 0) {
    summaryLines.push(
      '',
      dryRun
        ? 'Would skip existing files:'
        : 'Skipped existing files (use --merge for AGENTS.md/CLAUDE.md, --upgrade for roles/contracts, or --force to overwrite all):',
    );
    for (const file of result.skipped) {
      summaryLines.push(`  - ${file}`);
    }
  }

  if (result.skipped.includes('AGENTS.md')) {
    try {
      const agentsRaw = await readFile(path.join(cwd, 'AGENTS.md'), 'utf8');
      if (!hasOctoGovernanceInAgentsMd(agentsRaw)) {
        summaryLines.push(
          '',
          'Tip: Existing AGENTS.md does not include an octo Autonomy Matrix block yet. Run `octo init --merge` to append it safely.',
        );
      }
    } catch {
      // Ignore unreadable AGENTS.md.
    }
  }

  if (detection.isExistingProject && !detection.hasExistingOctoConfig) {
    summaryLines.push(
      '',
      'Existing project detected — paste this bootstrap prompt after `octo spawn orchestrator`:',
      `  ${EXISTING_PROJECT_BOOTSTRAP_PROMPT}`,
    );
  }

  summaryLines.push('', 'Next steps:', '  octo status', '  octo spawn orchestrator');

  if (interactive) {
    p.note(summaryLines.join('\n'), 'Scaffold complete');
    p.outro('Octopus workspace is ready.');
  } else {
    console.log(summaryLines.join('\n'));
  }
}
