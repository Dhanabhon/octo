import { access, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import { getAiDir } from '../core/config.ts';
import {
  isSafeIdentifier,
  PRIORITIES,
  SEVERITIES,
  type IssueSeverity,
  type Priority,
} from '../core/frontmatter.ts';

export const NEW_ITEM_KINDS = ['task', 'issue', 'adr'] as const;
export type NewItemKind = (typeof NEW_ITEM_KINDS)[number];

export interface NewCommandOptions {
  title?: string;
  owner?: string;
  createdBy?: string;
  priority?: string;
  severity?: string;
  dependsOn?: string;
  dryRun?: boolean;
  cwd?: string;
}

export interface NewItemResult {
  kind: NewItemKind;
  id: string;
  relativePath: string;
  content: string;
  written: boolean;
}

interface KindMeta {
  prefix: 'TASK' | 'ISSUE' | 'ADR';
  subdir: 'handoff' | 'issues' | 'adr';
  defaultTitle: string;
}

const KIND_META: Record<NewItemKind, KindMeta> = {
  task: {
    prefix: 'TASK',
    subdir: 'handoff',
    defaultTitle: 'Describe the task goal',
  },
  issue: {
    prefix: 'ISSUE',
    subdir: 'issues',
    defaultTitle: 'Describe the issue',
  },
  adr: {
    prefix: 'ADR',
    subdir: 'adr',
    defaultTitle: 'Short decision title',
  },
};

function isNewItemKind(value: string): value is NewItemKind {
  return (NEW_ITEM_KINDS as readonly string[]).includes(value);
}

function isPriority(value: string): value is Priority {
  return (PRIORITIES as readonly string[]).includes(value);
}

function isSeverity(value: string): value is IssueSeverity {
  return (SEVERITIES as readonly string[]).includes(value);
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

function escapeYamlDoubleQuoted(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function parseDependsOnList(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  return raw
    .split(/[\s,]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
    .map((part) => (/^\d+$/.test(part) ? `TASK-${part.padStart(3, '0')}` : part));
}

async function resolveNextId(dirPath: string, prefix: string): Promise<string> {
  let maxNumber = 0;
  const pattern = new RegExp(`^${prefix}-(\\d+)$`, 'i');

  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.md')) {
        continue;
      }
      const stem = path.basename(entry.name, '.md');
      const nameMatch = stem.match(pattern);
      if (nameMatch?.[1]) {
        const parsed = Number.parseInt(nameMatch[1], 10);
        if (Number.isFinite(parsed) && parsed > maxNumber) {
          maxNumber = parsed;
        }
      }

      try {
        const raw = await readFile(path.join(dirPath, entry.name), 'utf8');
        const fm = matter(raw);
        if (typeof fm.data.id === 'string') {
          const idMatch = fm.data.id.trim().match(pattern);
          if (idMatch?.[1]) {
            const parsed = Number.parseInt(idMatch[1], 10);
            if (Number.isFinite(parsed) && parsed > maxNumber) {
              maxNumber = parsed;
            }
          }
        }
      } catch {
        // Ignore unreadable markdown files when scanning numbers.
      }
    }
  } catch {
    // Directory may not exist yet; start at 001.
  }

  const next = maxNumber + 1;
  const digits = String(next).padStart(3, '0');
  return `${prefix}-${digits}`;
}

async function resolveDefaultAdrOwner(cwd: string): Promise<string> {
  const architectRole = path.join(getAiDir(cwd), 'roles', 'architect.md');
  if (await pathExists(architectRole)) {
    return 'architect';
  }
  return 'orchestrator';
}

function buildTaskContent(params: {
  id: string;
  title: string;
  owner: string;
  createdBy: string;
  priority: Priority;
  dependsOn: string[];
  nowIso: string;
}): string {
  const numSuffix = params.id.replace(/^TASK-/i, '');
  const depsInline =
    params.dependsOn.length > 0 ? `[${params.dependsOn.join(', ')}]` : '[]';

  return [
    '---',
    `id: ${params.id}`,
    `title: "${escapeYamlDoubleQuoted(params.title)}"`,
    `owner: ${params.owner}`,
    `created_by: ${params.createdBy}`,
    'status: todo',
    `priority: ${params.priority}`,
    `depends_on: ${depsInline}`,
    `updated_at: ${params.nowIso}`,
    '---',
    '',
    '## Context',
    'Why this task exists and what area of the codebase it affects.',
    '',
    '## Acceptance Criteria',
    '- [ ] Criterion 1',
    '- [ ] Criterion 2',
    '',
    '## Verification',
    `- Commands run, exit codes, and pass/fail counts (save verbose raw logs to \`.ai/handoff/verification-${numSuffix}.txt\`, not inline).`,
    '',
    '## Handoff Notes',
    '- Concise summary of changes (<150 lines), open questions, risks, and next owner.',
    '',
  ].join('\n');
}

function buildIssueContent(params: {
  id: string;
  title: string;
  owner: string;
  createdBy: string;
  priority: Priority;
  severity: IssueSeverity;
  dependsOn: string[];
  nowIso: string;
}): string {
  const depsInline =
    params.dependsOn.length > 0 ? `[${params.dependsOn.join(', ')}]` : '[]';

  return [
    '---',
    `id: ${params.id}`,
    `title: "${escapeYamlDoubleQuoted(params.title)}"`,
    `owner: ${params.owner}`,
    `created_by: ${params.createdBy}`,
    'status: open',
    `severity: ${params.severity}`,
    `priority: ${params.priority}`,
    `depends_on: ${depsInline}`,
    `updated_at: ${params.nowIso}`,
    '---',
    '',
    '## Summary',
    'Concise description of the defect, edge case, or security finding.',
    '',
    '## Reproduction Steps',
    '1. Step 1',
    '2. Step 2',
    '',
    '## Expected vs Actual',
    '- **Expected:** ...',
    '- **Actual:** ...',
    '',
    '## Suggested Fix',
    '- Minimal, concrete remediation guidance.',
    '',
  ].join('\n');
}

function buildAdrContent(params: {
  id: string;
  title: string;
  owner: string;
  dateOnly: string;
}): string {
  return [
    '---',
    `id: ${params.id}`,
    `title: "${escapeYamlDoubleQuoted(params.title)}"`,
    'status: proposed',
    `date: ${params.dateOnly}`,
    'owners:',
    `  - ${params.owner}`,
    '---',
    '',
    '## Context',
    'What problem or constraint forces a decision now?',
    '',
    '## Decision',
    'What exact approach are we adopting?',
    '',
    '## Alternatives Considered',
    '- **Option A:** Why chosen or rejected.',
    '- **Option B:** Why chosen or rejected.',
    '',
    '## Consequences',
    '- Positive trade-offs.',
    '- Costs, risks, or follow-up work.',
    '',
  ].join('\n');
}

export async function runNewCommand(
  kindInput: string,
  positionalTitle: string | undefined,
  options: NewCommandOptions = {},
): Promise<NewItemResult | null> {
  const cwd = options.cwd ?? process.cwd();
  const normalizedKind = kindInput.trim().toLowerCase();

  if (!isNewItemKind(normalizedKind)) {
    console.error(
      `Invalid item kind "${kindInput}". Expected one of: ${NEW_ITEM_KINDS.join(', ')}.`,
    );
    process.exitCode = 1;
    return null;
  }

  const aiDir = getAiDir(cwd);
  if (!(await pathExists(aiDir))) {
    console.error('No .ai/ directory found in current directory. Run `octo init` first.');
    process.exitCode = 1;
    return null;
  }

  const priorityRaw = (options.priority ?? 'medium').trim().toLowerCase();
  if (!isPriority(priorityRaw)) {
    console.error(
      `Invalid --priority "${options.priority}". Expected one of: ${PRIORITIES.join(', ')}.`,
    );
    process.exitCode = 1;
    return null;
  }

  const severityRaw = (options.severity ?? priorityRaw).trim().toLowerCase();
  if (!isSeverity(severityRaw)) {
    console.error(
      `Invalid --severity "${options.severity}". Expected one of: ${SEVERITIES.join(', ')}.`,
    );
    process.exitCode = 1;
    return null;
  }

  const defaultOwner =
    normalizedKind === 'adr' ? await resolveDefaultAdrOwner(cwd) : 'coder';
  const owner = (options.owner ?? defaultOwner).trim();
  if (!isSafeIdentifier(owner)) {
    console.error(`Invalid --owner "${options.owner}".`);
    process.exitCode = 1;
    return null;
  }

  const createdBy = (options.createdBy ?? 'human').trim();
  if (!isSafeIdentifier(createdBy)) {
    console.error(`Invalid --created-by "${options.createdBy}".`);
    process.exitCode = 1;
    return null;
  }

  const meta = KIND_META[normalizedKind];
  const targetDir = path.join(aiDir, meta.subdir);
  const id = await resolveNextId(targetDir, meta.prefix);
  const fileName = `${id}.md`;
  const relativePath = path.posix.join('.ai', meta.subdir, fileName);
  const fullPath = path.join(targetDir, fileName);

  if (await pathExists(fullPath)) {
    console.error(`Refusing to overwrite existing file: ${relativePath}`);
    process.exitCode = 1;
    return null;
  }

  const titleText =
    options.title?.trim() || positionalTitle?.trim() || meta.defaultTitle;
  const dependsOn = parseDependsOnList(options.dependsOn);
  const now = new Date();
  const nowIso = now.toISOString();
  const dateOnly = nowIso.slice(0, 10);

  let content: string;
  if (normalizedKind === 'task') {
    content = buildTaskContent({
      id,
      title: titleText,
      owner,
      createdBy,
      priority: priorityRaw,
      dependsOn,
      nowIso,
    });
  } else if (normalizedKind === 'issue') {
    content = buildIssueContent({
      id,
      title: titleText,
      owner,
      createdBy,
      priority: priorityRaw,
      severity: severityRaw,
      dependsOn,
      nowIso,
    });
  } else {
    content = buildAdrContent({
      id,
      title: titleText,
      owner,
      dateOnly,
    });
  }

  if (options.dryRun) {
    console.log(`Dry-run: would create ${relativePath}`);
    console.log('');
    console.log(content);
    return {
      kind: normalizedKind,
      id,
      relativePath,
      content,
      written: false,
    };
  }

  await mkdir(targetDir, { recursive: true });
  await writeFile(fullPath, content, 'utf8');
  console.log(`Created ${relativePath} (${id}: ${titleText})`);

  return {
    kind: normalizedKind,
    id,
    relativePath,
    content,
    written: true,
  };
}
