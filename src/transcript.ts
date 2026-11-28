import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  ActiveConversationDetails,
  ContextSnapshot,
  ConversationSummary,
  LargestJump,
  MonitorSettings,
  StepUsage,
  SurfaceKind,
} from './types.js';

interface RawTranscriptLine {
  step_index?: number;
  source?: string;
  type?: string;
  status?: string;
  created_at?: string;
  content?: string;
  model?: string;
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
  tool_calls?: Array<{ name?: string }>;
}

interface ParsedTranscript {
  id: string;
  surface: SurfaceKind;
  filePath: string;
  mtimeMs: number;
  size: number;
  fallbackTitle: string;
  userTurns: number;
  steps: StepUsage[];
  lastModel: string;
  lastUpdatedAt: string;
  totals: {
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    plannerCalls: number;
    userTurns: number;
    toolCalls: number;
    compactions: number;
    avgCacheHitRate: number;
    peakContextTokens: number;
    largestJump: LargestJump | null;
  };
}

interface LsConversationMeta {
  id: string;
  title?: string;
  summary?: string;
  runState?: string;
  updateTime?: string;
}

const SURFACES: Array<{ kind: SurfaceKind; folder: string }> = [
  { kind: 'antigravity', folder: 'antigravity' },
  { kind: 'antigravity-ide', folder: 'antigravity-ide' },
  { kind: 'antigravity-cli', folder: 'antigravity-cli' },
];

const parseCache = new Map<string, ParsedTranscript>();
let lsMetaCache: { fetchedAt: number; map: Map<string, LsConversationMeta> } = {
  fetchedAt: 0,
  map: new Map(),
};

export function inferContextWindowLimit(model: string): number {
  const m = (model || '').toLowerCase();
  if (!m) return 1_000_000;
  if (m.includes('2m') || m.includes('gemini-1.5-pro')) return 2_000_000;
  if (m.includes('1m')) return 1_000_000;
  if (m.includes('gemini')) return 1_000_000;
  if (m.includes('claude')) return 200_000;
  if (m.includes('gpt-4.1') || m.includes('gpt-5')) return 1_000_000;
  if (m.includes('gpt-4o') || m.includes('gpt-4-turbo')) return 128_000;
  if (/\bo[134]\b/.test(m) || m.startsWith('o1-') || m.startsWith('o3-') || m.startsWith('o4-')) {
    return 200_000;
  }
  return 1_000_000;
}

export function formatModelDisplayName(model: string): string {
  if (!model || model === 'unknown') return 'Unknown Model';
  const parts = model.split('-');
  const effortSet = new Set(['low', 'medium', 'high', 'max', 'minimal']);
  const last = parts[parts.length - 1]?.toLowerCase();
  let effort = '';
  const baseParts = [...parts];
  if (last && effortSet.has(last) && baseParts.length > 1) {
    effort = last.charAt(0).toUpperCase() + last.slice(1);
    baseParts.pop();
  }
  const formatted = baseParts
    .map((p) => {
      if (/^\d+(\.\d+)?$/.test(p)) return p;
      if (p.toLowerCase() === 'gpt') return 'GPT';
      return p.charAt(0).toUpperCase() + p.slice(1);
    })
    .join(' ');
  return effort ? `${formatted} (${effort})` : formatted;
}

function extractUserTitle(content?: string): string {
  if (!content) return '';
  let text = content;
  const reqMatch = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (reqMatch?.[1]) {
    text = reqMatch[1];
  } else {
    text = text
      .replace(/<ADDITIONAL_METADATA>[\s\S]*?<\/ADDITIONAL_METADATA>/gi, '')
      .replace(/<USER_SETTINGS_CHANGE>[\s\S]*?<\/USER_SETTINGS_CHANGE>/gi, '')
      .replace(/<\/?USER_REQUEST>/gi, '');
  }
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return '';
  return cleaned.length > 64 ? `${cleaned.slice(0, 61)}...` : cleaned;
}

