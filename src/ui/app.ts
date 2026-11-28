import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type { ContextSnapshot, StepUsage } from '../types.js';

const rootEl = document.getElementById('root') as HTMLElement;

const state: {
  snapshot: ContextSnapshot | null;
  autoFollow: boolean;
  pinnedConversationId: string | undefined;
  hoveredStepIndex: number | null;
  inFlight: boolean;
  connected: boolean;
  canSendMessage: boolean;
  compactSentAt: number | null;
  errorText: string | null;
  pollTimer: number | null;
} = {
  snapshot: null,
  autoFollow: true,
  pinnedConversationId: undefined,
  hoveredStepIndex: null,
  inFlight: false,
  connected: false,
  canSendMessage: false,
  compactSentAt: null,
  errorText: null,
  pollTimer: null,
};

const app = new App({ name: 'Context Monitor', version: '1.0.0' }, {});

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtTokens(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const abs = Math.abs(n);
  const sign = n < 0 ? '-' : '';
  if (abs >= 1_000_000) return `${sign}${(abs / 1_000_000).toFixed(abs >= 10_000_000 ? 1 : 2)}M`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(abs >= 100_000 ? 0 : 1)}K`;
  return `${sign}${Math.round(abs)}`;
}

function fmtTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function applyThemeFromContext(ctx: ReturnType<App['getHostContext']>): void {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.setAttribute('data-theme', ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

function extractSnapshot(result: unknown): ContextSnapshot | null {
  if (!result || typeof result !== 'object') return null;
  const sc = (result as { structuredContent?: unknown }).structuredContent;
  if (sc && typeof sc === 'object' && 'conversations' in sc && 'settings' in sc) {
    return sc as ContextSnapshot;
  }
  return null;
}

function schedulePolling(): void {
  if (state.pollTimer !== null) {
    window.clearInterval(state.pollTimer);
    state.pollTimer = null;
  }
  const interval = state.snapshot?.settings.pollIntervalMs ?? 2000;
  if (interval > 0 && state.connected) {
    state.pollTimer = window.setInterval(() => {
      void refreshSnapshot();
    }, interval);
  }
}

async function refreshSnapshot(): Promise<void> {
  if (!state.connected || state.inFlight) return;
  state.inFlight = true;
  try {
    const args: Record<string, unknown> = {
      autoFollow: state.autoFollow,
    };
    if (!state.autoFollow && state.pinnedConversationId) {
      args.conversationId = state.pinnedConversationId;
    }
    const res = await app.callServerTool({
      name: 'get_context_snapshot',
      arguments: args,
    });
    const next = extractSnapshot(res);
    if (next) {
      state.snapshot = next;
      state.errorText = null;
      if (state.autoFollow && next.activeConversationId) {
        state.pinnedConversationId = next.activeConversationId;
      }
      render();
      schedulePolling();
    }
  } catch (err) {
    state.errorText = err instanceof Error ? err.message : 'Failed to refresh context data';
    render();
  } finally {
    state.inFlight = false;
  }
}

async function persistSettings(patch: {
  contextWindowOverride?: number | null;
  pollIntervalMs?: number;
}): Promise<void> {
  if (!state.connected) return;
  state.inFlight = true;
  try {
    const res = await app.callServerTool({
      name: 'update_monitor_settings',
      arguments: {
        ...patch,
        autoFollow: state.autoFollow,
        conversationId: state.autoFollow ? undefined : state.pinnedConversationId,
      },
    });
    const next = extractSnapshot(res);
    if (next) {
      state.snapshot = next;
      state.errorText = null;
      render();
      schedulePolling();
    }
  } catch (err) {
    state.errorText = err instanceof Error ? err.message : 'Failed to save settings';
    render();
  } finally {
    state.inFlight = false;
  }
}

async function sendCompactCommand(): Promise<void> {
  if (!state.canSendMessage) return;
  try {
    state.compactSentAt = Date.now();
    render();
    await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text: '/compact' }],
    });
  } catch (err) {
    state.compactSentAt = null;
    state.errorText = err instanceof Error ? err.message : 'Unable to send /compact';
    render();
  }
}

function buildSparklineSvg(steps: StepUsage[], windowLimit: number): string {
  if (steps.length === 0) {
    return '<div style="font-size:11.5px;color:var(--text-tertiary);padding:16px 0;text-align:center;">No planner invocations recorded yet</div>';
  }

  const width = 320;
  const height = 104;
  const padL = 4;
  const padR = 4;
  const padT = 10;
  const padB = 18;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const maxStep = Math.max(...steps.map((s) => s.totalContextTokens), 1);
  // Scale nicely: at least 15% of window or 1.15x peak so small sessions are still readable
  const yMax = Math.max(maxStep * 1.15, Math.min(windowLimit, maxStep * 1.25));

  const coords = steps.map((step, idx) => {
    const x =
      steps.length === 1
        ? padL + innerW / 2
        : padL + (idx / (steps.length - 1)) * innerW;
    const y = padT + innerH - Math.min(1, step.totalContextTokens / yMax) * innerH;
    return { x, y, step, idx };
  });

  const linePath = coords
    .map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padT + innerH).toFixed(1)} Z`;

  const compactionMarkers = coords
    .filter((c) => c.step.compacted)
    .map(
      (c) =>
        `<line x1="${c.x.toFixed(1)}" y1="${padT}" x2="${c.x.toFixed(1)}" y2="${padT + innerH}" stroke="var(--accent-success)" stroke-width="1" stroke-dasharray="3 3" opacity="0.8"/>`,
    )
    .join('');

  const dots = coords
    .map((c) => {
      const isHovered = state.hoveredStepIndex === c.idx;
      const isLast = c.idx === coords.length - 1;
      const r = isHovered ? 4.5 : isLast ? 3.5 : 2.3;
      const fill = c.step.compacted ? 'var(--accent-success)' : 'var(--seg-cached)';
      return `<circle class="spark-dot" data-idx="${c.idx}" cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${r}" fill="${fill}" stroke="var(--bg-secondary)" stroke-width="1.5" style="cursor:pointer;"/>`;
    })
    .join('');

  const firstLabel = `#${steps[0].callIndex}`;
  const lastLabel = `#${steps[steps.length - 1].callIndex}`;

  return `
    <svg class="chart-svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="Context growth over turns">
      <defs>
        <linearGradient id="ctxAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--seg-cached)" stop-opacity="0.32" />
          <stop offset="100%" stop-color="var(--seg-cached)" stop-opacity="0.02" />
        </linearGradient>
      </defs>
      <line x1="${padL}" y1="${padT + innerH}" x2="${width - padR}" y2="${padT + innerH}" stroke="var(--border-primary)" stroke-width="1" />
      <line x1="${padL}" y1="${padT + innerH / 2}" x2="${width - padR}" y2="${padT + innerH / 2}" stroke="var(--border-secondary)" stroke-width="1" stroke-dasharray="2 3" />
      ${compactionMarkers}
      ${steps.length > 1 ? `<path d="${areaPath}" fill="url(#ctxAreaGrad)" />` : ''}
      ${steps.length > 1 ? `<path d="${linePath}" fill="none" stroke="var(--seg-cached)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" />` : ''}
      ${dots}
      <text x="${padL}" y="${height - 3}" fill="var(--text-tertiary)" font-size="9.5">${firstLabel}</text>
      <text x="${width - padR}" y="${height - 3}" text-anchor="end" fill="var(--text-tertiary)" font-size="9.5">${lastLabel}</text>
      <text x="${width - padR}" y="${padT + 8}" text-anchor="end" fill="var(--text-tertiary)" font-size="9.5">${fmtTokens(maxStep)} peak</text>
    </svg>
  `;
}

