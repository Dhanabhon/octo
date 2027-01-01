import { access, mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import {
  ALL_ROLES,
  loadConfig,
  PRESET_ROLES,
  type OctoConfig,
  type PresetName,
  type ToolName,
} from './config.ts';
import { hasOctoGovernanceInAgentsMd } from './detect.ts';
import {
  isOpenIssue,
  isSafeIdentifier,
  scanHandoffTasks,
  scanIssues,
} from './frontmatter.ts';

const TEMPLATES_DIR = fileURLToPath(new URL('../templates', import.meta.url));

export const OCTO_MARKER_START = '<!-- OCTO_START -->';
export const OCTO_MARKER_END = '<!-- OCTO_END -->';

export type TemplatesSource = 'flag' | 'env' | 'user-default' | 'none';

export interface ResolvedTemplatesDir {
  dir: string | null;
  source: TemplatesSource;
}

export interface PruneRoleBlocker {
  kind: 'task' | 'issue';
  id: string;
  owner: string;
  status: string;
  relativePath: string;
}

export interface ScaffoldOptions {
  cwd: string;
  projectName: string;
  preset: PresetName;
  verificationCommands: string[];
  force: boolean;
  merge?: boolean;
  upgrade?: boolean;
  pruneRoles?: boolean;
  dryRun?: boolean;
  explicitName?: boolean;
  explicitPreset?: boolean;
  explicitVerify?: boolean;
  defaultTool?: ToolName;
  explicitTool?: boolean;
  templatesDir?: string | null;
}

export interface ScaffoldResult {
  created: string[];
  merged: string[];
  updated: string[];
  overwritten: string[];
  skipped: string[];
  pruned: string[];
  prunedRoleNames: string[];
  extraBuiltInRoles: string[];
  pruneBlockers: PruneRoleBlocker[];
  roles: string[];
  templatesDir: string | null;
  overriddenTemplates: string[];
  customRoles: string[];
}

interface TemplateFileEntry {
  source: string;
  target: string;
  render: boolean;
  protocolManaged: boolean;
}

export function renderTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{([A-Z0-9_]+)\}\}/g, (match, key: string) => {
    const value = vars[key];
    return value !== undefined ? value : match;
  });
}

function escapeYamlDoubleQuoted(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function isDirectory(targetPath: string): Promise<boolean> {
  try {
    const info = await stat(targetPath);
    return info.isDirectory();
  } catch {
    return false;
  }
}

function expandHomePrefix(rawPath: string, homeDir: string): string {
  if (rawPath === '~') {
    return homeDir;
  }
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) {
    return path.join(homeDir, rawPath.slice(2));
  }
  return rawPath;
}

export async function resolveTemplatesDir(
  options: {
    explicitDir?: string;
    env?: NodeJS.ProcessEnv;
    homeDir?: string;
    cwd?: string;
  } = {},
): Promise<ResolvedTemplatesDir> {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const homeDir = options.homeDir ?? os.homedir();

  const explicit = options.explicitDir?.trim();
  if (explicit) {
    const resolved = path.resolve(cwd, expandHomePrefix(explicit, homeDir));
    if (!(await isDirectory(resolved))) {
      throw new Error(`Custom templates directory not found: ${resolved}`);
    }
    return { dir: resolved, source: 'flag' };
  }

  const fromEnv = env.OCTO_TEMPLATES_DIR?.trim();
  if (fromEnv) {
    const resolved = path.resolve(cwd, expandHomePrefix(fromEnv, homeDir));
    if (!(await isDirectory(resolved))) {
      throw new Error(`OCTO_TEMPLATES_DIR directory not found: ${resolved}`);
    }
    return { dir: resolved, source: 'env' };
  }

  const xdgConfigHome = env.XDG_CONFIG_HOME?.trim();
  const userDefaultCandidate = xdgConfigHome
    ? path.join(xdgConfigHome, 'octo', 'templates')
    : path.join(homeDir, '.config', 'octo', 'templates');

  if (await isDirectory(userDefaultCandidate)) {
    return { dir: userDefaultCandidate, source: 'user-default' };
  }

  return { dir: null, source: 'none' };
}

