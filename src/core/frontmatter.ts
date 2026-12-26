import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import matter from 'gray-matter';
import { getAiDir } from './config.ts';

export const TASK_STATUSES = [
  'todo',
  'in_progress',
  'review',
  'blocked',
  'hitl_required',
  'done',
] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const PRIORITIES = ['low', 'medium', 'high', 'critical'] as const;
export type Priority = (typeof PRIORITIES)[number];

export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export type IssueSeverity = (typeof SEVERITIES)[number];

export interface BaseFrontmatterItem {
  id: string;
  title: string;
  owner: string;
  created_by: string;
  status: string;
  priority: Priority;
  depends_on: string[];
  updated_at: string;
  fileName: string;
  relativePath: string;
}

export interface TaskItem extends BaseFrontmatterItem {
  status: TaskStatus;
}

export interface IssueItem extends BaseFrontmatterItem {
  severity: IssueSeverity;
}

export interface ScanResult<T> {
  items: T[];
  warnings: string[];
}

export interface TaskFileMatch {
  relativePath: string;
  fullPath: string;
}

const CLOSED_ISSUE_STATUSES = new Set(['done', 'closed', 'resolved', 'wontfix']);

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

function normalizeTimestamp(value: unknown): string {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString();
  }
  if (typeof value === 'string') {
    return value.trim();
  }
  if (value === null || value === undefined) {
    return '';
  }
  return String(value);
}

function normalizeStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.map((item) => String(item).trim()).filter((item) => item.length > 0);
}

function normalizeString(value: unknown, fallback: string): string {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  return fallback;
}

function isTaskStatus(value: string): value is TaskStatus {
  return (TASK_STATUSES as readonly string[]).includes(value);
}

function isPriority(value: string): value is Priority {
  return (PRIORITIES as readonly string[]).includes(value);
}

function isSeverity(value: string): value is IssueSeverity {
  return (SEVERITIES as readonly string[]).includes(value);
}

async function listMarkdownFiles(dirPath: string): Promise<string[]> {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.md'))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
  } catch (error) {
    if (isEnoent(error)) {
      return [];
    }
    throw error;
  }
}