function render(): void {
  const snap = state.snapshot;
  if (!snap) {
    rootEl.innerHTML = `
      <div class="loading-state">
        <div class="spinner"></div>
        <span>Loading context telemetry...</span>
      </div>
    `;
    return;
  }

  const active = snap.active;
  const isRunning = active?.runState === 'RUN_STATE_RUNNING';
  const isPaused = snap.settings.pollIntervalMs === 0;
  const dotClass = isPaused ? 'paused' : isRunning ? 'running' : '';

  const convOptions = snap.conversations
    .map((c) => {
      const selected = c.id === snap.activeConversationId ? 'selected' : '';
      const pctStr = `${c.usagePct.toFixed(1)}%`;
      const runPrefix = c.runState === 'RUN_STATE_RUNNING' ? '● ' : '';
      return `<option value="${escapeHtml(c.id)}" ${selected}>${escapeHtml(`${runPrefix}${c.title} (${pctStr})`)}</option>`;
    })
    .join('');

  let mainBody = '';

  if (!active) {
    mainBody = `
      <div class="empty-state">
        <strong>No active conversation data yet</strong>
        <span>Send a message in Antigravity and token usage will appear here automatically.</span>
      </div>
    `;
  } else {
    const { current, totals, steps } = active;
    const limit = active.contextWindowLimit;
    const cachedPctOfWindow = Math.min(100, (current.cacheReadTokens / limit) * 100);
    const freshPctOfWindow = Math.min(
      100 - cachedPctOfWindow,
      (current.inputTokens / limit) * 100,
    );
    const outputPctOfWindow = Math.min(
      100 - cachedPctOfWindow - freshPctOfWindow,
      (current.outputTokens / limit) * 100,
    );

    const statusBadgeClass =
      current.status === 'critical'
        ? 'danger'
        : current.status === 'warning'
          ? 'warning'
          : current.status === 'moderate'
            ? 'info'
            : 'success';

    const statusLabel =
      current.status === 'critical'
        ? 'Critical'
        : current.status === 'warning'
          ? 'High Usage'
          : current.status === 'moderate'
            ? 'Moderate'
            : 'Healthy';

    const segOverride =
      current.status === 'critical'
        ? 'danger-override'
        : current.status === 'warning'
          ? 'warning-override'
          : '';

    const alertHtml =
      current.status === 'critical' || current.status === 'warning'
        ? `
          <div class="alert-banner ${current.status}">
            <span>${
              current.status === 'critical'
                ? 'Context nearly full — consider running /compact soon.'
                : `Context above ${snap.settings.warningThresholdPct}% threshold.`
            }</span>
          </div>
        `
        : '';

    const compactRecentlySent =
      state.compactSentAt !== null && Date.now() - state.compactSentAt < 6000;
    const compactBtnHtml = state.canSendMessage
      ? `
        <button id="btn-compact" class="btn ${current.status === 'warning' || current.status === 'critical' ? 'warn-action' : 'primary'}" ${compactRecentlySent ? 'disabled' : ''}>
          ${compactRecentlySent ? 'Sent /compact to chat...' : 'Compact Context (/compact)'}
        </button>
      `
      : '';

    const hoveredStep =
      state.hoveredStepIndex !== null && steps[state.hoveredStepIndex]
        ? steps[state.hoveredStepIndex]
        : steps[steps.length - 1];

    const tooltipHtml = hoveredStep
      ? `
        <div class="chart-tooltip">
          <span><strong>#${hoveredStep.callIndex}</strong> · ${fmtTokens(hoveredStep.totalContextTokens)} (${hoveredStep.deltaTokens >= 0 ? '+' : ''}${fmtTokens(hoveredStep.deltaTokens)})</span>
          <span>${hoveredStep.toolCalls.length > 0 ? escapeHtml(hoveredStep.toolCalls.slice(0, 2).join(', ')) : 'text response'}</span>
        </div>
      `
      : '';

    const recentStepsHtml = [...steps]
      .reverse()
      .slice(0, 12)
      .map((s) => {
        const deltaClass = s.compacted
          ? 'neg'
          : s.deltaTokens >= 15_000
            ? 'big'
            : s.deltaTokens < 0
              ? 'neg'
              : 'pos';
        const deltaLabel = s.compacted
          ? `${fmtTokens(s.deltaTokens)} compact`
          : `${s.deltaTokens >= 0 ? '+' : ''}${fmtTokens(s.deltaTokens)}`;
        const toolsHtml =
          s.toolCalls.length > 0
            ? `<div class="step-tools">${s.toolCalls
                .slice(0, 6)
                .map((t) => `<span class="tool-chip">${escapeHtml(t)}</span>`)
                .join('')}${s.toolCalls.length > 6 ? `<span class="tool-chip">+${s.toolCalls.length - 6}</span>` : ''}</div>`
            : '';
        return `
          <div class="step-row">
            <div class="step-row-top">
              <span class="step-id">#${s.callIndex} · ${escapeHtml(fmtTime(s.createdAt))}</span>
              <div style="display:flex;align-items:center;gap:6px;">
                <span class="delta ${deltaClass}">${deltaLabel}</span>
                <span class="step-tokens">${fmtTokens(s.totalContextTokens)}</span>
              </div>
            </div>
            ${toolsHtml}
          </div>
        `;
      })
      .join('');

    const jumpVal = totals.largestJump ? `+${fmtTokens(totals.largestJump.deltaTokens)}` : '—';
    const jumpSub =
      totals.largestJump && totals.largestJump.toolCalls.length > 0
        ? `#${totals.largestJump.callIndex} · ${totals.largestJump.toolCalls.join(', ')}`
        : totals.largestJump
          ? `Call #${totals.largestJump.callIndex}`
          : 'First turn';

    mainBody = `
      <section class="card status-${current.status}">
        <div class="card-header">
          <span class="pill" title="${escapeHtml(active.model)}">${escapeHtml(active.modelDisplayName)}</span>
          <span class="pill ${statusBadgeClass}">${statusLabel}</span>
        </div>

        <div class="hero-metrics">
          <div class="hero-left">
            <span class="hero-pct status-${current.status}">${current.usagePct.toFixed(1)}%</span>
            <span class="hero-fraction">${fmtTokens(current.totalContextTokens)} / ${fmtTokens(limit)}</span>
          </div>
          <span class="hero-remaining">${fmtTokens(current.remainingTokens)} left</span>
        </div>

        <div class="bar-track" title="Cached: ${fmtTokens(current.cacheReadTokens)} | Fresh: ${fmtTokens(current.inputTokens)} | Output: ${fmtTokens(current.outputTokens)}">
          <div class="bar-seg cached ${segOverride}" style="width:${cachedPctOfWindow.toFixed(2)}%"></div>
          <div class="bar-seg fresh ${segOverride}" style="width:${freshPctOfWindow.toFixed(2)}%"></div>
          <div class="bar-seg output" style="width:${outputPctOfWindow.toFixed(2)}%"></div>
        </div>

        <div class="legend">
          <div class="legend-item">
            <span class="legend-label"><span class="swatch cached"></span>Cached</span>
            <span class="legend-value">${fmtTokens(current.cacheReadTokens)}</span>
            <span class="legend-sub">${(current.cacheHitRate * 100).toFixed(0)}% hit</span>
          </div>
          <div class="legend-item">
            <span class="legend-label"><span class="swatch fresh"></span>Fresh In</span>
            <span class="legend-value">${fmtTokens(current.inputTokens)}</span>
            <span class="legend-sub">uncached</span>
          </div>
          <div class="legend-item">
            <span class="legend-label"><span class="swatch output"></span>Output</span>
            <span class="legend-value">${fmtTokens(current.outputTokens)}</span>
            <span class="legend-sub">last step</span>
          </div>
        </div>

        ${alertHtml}
        ${compactBtnHtml}
      </section>

      <section class="card">
        <div class="card-header">
          <span class="card-title">Context Growth</span>
          <span class="pill">${steps.length} calls${totals.compactions > 0 ? ` · ${totals.compactions} compact` : ''}</span>
        </div>
        <div class="chart-wrap">
          ${buildSparklineSvg(steps, limit)}
          ${tooltipHtml}
        </div>
      </section>

      <section class="stat-grid">
        <div class="stat-tile">
          <span class="stat-label">Calls / Turns</span>
          <span class="stat-value">${totals.plannerCalls} / ${totals.userTurns}</span>
          <span class="stat-sub">${totals.toolCalls} tool calls</span>
        </div>
        <div class="stat-tile">
          <span class="stat-label">Avg Cache Hit</span>
          <span class="stat-value">${(totals.avgCacheHitRate * 100).toFixed(1)}%</span>
          <span class="stat-sub">${fmtTokens(totals.cacheReadTokens)} read</span>
        </div>
        <div class="stat-tile">
          <span class="stat-label">Total Output</span>
          <span class="stat-value">${fmtTokens(totals.outputTokens)}</span>
          <span class="stat-sub">${fmtTokens(totals.inputTokens)} fresh in</span>
        </div>
        <div class="stat-tile">
          <span class="stat-label">Biggest Jump</span>
          <span class="stat-value">${jumpVal}</span>
          <span class="stat-sub" title="${escapeHtml(jumpSub)}">${escapeHtml(jumpSub)}</span>
        </div>
      </section>

      <section class="card">
        <div class="card-header">
          <span class="card-title">Recent Invocations</span>
          <span class="pill">Latest ${Math.min(steps.length, 12)}</span>
        </div>
        <div class="steps-list">
          ${recentStepsHtml || '<span style="color:var(--text-tertiary);font-size:11.5px;">No steps yet</span>'}
        </div>
      </section>
    `;
  }

  const windowOverride = snap.settings.contextWindowOverride;
  const pollMs = snap.settings.pollIntervalMs;

  rootEl.innerHTML = `
    <header class="topbar">
      <div class="brand">
        <span class="live-dot ${dotClass}" title="${isPaused ? 'Auto-refresh paused' : isRunning ? 'Agent running' : 'Live'}"></span>
        <span class="brand-title">Context Monitor</span>
      </div>
      <div class="topbar-actions">
        <button id="btn-auto" class="btn ${state.autoFollow ? 'active' : ''}" title="Automatically follow the active conversation">Auto</button>
        <button id="btn-refresh" class="btn" title="Refresh now">↻</button>
      </div>
    </header>

    ${
      snap.conversations.length > 0
        ? `<div class="session-bar">
             <select id="sel-conv" class="select" aria-label="Select conversation">${convOptions}</select>
           </div>`
        : ''
    }

    ${state.errorText ? `<div class="error-toast">${escapeHtml(state.errorText)}</div>` : ''}

    ${mainBody}

    <footer class="footer">
      <div class="footer-controls">
        <label class="footer-label">
          <span>Limit</span>
          <select id="sel-window" class="select compact">
            <option value="auto" ${windowOverride === null ? 'selected' : ''}>Auto</option>
            <option value="128000" ${windowOverride === 128000 ? 'selected' : ''}>128K</option>
            <option value="200000" ${windowOverride === 200000 ? 'selected' : ''}>200K</option>
            <option value="500000" ${windowOverride === 500000 ? 'selected' : ''}>500K</option>
            <option value="1000000" ${windowOverride === 1000000 ? 'selected' : ''}>1M</option>
            <option value="2000000" ${windowOverride === 2000000 ? 'selected' : ''}>2M</option>
          </select>
        </label>
        <label class="footer-label">
          <span>Poll</span>
          <select id="sel-poll" class="select compact">
            <option value="2000" ${pollMs === 2000 ? 'selected' : ''}>2s</option>
            <option value="5000" ${pollMs === 5000 ? 'selected' : ''}>5s</option>
            <option value="10000" ${pollMs === 10000 ? 'selected' : ''}>10s</option>
            <option value="0" ${pollMs === 0 ? 'selected' : ''}>Off</option>
          </select>
        </label>
      </div>
      <span>${fmtTime(snap.generatedAt)}</span>
    </footer>
  `;

  bindEvents();
}