export async function discoverCustomRoles(templatesDir: string): Promise<string[]> {
  const builtInSet = new Set<string>(ALL_ROLES);
  const rolesDir = path.join(templatesDir, 'roles');
  try {
    const entries = await readdir(rolesDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
      .map((entry) => path.basename(entry.name, '.md'))
      .filter((role) => isSafeIdentifier(role) && !builtInSet.has(role))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

export async function findPruneRoleBlockers(
  cwd: string,
  rolesToPrune: readonly string[],
): Promise<PruneRoleBlocker[]> {
  if (rolesToPrune.length === 0) {
    return [];
  }
  const pruneSet = new Set<string>(rolesToPrune);
  const [taskScan, issueScan] = await Promise.all([
    scanHandoffTasks(cwd),
    scanIssues(cwd),
  ]);

  const blockers: PruneRoleBlocker[] = [];
  for (const task of taskScan.items) {
    if (task.status !== 'done' && pruneSet.has(task.owner)) {
      blockers.push({
        kind: 'task',
        id: task.id,
        owner: task.owner,
        status: task.status,
        relativePath: task.relativePath,
      });
    }
  }
  for (const issue of issueScan.items) {
    if (isOpenIssue(issue) && pruneSet.has(issue.owner)) {
      blockers.push({
        kind: 'issue',
        id: issue.id,
        owner: issue.owner,
        status: issue.status,
        relativePath: issue.relativePath,
      });
    }
  }

  return blockers.sort((a, b) => a.id.localeCompare(b.id));
}

async function listDiskRoleNames(cwd: string): Promise<string[]> {
  const rolesDir = path.join(cwd, '.ai', 'roles');
  try {
    const entries = await readdir(rolesDir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
      .map((entry) => path.basename(entry.name, '.md'))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

export function buildTemplateVars(options: {
  projectName: string;
  preset: PresetName;
  roles?: readonly string[];
  verificationCommands: string[];
  defaultTool?: ToolName;
  createdAt?: string;
}): Record<string, string> {
  const roles = options.roles ?? PRESET_ROLES[options.preset];
  const commands =
    options.verificationCommands.length > 0
      ? options.verificationCommands
      : ['npm run typecheck && npm test'];

  return {
    PROJECT_NAME: escapeYamlDoubleQuoted(options.projectName),
    PRESET: options.preset,
    DEFAULT_TOOL_LINE: options.defaultTool
      ? `default_tool: ${options.defaultTool}`
      : '# default_tool: antigravity # optional: antigravity | claude | codex',
    VERIFICATION_COMMANDS: commands.map((cmd) => `- \`${cmd}\``).join('\n'),
    VERIFICATION_COMMANDS_YAML: commands
      .map((cmd) => `    - "${escapeYamlDoubleQuoted(cmd)}"`)
      .join('\n'),
    ROLES_LIST: roles.map((role) => `- \`${role}\` — \`.ai/roles/${role}.md\``).join('\n'),
    ROLES_YAML: roles.map((role) => `  - ${role}`).join('\n'),
    CREATED_AT: options.createdAt ?? new Date().toISOString(),
  };
}

export function buildAgentsMergeBlock(vars: Record<string, string>): string {
  return [
    OCTO_MARKER_START,
    '## Multi-Agent Workspace (`octo`)',
    '',
    `Preset: \`${vars.PRESET ?? 'standard'}\``,
    '',
    '> **Precedence:** Existing stricter rules in this repository (for example, `RULES.md` or sections above) always override `octo` defaults.',
    '',
    'Shared workspace state lives under `.ai/`:',
    '- `.ai/config.yaml` — Active preset, roles, memory thresholds, and verification commands.',
    '- `.ai/memory/core.md` — Permanent rules, stack, and promoted decisions.',
    '- `.ai/memory/active-state.md` — Short-term working memory (<250 lines, ~2,000 tokens).',
    '- `.ai/roles/` — Role prompts (`1 Role = 1 Context Window`).',
    '- `.ai/handoff/` — Active and completed task contracts (`TASK-*.md`; keep raw logs in `.ai/handoff/verification-*.txt`).',
    '- `.ai/issues/` — Bug, edge-case, and security issue reports (`ISSUE-*.md`).',
    '- `.ai/adr/` — Architecture Decision Records.',
    '',
    '### Verification Gates',
    'Run before marking any task `review` or `done`:',
    '',
    vars.VERIFICATION_COMMANDS ?? '- `npm run typecheck && npm test`',
    '',
    'Summarize exit codes and pass/fail counts in Handoff Notes (<150 lines) and redirect verbose raw output to `.ai/handoff/verification-*.txt`.',
    '',
    '### Autonomy Matrix',
    '- 🟢 **Autonomous:** Reading files, coding in a feature branch, running tests/lint, updating `.ai/handoff/`, `.ai/issues/`, and `.ai/memory/active-state.md`, and cleaning up already-merged feature branches (`git branch -d`, never `-D`) or temporary `git worktree` checkouts immediately after an authorized merge into `main`.',
    '- 🟡 **Inform:** Adding new dependencies, refactoring folder layout, editing `DESIGN.md`.',
    '- 🔴 **HITL Required (stop and set `status: hitl_required`):** Modifying DB schemas/migrations, deleting real data/critical files, handling secrets/API keys, deploying to production.',
    '',
    '### Active Roles',
    vars.ROLES_LIST ?? '',
    OCTO_MARKER_END,
  ].join('\n');
}

export function buildClaudeMergeBlock(): string {
  return [
    OCTO_MARKER_START,
    'Read `AGENTS.md` and `.ai/memory/active-state.md` before taking any action, and follow all rules, verification gates, and autonomy levels defined in `AGENTS.md`.',
    OCTO_MARKER_END,
  ].join('\n');
}

function extractAutonomyMatrixSection(block: string): string | null {
  const match = block.match(/(### Autonomy Matrix\r?\n[\s\S]*?)(?=\r?\n### |\r?\n<!-- OCTO_END -->)/);
  return match?.[1] ? match[1].trimEnd() : null;
}

export function mergeMarkerBlock(
  existingContent: string,
  markerBlock: string,
  alreadyPresentCheck: (content: string) => boolean,
): { changed: boolean; content: string } {
  const startIdx = existingContent.indexOf(OCTO_MARKER_START);
  const endIdx = existingContent.indexOf(OCTO_MARKER_END);

  if (startIdx !== -1 && endIdx !== -1 && startIdx < endIdx) {
    const existingBlock = existingContent.slice(startIdx, endIdx + OCTO_MARKER_END.length);
    const existingMatrix = extractAutonomyMatrixSection(existingBlock);
    const incomingMatrix = extractAutonomyMatrixSection(markerBlock);

    let effectiveBlock = markerBlock;
    if (existingMatrix && incomingMatrix && existingMatrix !== incomingMatrix) {
      effectiveBlock = markerBlock.replace(incomingMatrix, existingMatrix);
    }

    const nextContent =
      existingContent.slice(0, startIdx) +
      effectiveBlock +
      existingContent.slice(endIdx + OCTO_MARKER_END.length);
    return {
      changed: nextContent !== existingContent,
      content: nextContent,
    };
  }

  if (alreadyPresentCheck(existingContent)) {
    return {
      changed: false,
      content: existingContent,
    };
  }

  const trimmed = existingContent.trimEnd();
  const nextContent =
    trimmed.length === 0 ? `${markerBlock}\n` : `${trimmed}\n\n${markerBlock}\n`;

  return {
    changed: nextContent !== existingContent,
    content: nextContent,
  };
}

function mergeRolesOrdered(
  preset: PresetName,
  existingRoles: readonly string[],
  customRoles: readonly string[] = [],
): string[] {
  const targetPresetRoles = [...PRESET_ROLES[preset]];
  const union = new Set<string>([...targetPresetRoles, ...existingRoles, ...customRoles]);

  const ordered: string[] = [];
  for (const builtIn of ALL_ROLES) {
    if (union.has(builtIn)) {
      ordered.push(builtIn);
      union.delete(builtIn);
    }
  }
  for (const role of [...existingRoles, ...customRoles]) {
    if (union.has(role)) {
      ordered.push(role);
      union.delete(role);
    }
  }
  return ordered;
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

export async function scaffoldProject(options: ScaffoldOptions): Promise<ScaffoldResult> {
  const dryRun = Boolean(options.dryRun);
  const merge = Boolean(options.merge);
  const upgrade = Boolean(options.upgrade);
  const pruneRoles = Boolean(options.pruneRoles);
  const builtInSet = new Set<string>(ALL_ROLES);

  let existingConfig: OctoConfig | null = null;
  if (!options.force) {
    try {
      existingConfig = await loadConfig(options.cwd);
    } catch {
      existingConfig = null;
    }
  }

  const effectivePreset: PresetName =
    existingConfig && !options.explicitPreset ? existingConfig.preset : options.preset;
  const effectiveProjectName =
    existingConfig && !options.explicitName
      ? existingConfig.project_name
      : options.projectName;
  const effectiveVerifyCommands =
    existingConfig && !options.explicitVerify && existingConfig.verification.commands.length > 0
      ? existingConfig.verification.commands
      : options.verificationCommands;
  const effectiveDefaultTool: ToolName | undefined = options.explicitTool
    ? options.defaultTool
    : (existingConfig?.default_tool ?? options.defaultTool);

  const customTemplatesDir = options.templatesDir?.trim() || null;
  const customRoles = customTemplatesDir
    ? await discoverCustomRoles(customTemplatesDir)
    : [];

  const targetPresetSet = new Set<string>(PRESET_ROLES[effectivePreset]);
  const diskRoleNames = await listDiskRoleNames(options.cwd);
  const existingRoleNames = existingConfig?.roles ?? [];

  const excessBuiltInSet = new Set<string>();
  for (const role of [...existingRoleNames, ...diskRoleNames]) {
    if (builtInSet.has(role) && !targetPresetSet.has(role)) {
      excessBuiltInSet.add(role);
    }
  }
  const excessBuiltInRoles = ALL_ROLES.filter((role) => excessBuiltInSet.has(role));

  const willPrune = pruneRoles && upgrade && !options.force;
  if (willPrune && excessBuiltInRoles.length > 0) {
    const pruneBlockers = await findPruneRoleBlockers(options.cwd, excessBuiltInRoles);
    if (pruneBlockers.length > 0) {
      return {
        created: [],
        merged: [],
        updated: [],
        overwritten: [],
        skipped: [],
        pruned: [],
        prunedRoleNames: [],
        extraBuiltInRoles: excessBuiltInRoles,
        pruneBlockers,
        roles: existingRoleNames.length > 0 ? [...existingRoleNames] : [...PRESET_ROLES[effectivePreset]],
        templatesDir: customTemplatesDir,
        overriddenTemplates: [],
        customRoles,
      };
    }
  }

  const retainedExistingRoles = willPrune
    ? existingRoleNames.filter((role) => !excessBuiltInSet.has(role))
    : existingRoleNames;

  const roles = existingConfig
    ? mergeRolesOrdered(effectivePreset, retainedExistingRoles, customRoles)
    : mergeRolesOrdered(effectivePreset, [], customRoles);

  const vars = buildTemplateVars({
    projectName: effectiveProjectName,
    preset: effectivePreset,
    roles,
    verificationCommands: effectiveVerifyCommands,
    defaultTool: effectiveDefaultTool,
  });

  const markdownVars: Record<string, string> = {
    ...vars,
    PROJECT_NAME: effectiveProjectName,
  };

  const builtInActiveRoles = roles.filter((role) => builtInSet.has(role));

  const entries: TemplateFileEntry[] = [
    { source: 'root/AGENTS.md', target: 'AGENTS.md', render: true, protocolManaged: false },
    { source: 'root/CLAUDE.md', target: 'CLAUDE.md', render: true, protocolManaged: false },
    { source: 'root/BRIEF.md', target: 'BRIEF.md', render: true, protocolManaged: false },
    { source: 'root/DESIGN.md', target: 'DESIGN.md', render: true, protocolManaged: false },
    { source: 'root/ARCHITECTURE.md', target: 'ARCHITECTURE.md', render: true, protocolManaged: false },
    { source: 'config.yaml', target: '.ai/config.yaml', render: true, protocolManaged: false },
    { source: 'ai-gitignore', target: '.ai/.gitignore', render: false, protocolManaged: true },
    { source: 'memory/core.md', target: '.ai/memory/core.md', render: true, protocolManaged: false },
    {
      source: 'memory/active-state.md',
      target: '.ai/memory/active-state.md',
      render: true,
      protocolManaged: false,
    },
    {
      source: 'contracts/task-template.md',
      target: '.ai/contracts/task-template.md',
      render: false,
      protocolManaged: true,
    },
    {
      source: 'contracts/issue-template.md',
      target: '.ai/contracts/issue-template.md',
      render: false,
      protocolManaged: true,
    },
    {
      source: 'contracts/adr-template.md',
      target: '.ai/contracts/adr-template.md',
      render: false,
      protocolManaged: true,
    },
    ...builtInActiveRoles.map((role) => ({
      source: `roles/${role}.md`,
      target: `.ai/roles/${role}.md`,
      render: false,
      protocolManaged: true,
    })),
    ...customRoles.map((role) => ({
      source: `roles/${role}.md`,
      target: `.ai/roles/${role}.md`,
      render: false,
      protocolManaged: true,
    })),
  ];

  const created: string[] = [];
  const merged: string[] = [];
  const updated: string[] = [];
  const overwritten: string[] = [];
  const skipped: string[] = [];
  const pruned: string[] = [];
  const prunedRoleNames: string[] = [];
  const overriddenTemplates: string[] = [];

  for (const entry of entries) {
    const targetPath = path.join(options.cwd, entry.target);
    const exists = await fileExists(targetPath);

    // Special handling for existing .ai/config.yaml when not forcing a full overwrite:
    // keep custom settings (default_tool, memory) while syncing upgraded preset/roles/verify.
    if (exists && !options.force && entry.target === '.ai/config.yaml' && existingConfig) {
      const configChanged =
        existingConfig.preset !== effectivePreset ||
        existingConfig.project_name !== effectiveProjectName ||
        existingConfig.default_tool !== effectiveDefaultTool ||
        !arraysEqual(existingConfig.roles, roles) ||
        !arraysEqual(existingConfig.verification.commands, effectiveVerifyCommands);

      if (configChanged) {
        const nextConfig: OctoConfig = {
          ...existingConfig,
          project_name: effectiveProjectName,
          preset: effectivePreset,
          roles,
          verification: {
            commands: effectiveVerifyCommands,
          },
        };
        if (effectiveDefaultTool) {
          nextConfig.default_tool = effectiveDefaultTool;
        } else {
          delete nextConfig.default_tool;
        }
        if (!dryRun) {
          await mkdir(path.dirname(targetPath), { recursive: true });
          await writeFile(targetPath, stringify(nextConfig), 'utf8');
        }
        updated.push(entry.target);
      } else {
        skipped.push(entry.target);
      }
      continue;
    }

    // Safe marker-block merge for existing AGENTS.md and CLAUDE.md (explicit --merge only)
    if (
      exists &&
      !options.force &&
      merge &&
      (entry.target === 'AGENTS.md' || entry.target === 'CLAUDE.md')
    ) {
      const existingRaw = await readFile(targetPath, 'utf8');
      const markerBlock =
        entry.target === 'AGENTS.md'
          ? buildAgentsMergeBlock(markdownVars)
          : buildClaudeMergeBlock();
      const alreadyPresentCheck =
        entry.target === 'AGENTS.md'
          ? (c: string) => hasOctoGovernanceInAgentsMd(c)
          : (c: string) => /\.ai\/memory\/active-state\.md/i.test(c);

      const mergeOutcome = mergeMarkerBlock(existingRaw, markerBlock, alreadyPresentCheck);
      if (mergeOutcome.changed) {
        if (!dryRun) {
          await writeFile(targetPath, mergeOutcome.content, 'utf8');
        }
        merged.push(entry.target);
      } else {
        skipped.push(entry.target);
      }
      continue;
    }

    const overridePath = customTemplatesDir
      ? path.join(customTemplatesDir, entry.source)
      : null;
    const useOverride = overridePath !== null && (await fileExists(overridePath));
    const sourcePath = useOverride ? overridePath : path.join(TEMPLATES_DIR, entry.source);
    if (useOverride) {
      overriddenTemplates.push(entry.target);
    }
    const raw = await readFile(sourcePath, 'utf8');
    const content = entry.render
      ? renderTemplate(raw, entry.target.endsWith('.yaml') ? vars : markdownVars)
      : raw;

    // Safe protocol-template sync (--upgrade) for built-in roles, contracts, and .ai/.gitignore
    if (exists && !options.force && upgrade && entry.protocolManaged) {
      const currentRaw = await readFile(targetPath, 'utf8');
      if (currentRaw !== content) {
        if (!dryRun) {
          await mkdir(path.dirname(targetPath), { recursive: true });
          await writeFile(targetPath, content, 'utf8');
        }
        updated.push(entry.target);
      } else {
        skipped.push(entry.target);
      }
      continue;
    }

    if (exists && !options.force) {
      skipped.push(entry.target);
      continue;
    }

    if (!dryRun) {
      await mkdir(path.dirname(targetPath), { recursive: true });
      await writeFile(targetPath, content, 'utf8');
    }

    if (exists) {
      overwritten.push(entry.target);
    } else {
      created.push(entry.target);
    }
  }

  const gitkeepTargets = [
    '.ai/handoff/.gitkeep',
    '.ai/issues/.gitkeep',
    '.ai/adr/.gitkeep',
    '.ai/memory/archive/.gitkeep',
  ];

  for (const relTarget of gitkeepTargets) {
    const targetPath = path.join(options.cwd, relTarget);
    const exists = await fileExists(targetPath);

    if (exists) {
      continue;
    }

    if (!dryRun) {
      await mkdir(path.dirname(targetPath), { recursive: true });
      await writeFile(targetPath, '', 'utf8');
    }
    created.push(relTarget);
  }

  if (willPrune && excessBuiltInRoles.length > 0) {
    for (const role of excessBuiltInRoles) {
      const relTarget = path.posix.join('.ai', 'roles', `${role}.md`);
      const fullTarget = path.join(options.cwd, relTarget);
      if (!(await fileExists(fullTarget))) {
        continue;
      }
      if (!dryRun) {
        await unlink(fullTarget);
      }
      pruned.push(relTarget);
      prunedRoleNames.push(role);
    }
  }

  return {
    created,
    merged,
    updated,
    overwritten,
    skipped,
    pruned,
    prunedRoleNames,
    extraBuiltInRoles: willPrune ? [] : excessBuiltInRoles,
    pruneBlockers: [],
    roles,
    templatesDir: customTemplatesDir,
    overriddenTemplates,
    customRoles,
  };
}
