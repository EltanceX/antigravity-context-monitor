import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', 'context-monitor');

const filesToCopy = [
  'plugin.json',
  'mcp_config.json',
  'README.md',
  path.join('assets', 'logo.svg'),
  path.join('dist', 'server.mjs'),
  path.join('dist', 'app.html'),
];

for (const rel of filesToCopy) {
  const src = path.join(root, rel);
  if (!fs.existsSync(src)) {
    throw new Error(`Missing build artifact: ${src}. Run "npm run build" first.`);
  }
}

fs.mkdirSync(targetDir, { recursive: true });
for (const rel of filesToCopy) {
  const src = path.join(root, rel);
  const dst = path.join(targetDir, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(src, dst);
}

console.log(`Installed Context Monitor plugin to: ${targetDir}`);
