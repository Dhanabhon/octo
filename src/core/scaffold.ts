import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRESET_ROLES, type PresetName } from './config.ts';

const TEMPLATES_DIR = fileURLToPath(new URL('../templates', import.meta.url));

export interface ScaffoldOptions {
  cwd: string;
  projectName: string;
  preset: PresetName;
  verificationCommands: string[];
  force: boolean;
}

export interface ScaffoldResult {
  created: string[];
  overwritten: string[];
  skipped: string[];
  roles: string[];
}

interface TemplateFileEntry {
  source: string;
  target: string;
  render: boolean;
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

export function buildTemplateVars(options: {
  projectName: string;
  preset: PresetName;
  verificationCommands: string[];
  createdAt?: string;
}): Record<string, string> {
  const roles = PRESET_ROLES[options.preset];
  const commands =
    options.verificationCommands.length > 0
      ? options.verificationCommands
      : ['npm run typecheck && npm test'];

  return {
    PROJECT_NAME: escapeYamlDoubleQuoted(options.projectName),
    PRESET: options.preset,
    VERIFICATION_COMMANDS: commands.map((cmd) => `- \`${cmd}\``).join('\n'),
    VERIFICATION_COMMANDS_YAML: commands
      .map((cmd) => `    - "${escapeYamlDoubleQuoted(cmd)}"`)
      .join('\n'),
    ROLES_LIST: roles.map((role) => `- \`${role}\` — \`.ai/roles/${role}.md\``).join('\n'),
    ROLES_YAML: roles.map((role) => `  - ${role}`).join('\n'),
    CREATED_AT: options.createdAt ?? new Date().toISOString(),
  };
}

export async function scaffoldProject(options: ScaffoldOptions): Promise<ScaffoldResult> {
  const roles = [...PRESET_ROLES[options.preset]];
  const vars = buildTemplateVars({
    projectName: options.projectName,
    preset: options.preset,
    verificationCommands: options.verificationCommands,
  });

  // For markdown prose headers, keep unescaped project name.
  const markdownVars: Record<string, string> = {
    ...vars,
    PROJECT_NAME: options.projectName,
  };

  const entries: TemplateFileEntry[] = [
    { source: 'root/AGENTS.md', target: 'AGENTS.md', render: true },
    { source: 'root/CLAUDE.md', target: 'CLAUDE.md', render: true },
    { source: 'root/BRIEF.md', target: 'BRIEF.md', render: true },
    { source: 'root/DESIGN.md', target: 'DESIGN.md', render: true },
    { source: 'root/ARCHITECTURE.md', target: 'ARCHITECTURE.md', render: true },
    { source: 'config.yaml', target: '.ai/config.yaml', render: true },
    { source: 'ai-gitignore', target: '.ai/.gitignore', render: false },
    { source: 'memory/core.md', target: '.ai/memory/core.md', render: true },
    { source: 'memory/active-state.md', target: '.ai/memory/active-state.md', render: true },
    { source: 'contracts/task-template.md', target: '.ai/contracts/task-template.md', render: false },
    { source: 'contracts/issue-template.md', target: '.ai/contracts/issue-template.md', render: false },
    { source: 'contracts/adr-template.md', target: '.ai/contracts/adr-template.md', render: false },
    ...roles.map((role) => ({
      source: `roles/${role}.md`,
      target: `.ai/roles/${role}.md`,
      render: false,
    })),
  ];

  const created: string[] = [];
  const overwritten: string[] = [];
  const skipped: string[] = [];

  for (const entry of entries) {
    const targetPath = path.join(options.cwd, entry.target);
    const exists = await fileExists(targetPath);

    if (exists && !options.force) {
      skipped.push(entry.target);
      continue;
    }

    const sourcePath = path.join(TEMPLATES_DIR, entry.source);
    const raw = await readFile(sourcePath, 'utf8');
    const content = entry.render
      ? renderTemplate(raw, entry.target.endsWith('.yaml') ? vars : markdownVars)
      : raw;

    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(targetPath, content, 'utf8');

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

    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(targetPath, '', 'utf8');
    created.push(relTarget);
  }

  return { created, overwritten, skipped, roles };
}