function parseTranscriptFile(
  id: string,
  surface: SurfaceKind,
  filePath: string,
  stat: fs.Stats,
): ParsedTranscript {
  const existing = parseCache.get(filePath);
  if (existing && existing.mtimeMs === stat.mtimeMs && existing.size === stat.size) {
    return existing;
  }

  const rawText = fs.readFileSync(filePath, 'utf8');
  const lines = rawText.split(/\r?\n/);

  let fallbackTitle = '';
  let userTurns = 0;
  let totalInput = 0;
  let totalCacheRead = 0;
  let totalOutput = 0;
  let totalToolCalls = 0;
  let compactions = 0;
  let peakContextTokens = 0;
  let cacheRateSum = 0;
  let cacheRateCount = 0;
  let largestJump: LargestJump | null = null;
  let lastModel = 'unknown';
  let lastUpdatedAt = stat.mtime.toISOString();

  const steps: StepUsage[] = [];
  let prevTotalContext = 0;
  let prevPromptTokens = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let obj: RawTranscriptLine;
    try {
      obj = JSON.parse(trimmed) as RawTranscriptLine;
    } catch {
      continue;
    }

    if (obj.created_at) {
      lastUpdatedAt = obj.created_at;
    }

    if (obj.type === 'USER_INPUT') {
      userTurns += 1;
      if (!fallbackTitle) {
        fallbackTitle = extractUserTitle(obj.content);
      }
      continue;
    }

    if (
      obj.type === 'PLANNER_RESPONSE' &&
      (obj.input_tokens !== undefined ||
        obj.cache_read_tokens !== undefined ||
        obj.output_tokens !== undefined)
    ) {
      const inputTokens = Math.max(0, Number(obj.input_tokens ?? 0));
      const cacheReadTokens = Math.max(0, Number(obj.cache_read_tokens ?? 0));
      const outputTokens = Math.max(0, Number(obj.output_tokens ?? 0));
      const promptTokens = inputTokens + cacheReadTokens;
      const totalContextTokens = promptTokens + outputTokens;
      const cacheHitRate = promptTokens > 0 ? cacheReadTokens / promptTokens : 0;
      const callIndex = steps.length + 1;
      const deltaTokens = callIndex === 1 ? totalContextTokens : totalContextTokens - prevTotalContext;
      const compacted = prevPromptTokens > 8_000 && promptTokens < prevPromptTokens * 0.72;
      const toolCalls = Array.isArray(obj.tool_calls)
        ? obj.tool_calls
            .map((tc) => tc?.name)
            .filter((name): name is string => typeof name === 'string' && name.length > 0)
        : [];

      if (obj.model) lastModel = obj.model;
      totalInput += inputTokens;
      totalCacheRead += cacheReadTokens;
      totalOutput += outputTokens;
      totalToolCalls += toolCalls.length;
      if (compacted) compactions += 1;
      if (totalContextTokens > peakContextTokens) peakContextTokens = totalContextTokens;
      if (promptTokens > 0) {
        cacheRateSum += cacheHitRate;
        cacheRateCount += 1;
      }

      if (callIndex > 1 && deltaTokens > 0) {
        if (!largestJump || deltaTokens > largestJump.deltaTokens) {
          largestJump = {
            stepIndex: Number(obj.step_index ?? callIndex),
            callIndex,
            deltaTokens,
            toolCalls: toolCalls.slice(0, 4),
          };
        }
      }

      steps.push({
        stepIndex: Number(obj.step_index ?? callIndex),
        callIndex,
        createdAt: obj.created_at ?? lastUpdatedAt,
        model: obj.model ?? lastModel,
        inputTokens,
        cacheReadTokens,
        promptTokens,
        outputTokens,
        totalContextTokens,
        deltaTokens,
        cacheHitRate,
        compacted,
        toolCalls,
      });

      prevTotalContext = totalContextTokens;
      prevPromptTokens = promptTokens;
    }
  }

  const parsed: ParsedTranscript = {
    id,
    surface,
    filePath,
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    fallbackTitle: fallbackTitle || `Session ${id.slice(0, 8)}`,
    userTurns,
    steps,
    lastModel,
    lastUpdatedAt,
    totals: {
      inputTokens: totalInput,
      cacheReadTokens: totalCacheRead,
      outputTokens: totalOutput,
      plannerCalls: steps.length,
      userTurns,
      toolCalls: totalToolCalls,
      compactions,
      avgCacheHitRate: cacheRateCount > 0 ? cacheRateSum / cacheRateCount : 0,
      peakContextTokens,
      largestJump,
    },
  };

  parseCache.set(filePath, parsed);
  return parsed;
}

