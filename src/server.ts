import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { SettingsStore } from './settings.js';
import { buildContextSnapshot, formatCompactTokens } from './transcript.js';
import type { ContextSnapshot } from './types.js';

const APP_URI = 'ui://context-monitor/app.html';
const APP_MIME_TYPE = 'text/html;profile=mcp-app';

function parseDataDirArg(argv: string[]): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      return arg.slice('--data-dir='.length);
    }
    if (arg === '--data-dir' && argv[i + 1]) {
      return argv[i + 1];
    }
  }
  return process.env.PLUGIN_DATA || undefined;
}

function readAppHtml(): string {
  const overridePath = process.env.CONTEXT_MONITOR_APP_HTML;
  if (overridePath && fs.existsSync(overridePath)) {
    return fs.readFileSync(overridePath, 'utf8');
  }
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const candidate = path.join(__dirname, 'app.html');
  if (fs.existsSync(candidate)) {
    return fs.readFileSync(candidate, 'utf8');
  }
  throw new Error(`Context Monitor UI bundle not found at ${candidate}`);
}

function formatSummaryText(snapshot: ContextSnapshot): string {
  if (!snapshot.active) {
    return 'Context Monitor opened. No conversation transcripts with token usage were found yet.';
  }
  const { active } = snapshot;
  const { current, totals } = active;
  return [
    `Context Monitor — ${active.title}`,
    `Model: ${active.modelDisplayName} (${active.model})`,
    `Context Usage: ${formatCompactTokens(current.totalContextTokens)} / ${formatCompactTokens(active.contextWindowLimit)} (${current.usagePct.toFixed(1)}%) — ${formatCompactTokens(current.remainingTokens)} remaining`,
    `Breakdown: Cached Input ${formatCompactTokens(current.cacheReadTokens)} (${(current.cacheHitRate * 100).toFixed(1)}% hit) | Fresh Input ${formatCompactTokens(current.inputTokens)} | Output ${formatCompactTokens(current.outputTokens)}`,
    `Session Totals: ${totals.plannerCalls} model calls, ${totals.userTurns} user turns, ${totals.toolCalls} tool calls, peak ${formatCompactTokens(totals.peakContextTokens)}`,
  ].join('\n');
}

async function main(): Promise<void> {
  const dataDir = parseDataDirArg(process.argv.slice(2));
  const settingsStore = new SettingsStore(dataDir);

  const server = new McpServer(
    {
      name: 'context-monitor',
      version: '1.0.0',
    },
    {
      capabilities: {
        resources: {},
        tools: {},
      },
    },
  );

  // Register the self-contained MCP App HTML resource
  server.registerResource(
    'context-monitor-ui',
    APP_URI,
    {
      title: 'Context Monitor Dashboard',
      description: 'Real-time context window usage dashboard UI',
      mimeType: APP_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: APP_MIME_TYPE,
          text: readAppHtml(),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    }),
  );

  // Entrypoint tool: opens in the auxiliary side pane (and callable by model or user)
  server.registerTool(
    'open_context_monitor',
    {
      title: 'Context Monitor',
      description:
        'Open the real-time Context Monitor dashboard in the auxiliary side pane and return current context window usage statistics.',
      inputSchema: {
        conversationId: z
          .string()
          .optional()
          .describe('Optional conversation ID to inspect. Defaults to the currently active conversation.'),
      },
      _meta: {
        ui: {
          resourceUri: APP_URI,
        },
        'com.google.antigravity/ui': {
          entrypoints: [
            {
              type: 'aux_pane',
              title: 'Context Monitor',
            },
          ],
        },
      },
    },
    async (args) => {
      const settings = settingsStore.load();
      const snapshot = await buildContextSnapshot({
        conversationId: args?.conversationId,
        autoFollow: !args?.conversationId,
        settings,
      });
      return {
        content: [{ type: 'text', text: formatSummaryText(snapshot) }],
        structuredContent: snapshot as unknown as Record<string, unknown>,
      };
    },
  );

  // App-only polling tool (hidden from model)
  server.registerTool(
    'get_context_snapshot',
    {
      title: 'Get Context Snapshot',
      description: 'Fetch the latest context window usage snapshot for the dashboard UI.',
      inputSchema: {
        conversationId: z.string().optional(),
        autoFollow: z.boolean().optional(),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      const settings = settingsStore.load();
      const snapshot = await buildContextSnapshot({
        conversationId: args?.conversationId,
        autoFollow: args?.autoFollow ?? true,
        settings,
      });
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: snapshot as unknown as Record<string, unknown>,
      };
    },
  );

  // App-only settings persistence tool (hidden from model)
  server.registerTool(
    'update_monitor_settings',
    {
      title: 'Update Monitor Settings',
      description: 'Persist Context Monitor UI settings (context window limit, poll interval, warning threshold).',
      inputSchema: {
        contextWindowOverride: z.number().nullable().optional(),
        pollIntervalMs: z.number().optional(),
        warningThresholdPct: z.number().optional(),
        conversationId: z.string().optional(),
        autoFollow: z.boolean().optional(),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      const patch: Record<string, unknown> = {};
      if (args.contextWindowOverride !== undefined) {
        patch.contextWindowOverride = args.contextWindowOverride;
      }
      if (args.pollIntervalMs !== undefined) {
        patch.pollIntervalMs = args.pollIntervalMs;
      }
      if (args.warningThresholdPct !== undefined) {
        patch.warningThresholdPct = args.warningThresholdPct;
      }
      const settings = settingsStore.update(patch);
      const snapshot = await buildContextSnapshot({
        conversationId: args.conversationId,
        autoFollow: args.autoFollow ?? true,
        settings,
      });
      return {
        content: [{ type: 'text', text: 'updated' }],
        structuredContent: snapshot as unknown as Record<string, unknown>,
      };
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('[context-monitor] fatal error:', err);
  process.exit(1);
});
