import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const serverEntry = path.join(root, 'dist', 'server.mjs');
const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctx-monitor-test-'));

const transport = new StdioClientTransport({
  command: process.execPath,
  args: [serverEntry, `--data-dir=${tempDataDir}`],
});

const client = new Client({ name: 'context-monitor-test', version: '1.0.0' });

try {
  await client.connect(transport);

  // 1. Verify tools and MCP App metadata
  const toolsRes = await client.listTools();
  const byName = new Map(toolsRes.tools.map((t) => [t.name, t]));
  assert.ok(byName.has('open_context_monitor'), 'open_context_monitor tool missing');
  assert.ok(byName.has('get_context_snapshot'), 'get_context_snapshot tool missing');
  assert.ok(byName.has('update_monitor_settings'), 'update_monitor_settings tool missing');

  const openMeta = byName.get('open_context_monitor')._meta;
  assert.equal(openMeta?.ui?.resourceUri, 'ui://context-monitor/app.html');
  assert.equal(openMeta?.['com.google.antigravity/ui']?.entrypoints?.[0]?.type, 'aux_pane');
  assert.deepEqual(byName.get('get_context_snapshot')._meta?.ui?.visibility, ['app']);
  assert.deepEqual(byName.get('update_monitor_settings')._meta?.ui?.visibility, ['app']);

  // 2. Verify UI resource
  const resList = await client.listResources();
  const uiRes = resList.resources.find((r) => r.uri === 'ui://context-monitor/app.html');
  assert.ok(uiRes, 'UI resource not listed');
  assert.equal(uiRes.mimeType, 'text/html;profile=mcp-app');

  const readRes = await client.readResource({ uri: 'ui://context-monitor/app.html' });
  const html = readRes.contents?.[0]?.text ?? '';
  assert.ok(html.length > 5_000, 'HTML bundle unexpectedly small');
  assert.ok(html.length < 10 * 1024 * 1024, 'HTML bundle exceeds 10 MiB limit');
  assert.ok(!html.includes('/*__INLINE_CSS__*/'), 'Unreplaced CSS placeholder');
  assert.ok(!html.includes('/*__INLINE_JS__*/'), 'Unreplaced JS placeholder');
  assert.equal(readRes.contents?.[0]?.mimeType, 'text/html;profile=mcp-app');

  // 3. Verify entrypoint call with empty arguments {}
  const openRes = await client.callTool({ name: 'open_context_monitor', arguments: {} });
  assert.ok(!openRes.isError, 'open_context_monitor returned error');
  assert.ok(openRes.structuredContent, 'structuredContent missing');
  const snap = openRes.structuredContent;
  assert.ok(Array.isArray(snap.conversations), 'conversations should be an array');
  console.log('Active conversation detected:', snap.active?.title, '| Usage:', snap.active?.current?.usagePct + '%', '| Tokens:', snap.active?.current?.totalContextTokens);

  // 4. Verify app-only settings persistence
  const updateRes = await client.callTool({
    name: 'update_monitor_settings',
    arguments: { contextWindowOverride: 200000, pollIntervalMs: 5000 },
  });
  assert.ok(!updateRes.isError, 'update_monitor_settings returned error');
  assert.equal(updateRes.structuredContent?.settings?.contextWindowOverride, 200000);
  assert.equal(updateRes.structuredContent?.settings?.pollIntervalMs, 5000);
  assert.ok(fs.existsSync(path.join(tempDataDir, 'settings.json')), 'settings.json was not written');

  console.log('ALL TESTS PASSED');
} finally {
  await client.close();
  fs.rmSync(tempDataDir, { recursive: true, force: true });
}
