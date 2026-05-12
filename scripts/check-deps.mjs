#!/usr/bin/env node

import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const packageJsonPath = resolve(process.cwd(), 'package.json');

const requiredPackages = [
  'vite',
  'react',
  'react-dom',
  'tailwindcss',
  '@tailwindcss/vite',
  '@vitejs/plugin-react',
];

function readProjectName() {
  try {
    const raw = readFileSync(packageJsonPath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed.name || 'this project';
  } catch {
    return 'this project';
  }
}

const missing = [];

for (const pkg of requiredPackages) {
  try {
    require.resolve(`${pkg}/package.json`);
  } catch {
    missing.push(pkg);
  }
}

if (missing.length === 0) {
  process.exit(0);
}

const projectName = readProjectName();
const lines = [
  '',
  `Dependency check failed for ${projectName}.`,
  'The following required packages are missing from node_modules:',
  ...missing.map((pkg) => `  - ${pkg}`),
  '',
  'Install dependencies and retry:',
  '  npm ci',
  '',
  'If package-lock.json is intentionally out of date, run:',
  '  npm install',
  '',
];

console.error(lines.join('\n'));
process.exit(1);
