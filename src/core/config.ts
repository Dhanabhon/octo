import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parse, stringify } from 'yaml';

export const PRESETS = ['solo', 'standard', 'full'] as const;
export type PresetName = (typeof PRESETS)[number];

export const TOOLS = ['antigravity', 'claude', 'codex'] as const;
export type ToolName = (typeof TOOLS)[number];

export const ALL_ROLES = [
  'orchestrator',
  'coder',
  'ux-ui',
  'qa-edge-tester',
  'security-redteam',
  'code-reviewer',
  'architect',
  'devops',
  'advisor',
] as const;
export type RoleName = (typeof ALL_ROLES)[number];

export const PRESET_ROLES: Record<PresetName, readonly RoleName[]> = {
  solo: ['orchestrator', 'coder', 'ux-ui', 'qa-edge-tester'],
  standard: [
    'orchestrator',
    'coder',
    'ux-ui',
    'qa-edge-tester',
    'security-redteam',
    'code-reviewer',
    'advisor',
  ],
  full: [
    'orchestrator',
    'coder',
    'ux-ui',
    'qa-edge-tester',
    'security-redteam',
    'code-reviewer',
    'advisor',
    'architect',
    'devops',
  ],
};

export interface MemoryThresholds {
  max_lines: number;
  max_tokens: number;
}

export const DEFAULT_MEMORY_THRESHOLDS: MemoryThresholds = {
  max_lines: 250,
  max_tokens: 2000,
};

export interface OctoConfig {
  version: string;
  project_name: string;
  preset: PresetName;
  default_tool?: ToolName;
  roles: string[];
  memory: MemoryThresholds;
  verification: {
    commands: string[];
  };
}

export function isValidPreset(value: string): value is PresetName {
  return (PRESETS as readonly string[]).includes(value);
}

export function isValidTool(value: string): value is ToolName {
  return (TOOLS as readonly string[]).includes(value);
}

export function getAiDir(cwd: string = process.cwd()): string {
  return path.join(cwd, '.ai');
}

export function getConfigPath(cwd: string = process.cwd()): string {
  return path.join(getAiDir(cwd), 'config.yaml');
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as NodeJS.ErrnoException).code === 'ENOENT'
  );
}

function toPositiveNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .map((item) => (typeof item === 'string' ? item.trim() : String(item).trim()))
    .filter((item) => item.length > 0);
}

export async function loadConfig(cwd: string = process.cwd()): Promise<OctoConfig | null> {
  const configPath = getConfigPath(cwd);
  let raw: string;

  try {
    raw = await readFile(configPath, 'utf8');
  } catch (error) {
    if (isEnoent(error)) {
      return null;
    }
    throw error;
  }

  const parsed = parse(raw);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error(`Invalid YAML structure in ${configPath}`);
  }

  const data = parsed as Record<string, unknown>;
  const presetRaw = typeof data.preset === 'string' ? data.preset : 'standard';
  const preset: PresetName = isValidPreset(presetRaw) ? presetRaw : 'standard';
  const defaultToolRaw =
    typeof data.default_tool === 'string' ? data.default_tool.trim().toLowerCase() : undefined;
  const defaultTool =
    defaultToolRaw !== undefined && isValidTool(defaultToolRaw) ? defaultToolRaw : undefined;

  const memoryRaw =
    data.memory && typeof data.memory === 'object'
      ? (data.memory as Record<string, unknown>)
      : {};
  const verificationRaw =
    data.verification && typeof data.verification === 'object'
      ? (data.verification as Record<string, unknown>)
      : {};

  const config: OctoConfig = {
    version: typeof data.version === 'string' ? data.version : '0.1',
    project_name:
      typeof data.project_name === 'string' && data.project_name.trim().length > 0
        ? data.project_name.trim()
        : path.basename(cwd),
    preset,
    roles: toStringArray(data.roles),
    memory: {
      max_lines: toPositiveNumber(memoryRaw.max_lines, DEFAULT_MEMORY_THRESHOLDS.max_lines),
      max_tokens: toPositiveNumber(memoryRaw.max_tokens, DEFAULT_MEMORY_THRESHOLDS.max_tokens),
    },
    verification: {
      commands: toStringArray(verificationRaw.commands),
    },
  };

  if (defaultTool !== undefined) {
    config.default_tool = defaultTool;
  }

  return config;
}

export async function saveConfig(
  config: OctoConfig,
  cwd: string = process.cwd(),
): Promise<string> {
  const configPath = getConfigPath(cwd);
  await mkdir(path.dirname(configPath), { recursive: true });
  await writeFile(configPath, stringify(config), 'utf8');
  return configPath;
}