async function fetchLsConversationMetadata(): Promise<Map<string, LsConversationMeta>> {
  const now = Date.now();
  if (now - lsMetaCache.fetchedAt < 4000) {
    return lsMetaCache.map;
  }

  const addr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!addr || !csrf) {
    lsMetaCache = { fetchedAt: now, map: lsMetaCache.map };
    return lsMetaCache.map;
  }

  try {
    const res = await fetch(
      `http://${addr}/product.v1.ConversationService/ListConversations`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Connect-Protocol-Version': '1',
          'x-antigravity-csrf-token': csrf,
        },
        body: JSON.stringify({ pageSize: 50, includeArchived: false }),
        signal: AbortSignal.timeout(800),
      },
    );
    if (!res.ok) {
      lsMetaCache = { fetchedAt: now, map: lsMetaCache.map };
      return lsMetaCache.map;
    }
    const data = (await res.json()) as {
      conversations?: Array<{
        id?: string;
        annotations?: { title?: string };
        state?: { summary?: string; runState?: string; updateTime?: string };
      }>;
    };
    const nextMap = new Map<string, LsConversationMeta>();
    for (const conv of data.conversations ?? []) {
      if (!conv.id) continue;
      nextMap.set(conv.id, {
        id: conv.id,
        title: conv.annotations?.title || undefined,
        summary: conv.state?.summary || undefined,
        runState: conv.state?.runState || undefined,
        updateTime: conv.state?.updateTime || undefined,
      });
    }
    lsMetaCache = { fetchedAt: now, map: nextMap };
    return nextMap;
  } catch {
    lsMetaCache = { fetchedAt: now, map: lsMetaCache.map };
    return lsMetaCache.map;
  }
}

function discoverTranscriptFiles(): Array<{
  id: string;
  surface: SurfaceKind;
  filePath: string;
  stat: fs.Stats;
}> {
  const geminiRoot = path.join(os.homedir(), '.gemini');
  const byId = new Map<
    string,
    { id: string; surface: SurfaceKind; filePath: string; stat: fs.Stats }
  >();

  for (const { kind, folder } of SURFACES) {
    const brainDir = path.join(geminiRoot, folder, 'brain');
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(brainDir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const transcriptPath = path.join(
        brainDir,
        entry.name,
        '.system_generated',
        'logs',
        'transcript.jsonl',
      );
      let stat: fs.Stats;
      try {
        stat = fs.statSync(transcriptPath);
      } catch {
        continue;
      }
      if (!stat.isFile()) continue;

      const prev = byId.get(entry.name);
      if (!prev || stat.mtimeMs > prev.stat.mtimeMs) {
        byId.set(entry.name, {
          id: entry.name,
          surface: kind,
          filePath: transcriptPath,
          stat,
        });
      }
    }
  }

  return Array.from(byId.values())
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs)
    .slice(0, 30);
}

function computeStatus(
  usagePct: number,
  warningThresholdPct: number,
): 'healthy' | 'moderate' | 'warning' | 'critical' {
  if (usagePct >= 90) return 'critical';
  if (usagePct >= warningThresholdPct) return 'warning';
  if (usagePct >= Math.max(45, warningThresholdPct - 20)) return 'moderate';
  return 'healthy';
}

