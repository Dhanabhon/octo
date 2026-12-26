import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_MEMORY_THRESHOLDS, getAiDir, type MemoryThresholds } from './config.ts';

export interface MemoryHealth {
  exists: boolean;
  filePath: string;
  lines: number;
  chars: number;
  estimatedTokens: number;
  maxLines: number;
  maxTokens: number;
  exceedsLines: boolean;
  exceedsTokens: boolean;
  needsCompaction: boolean;
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

export function countLines(content: string): number {
  if (content.length === 0) {
    return 0;
  }
  const normalized = content.replace(/\r\n/g, '\n');
  const withoutTrailingNewline = normalized.endsWith('\n')
    ? normalized.slice(0, -1)
    : normalized;
  if (withoutTrailingNewline.length === 0) {
    return 0;
  }
  return withoutTrailingNewline.split('\n').length;
}

export function estimateTokens(content: string): number {
  if (content.length === 0) {
    return 0;
  }
  return Math.ceil(content.length / 4);
}

export async function getMemoryHealth(
  cwd: string = process.cwd(),
  thresholds: MemoryThresholds = DEFAULT_MEMORY_THRESHOLDS,
): Promise<MemoryHealth> {
  const filePath = path.join(getAiDir(cwd), 'memory', 'active-state.md');

  let content: string;
  try {
    content = await readFile(filePath, 'utf8');
  } catch (error) {
    if (isEnoent(error)) {
      return {
        exists: false,
        filePath,
        lines: 0,
        chars: 0,
        estimatedTokens: 0,
        maxLines: thresholds.max_lines,
        maxTokens: thresholds.max_tokens,
        exceedsLines: false,
        exceedsTokens: false,
        needsCompaction: false,
      };
    }
    throw error;
  }

  const lines = countLines(content);
  const chars = content.length;
  const estimatedTokens = estimateTokens(content);
  const exceedsLines = lines > thresholds.max_lines;
  const exceedsTokens = estimatedTokens > thresholds.max_tokens;

  return {
    exists: true,
    filePath,
    lines,
    chars,
    estimatedTokens,
    maxLines: thresholds.max_lines,
    maxTokens: thresholds.max_tokens,
    exceedsLines,
    exceedsTokens,
    needsCompaction: exceedsLines || exceedsTokens,
  };
}

export async function getNextArchivePath(cwd: string = process.cwd()): Promise<string> {
  const archiveDir = path.join(getAiDir(cwd), 'memory', 'archive');
  let maxNumber = 0;

  try {
    const entries = await readdir(archiveDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) {
        continue;
      }
      const match = /^milestone-(\d+)\.md$/i.exec(entry.name);
      if (match && match[1]) {
        const value = Number.parseInt(match[1], 10);
        if (Number.isFinite(value) && value > maxNumber) {
          maxNumber = value;
        }
      }
    }
  } catch (error) {
    if (!isEnoent(error)) {
      throw error;
    }
  }

  const next = String(maxNumber + 1).padStart(2, '0');
  return path.posix.join('.ai', 'memory', 'archive', `milestone-${next}.md`);
}
