import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const distDir = path.join(root, 'dist');
const srcTemplates = path.join(root, 'src', 'templates');
const distTemplates = path.join(distDir, 'templates');
const distEntry = path.join(distDir, 'index.js');
const binEntry = path.join(root, 'bin', 'octo.mjs');

rmSync(distDir, { recursive: true, force: true });

const isWindows = process.platform === 'win32';
const localTsc = path.join(
  root,
  'node_modules',
  '.bin',
  isWindows ? 'tsc.cmd' : 'tsc',
);

const tscCommand = existsSync(localTsc) ? localTsc : isWindows ? 'npx.cmd' : 'npx';
const tscArgs = existsSync(localTsc)
  ? ['-p', 'tsconfig.build.json']
  : ['tsc', '-p', 'tsconfig.build.json'];

const result = spawnSync(tscCommand, tscArgs, {
  cwd: root,
  stdio: 'inherit',
  shell: isWindows,
});

if (result.error) {
  console.error(`[octo build] Failed to run TypeScript compiler: ${result.error.message}`);
  process.exit(1);
}

if ((result.status ?? 1) !== 0) {
  process.exit(result.status ?? 1);
}

cpSync(srcTemplates, distTemplates, { recursive: true });

if (existsSync(distEntry)) {
  const raw = readFileSync(distEntry, 'utf8');
  const updated = raw.replace(/^#!\/usr\/bin\/env bun\r?\n/, '#!/usr/bin/env node\n');
  if (updated !== raw) {
    writeFileSync(distEntry, updated, 'utf8');
  }
  if (!isWindows) {
    chmodSync(distEntry, 0o755);
  }
}

if (!isWindows && existsSync(binEntry)) {
  chmodSync(binEntry, 0o755);
}

console.error('[octo build] Built dist/ (ESM JS + templates) successfully.');
