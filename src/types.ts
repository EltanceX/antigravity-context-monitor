export interface MonitorSettings {
  /** Custom context window token limit override; null means auto-detect from model */
  contextWindowOverride: number | null;
  /** UI auto-refresh interval in milliseconds; 0 disables auto-refresh */
  pollIntervalMs: number;
  /** Percentage threshold (0-100) for warning state */
  warningThresholdPct: number;
}

export const DEFAULT_SETTINGS: MonitorSettings = {
  contextWindowOverride: null,
  pollIntervalMs: 2000,
  warningThresholdPct: 75,
};

export type SurfaceKind = 'antigravity' | 'antigravity-ide' | 'antigravity-cli';

export interface StepUsage {
  stepIndex: number;
  callIndex: number;
  createdAt: string;
  model: string;
  inputTokens: number;
  cacheReadTokens: number;
  promptTokens: number;
  outputTokens: number;
  totalContextTokens: number;
  deltaTokens: number;
  cacheHitRate: number;
  compacted: boolean;
  toolCalls: string[];
}

export interface ConversationSummary {
  id: string;
  title: string;
  surface: SurfaceKind;
  updatedAt: string;
  updatedAtMs: number;
  runState?: string;
  model: string | null;
  currentContextTokens: number;
  contextWindowLimit: number;
  usagePct: number;
  plannerCalls: number;
}

export interface LargestJump {
  stepIndex: number;
  callIndex: number;
  deltaTokens: number;
  toolCalls: string[];
}

export interface ActiveConversationDetails {
  id: string;
  title: string;
  surface: SurfaceKind;
  runState?: string;
  updatedAt: string;
  model: string;
  modelDisplayName: string;
  contextWindowLimit: number;
  windowSource: 'auto' | 'override';
  current: {
    inputTokens: number;
    cacheReadTokens: number;
    promptTokens: number;
    outputTokens: number;
    totalContextTokens: number;
    remainingTokens: number;
    usagePct: number;
    cacheHitRate: number;
    status: 'healthy' | 'moderate' | 'warning' | 'critical';
  };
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
  steps: StepUsage[];
}

export interface ContextSnapshot {
  generatedAt: string;
  autoFollow: boolean;
  activeConversationId: string | null;
  conversations: ConversationSummary[];
  active: ActiveConversationDetails | null;
  settings: MonitorSettings;
}