export async function buildContextSnapshot(options: {
  conversationId?: string;
  autoFollow?: boolean;
  settings: MonitorSettings;
}): Promise<ContextSnapshot> {
  const { settings } = options;
  const autoFollow = options.autoFollow ?? !options.conversationId;
  const discovered = discoverTranscriptFiles();
  const lsMeta = await fetchLsConversationMetadata();

  const parsedList: ParsedTranscript[] = [];
  for (const item of discovered) {
    try {
      parsedList.push(parseTranscriptFile(item.id, item.surface, item.filePath, item.stat));
    } catch {
      // Skip unreadable transcript
    }
  }

  // Sort: currently running conversations first (if autoFollow), then most recently modified
  const conversations: ConversationSummary[] = parsedList.map((p) => {
    const meta = lsMeta.get(p.id);
    const title = meta?.title || meta?.summary || p.fallbackTitle;
    const latestStep = p.steps[p.steps.length - 1];
    const currentTokens = latestStep?.totalContextTokens ?? 0;
    const limit = settings.contextWindowOverride ?? inferContextWindowLimit(p.lastModel);
    const usagePct = limit > 0 ? Math.min(100, (currentTokens / limit) * 100) : 0;

    return {
      id: p.id,
      title,
      surface: p.surface,
      updatedAt: p.lastUpdatedAt,
      updatedAtMs: p.mtimeMs,
      runState: meta?.runState,
      model: p.lastModel === 'unknown' ? null : p.lastModel,
      currentContextTokens: currentTokens,
      contextWindowLimit: limit,
      usagePct: Number(usagePct.toFixed(2)),
      plannerCalls: p.totals.plannerCalls,
    };
  });

  // Pick active conversation
  let selectedParsed: ParsedTranscript | undefined;
  if (!autoFollow && options.conversationId) {
    selectedParsed = parsedList.find((p) => p.id === options.conversationId);
  }
  if (!selectedParsed && options.conversationId && autoFollow) {
    // Prefer running or most recently updated overall; fall back to requested ID
    const running = parsedList.find((p) => lsMeta.get(p.id)?.runState === 'RUN_STATE_RUNNING');
    selectedParsed = running ?? parsedList[0] ?? parsedList.find((p) => p.id === options.conversationId);
  }
  if (!selectedParsed) {
    const running = parsedList.find((p) => lsMeta.get(p.id)?.runState === 'RUN_STATE_RUNNING');
    selectedParsed = running ?? parsedList[0];
  }

  let active: ActiveConversationDetails | null = null;
  if (selectedParsed) {
    const meta = lsMeta.get(selectedParsed.id);
    const title = meta?.title || meta?.summary || selectedParsed.fallbackTitle;
    const latest = selectedParsed.steps[selectedParsed.steps.length - 1];
    const model = latest?.model || selectedParsed.lastModel;
    const contextWindowLimit = settings.contextWindowOverride ?? inferContextWindowLimit(model);
    const windowSource: 'auto' | 'override' =
      settings.contextWindowOverride !== null ? 'override' : 'auto';

    const inputTokens = latest?.inputTokens ?? 0;
    const cacheReadTokens = latest?.cacheReadTokens ?? 0;
    const promptTokens = latest?.promptTokens ?? 0;
    const outputTokens = latest?.outputTokens ?? 0;
    const totalContextTokens = latest?.totalContextTokens ?? 0;
    const remainingTokens = Math.max(0, contextWindowLimit - totalContextTokens);
    const usagePct = contextWindowLimit > 0 ? (totalContextTokens / contextWindowLimit) * 100 : 0;
    const cacheHitRate = latest?.cacheHitRate ?? 0;

    active = {
      id: selectedParsed.id,
      title,
      surface: selectedParsed.surface,
      runState: meta?.runState,
      updatedAt: selectedParsed.lastUpdatedAt,
      model,
      modelDisplayName: formatModelDisplayName(model),
      contextWindowLimit,
      windowSource,
      current: {
        inputTokens,
        cacheReadTokens,
        promptTokens,
        outputTokens,
        totalContextTokens,
        remainingTokens,
        usagePct: Number(usagePct.toFixed(2)),
        cacheHitRate: Number(cacheHitRate.toFixed(4)),
        status: computeStatus(usagePct, settings.warningThresholdPct),
      },
      totals: selectedParsed.totals,
      steps: selectedParsed.steps.slice(-50),
    };
  }

  return {
    generatedAt: new Date().toISOString(),
    autoFollow,
    activeConversationId: active?.id ?? null,
    conversations,
    active,
    settings,
  };
}

export function formatCompactTokens(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(abs >= 10_000_000 ? 1 : 2)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}K`;
  return `${sign}${Math.round(abs)}`;
}
