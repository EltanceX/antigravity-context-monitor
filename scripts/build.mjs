import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const distDir = path.join(root, 'dist');

fs.mkdirSync(distDir, { recursive: true });

// 1. Bundle MCP server to a self-contained Node ESM file
await esbuild.build({
  entryPoints: [path.join(root, 'src', 'server.ts')],
  outfile: path.join(distDir, 'server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  sourcemap: false,
  minify: false,
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
});

// 2. Bundle UI script for browser (single self-contained HTML for strict CSP)
const uiBuild = await esbuild.build({
  entryPoints: [path.join(root, 'src', 'ui', 'app.ts')],
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  minify: true,
});

const jsCode = uiBuild.outputFiles[0].text;
const cssCode = fs.readFileSync(path.join(root, 'src', 'ui', 'styles.css'), 'utf8');
const htmlTemplate = fs.readFileSync(path.join(root, 'src', 'ui', 'index.html'), 'utf8');

// Escape closing script tags defensively when inlining JS into HTML
const safeJs = jsCode.replace(/<\/script>/gi, '<\\/script>');
const finalHtml = htmlTemplate
  .replace('/*__INLINE_CSS__*/', () => cssCode)
  .replace('/*__INLINE_JS__*/', () => safeJs);

fs.writeFileSync(path.join(distDir, 'app.html'), finalHtml, 'utf8');

const serverStat = fs.statSync(path.join(distDir, 'server.mjs'));
const htmlStat = fs.statSync(path.join(distDir, 'app.html'));
console.log(
  `Built dist/server.mjs (${(serverStat.size / 1024).toFixed(1)} KiB) and dist/app.html (${(htmlStat.size / 1024).toFixed(1)} KiB)`,
);