function bindEvents(): void {
  document.getElementById('btn-refresh')?.addEventListener('click', () => {
    void refreshSnapshot();
  });

  document.getElementById('btn-auto')?.addEventListener('click', () => {
    state.autoFollow = !state.autoFollow;
    render();
    void refreshSnapshot();
  });

  document.getElementById('sel-conv')?.addEventListener('change', (e) => {
    const val = (e.target as HTMLSelectElement).value;
    state.autoFollow = false;
    state.pinnedConversationId = val;
    state.hoveredStepIndex = null;
    render();
    void refreshSnapshot();
  });

  document.getElementById('sel-window')?.addEventListener('change', (e) => {
    const raw = (e.target as HTMLSelectElement).value;
    const override = raw === 'auto' ? null : Number(raw);
    void persistSettings({ contextWindowOverride: override });
  });

  document.getElementById('sel-poll')?.addEventListener('change', (e) => {
    const pollIntervalMs = Number((e.target as HTMLSelectElement).value);
    void persistSettings({ pollIntervalMs });
  });

  document.getElementById('btn-compact')?.addEventListener('click', () => {
    void sendCompactCommand();
  });

  document.querySelectorAll<SVGCircleElement>('.spark-dot').forEach((dot) => {
    dot.addEventListener('mouseenter', () => {
      const idx = Number(dot.getAttribute('data-idx'));
      if (Number.isFinite(idx) && state.hoveredStepIndex !== idx) {
        state.hoveredStepIndex = idx;
        render();
      }
    });
  });
}

// Register all handlers BEFORE connect() so no initial notification is missed
app.ontoolinput = () => {
  if (!state.snapshot) {
    render();
  }
};

app.ontoolresult = (result) => {
  const snap = extractSnapshot(result);
  if (snap) {
    state.snapshot = snap;
    state.autoFollow = snap.autoFollow;
    if (snap.activeConversationId) {
      state.pinnedConversationId = snap.activeConversationId;
    }
    state.errorText = null;
    render();
    schedulePolling();
  }
};

app.onhostcontextchanged = (ctx) => {
  applyThemeFromContext(ctx);
};

async function bootstrap(): Promise<void> {
  try {
    await app.connect();
    state.connected = true;

    const ctx = app.getHostContext();
    applyThemeFromContext(ctx);

    const caps = app.getHostCapabilities();
    state.canSendMessage = Boolean(caps?.message);

    // If toolresult hasn't arrived yet (or pane reloaded), fetch an initial snapshot directly
    if (!state.snapshot) {
      await refreshSnapshot();
    } else {
      render();
      schedulePolling();
    }
  } catch (err) {
    state.errorText = err instanceof Error ? err.message : 'Failed to connect to Antigravity host';
    render();
  }
}

void bootstrap();