export async function scanHandoffTasks(cwd: string = process.cwd()): Promise<ScanResult<TaskItem>> {
  const dirPath = path.join(getAiDir(cwd), 'handoff');
  const files = await listMarkdownFiles(dirPath);
  const items: TaskItem[] = [];
  const warnings: string[] = [];

  for (const fileName of files) {
    const fullPath = path.join(dirPath, fileName);
    const relativePath = path.posix.join('.ai', 'handoff', fileName);

    try {
      const raw = await readFile(fullPath, 'utf8');
      const parsed = matter(raw);
      const data = parsed.data as Record<string, unknown>;

      const fallbackId = path.basename(fileName, '.md');
      const id = normalizeString(data.id, fallbackId);
      const statusRaw = normalizeString(data.status, 'todo').toLowerCase();
      const status: TaskStatus = isTaskStatus(statusRaw) ? statusRaw : 'todo';
      if (!isTaskStatus(statusRaw)) {
        warnings.push(`${relativePath}: unknown status "${statusRaw}", defaulting to "todo"`);
      }

      const priorityRaw = normalizeString(data.priority, 'medium').toLowerCase();
      const priority: Priority = isPriority(priorityRaw) ? priorityRaw : 'medium';
      if (!isPriority(priorityRaw)) {
        warnings.push(`${relativePath}: unknown priority "${priorityRaw}", defaulting to "medium"`);
      }

      items.push({
        id,
        title: normalizeString(data.title, fallbackId),
        owner: normalizeString(data.owner, 'unassigned'),
        created_by: normalizeString(data.created_by, 'unknown'),
        status,
        priority,
        depends_on: normalizeStringArray(data.depends_on),
        updated_at: normalizeTimestamp(data.updated_at),
        fileName,
        relativePath,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`${relativePath}: failed to parse frontmatter (${message})`);
    }
  }

  items.sort((a, b) => a.id.localeCompare(b.id));
  return { items, warnings };
}

export async function scanIssues(cwd: string = process.cwd()): Promise<ScanResult<IssueItem>> {
  const dirPath = path.join(getAiDir(cwd), 'issues');
  const files = await listMarkdownFiles(dirPath);
  const items: IssueItem[] = [];
  const warnings: string[] = [];

  for (const fileName of files) {
    const fullPath = path.join(dirPath, fileName);
    const relativePath = path.posix.join('.ai', 'issues', fileName);

    try {
      const raw = await readFile(fullPath, 'utf8');
      const parsed = matter(raw);
      const data = parsed.data as Record<string, unknown>;

      const fallbackId = path.basename(fileName, '.md');
      const id = normalizeString(data.id, fallbackId);
      const status = normalizeString(data.status, 'open').toLowerCase();

      const priorityRaw = normalizeString(data.priority, 'medium').toLowerCase();
      const priority: Priority = isPriority(priorityRaw) ? priorityRaw : 'medium';
      if (!isPriority(priorityRaw)) {
        warnings.push(`${relativePath}: unknown priority "${priorityRaw}", defaulting to "medium"`);
      }

      const severityRaw = normalizeString(data.severity, priority).toLowerCase();
      const severity: IssueSeverity = isSeverity(severityRaw) ? severityRaw : 'medium';
      if (!isSeverity(severityRaw)) {
        warnings.push(`${relativePath}: unknown severity "${severityRaw}", defaulting to "medium"`);
      }

      items.push({
        id,
        title: normalizeString(data.title, fallbackId),
        owner: normalizeString(data.owner, 'unassigned'),
        created_by: normalizeString(data.created_by, 'unknown'),
        status,
        priority,
        severity,
        depends_on: normalizeStringArray(data.depends_on),
        updated_at: normalizeTimestamp(data.updated_at),
        fileName,
        relativePath,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      warnings.push(`${relativePath}: failed to parse frontmatter (${message})`);
    }
  }

  items.sort((a, b) => a.id.localeCompare(b.id));
  return { items, warnings };
}

export function isOpenIssue(issue: IssueItem): boolean {
  return !CLOSED_ISSUE_STATUSES.has(issue.status.toLowerCase());
}

export function isSafeIdentifier(value: string): boolean {
  if (value.length === 0) {
    return false;
  }
  return !value.includes('..') && !value.includes('/') && !value.includes('\\');
}

export async function listHandoffFiles(cwd: string = process.cwd()): Promise<string[]> {
  return listMarkdownFiles(path.join(getAiDir(cwd), 'handoff'));
}

export async function findTaskFile(
  taskId: string,
  cwd: string = process.cwd(),
): Promise<TaskFileMatch | null> {
  const trimmed = taskId.trim();
  if (!isSafeIdentifier(trimmed)) {
    throw new Error(`Invalid task identifier "${taskId}". Must not contain path separators or "..".`);
  }

  const dirPath = path.join(getAiDir(cwd), 'handoff');
  const files = await listMarkdownFiles(dirPath);
  if (files.length === 0) {
    return null;
  }

  const lower = trimmed.toLowerCase();
  const candidates = lower.endsWith('.md') ? [lower] : [`${lower}.md`, lower];

  const exactMatch = files.find((file) => candidates.includes(file.toLowerCase()));
  if (exactMatch) {
    return {
      relativePath: path.posix.join('.ai', 'handoff', exactMatch),
      fullPath: path.join(dirPath, exactMatch),
    };
  }

  for (const file of files) {
    const fullPath = path.join(dirPath, file);
    try {
      const raw = await readFile(fullPath, 'utf8');
      const parsed = matter(raw);
      const id = typeof parsed.data.id === 'string' ? parsed.data.id.trim().toLowerCase() : '';
      if (id === lower) {
        return {
          relativePath: path.posix.join('.ai', 'handoff', file),
          fullPath,
        };
      }
    } catch {
      // Ignore unreadable files while searching by frontmatter id.
    }
  }

  return null;
}
