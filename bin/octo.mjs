#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const distEntry = path.join(root, 'dist', 'index.js');
const srcEntry = path.join(root, 'src', 'index.ts');

if (existsSync(distEntry)) {
  await import(pathToFileURL(distEntry).href);
} else if (
  typeof globalThis.Bun === 'undefined' &&
  root.split(path.sep).includes('node_modules')
) {
  const result = spawnSync('bun', [srcEntry, ...process.argv.slice(2)], {
    stdio: 'inherit',
  });
  if (result.error) {
    console.error(
      'octo: prebuilt dist/index.js is missing and Node.js cannot execute TypeScript inside node_modules.',
    );
    console.error('Run `npm run build` inside the octo package or install Bun (https://bun.sh).');
    process.exit(1);
  }
  process.exit(result.status ?? 0);
} else {
  await import(pathToFileURL(srcEntry).href);
}
