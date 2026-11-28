import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_SETTINGS, type MonitorSettings } from './types.js';

export class SettingsStore {
  private readonly filePath: string;
  private cached: MonitorSettings | null = null;

  constructor(dataDir?: string) {
    const resolvedDir =
      dataDir && dataDir.trim().length > 0
        ? dataDir
        : path.join(os.homedir(), '.gemini', 'config', 'plugins', 'context-monitor', '.data');
    this.filePath = path.join(resolvedDir, 'settings.json');
  }

  load(): MonitorSettings {
    if (this.cached) return { ...this.cached };
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw) as Partial<MonitorSettings>;
        this.cached = this.sanitize(parsed);
        return { ...this.cached };
      }
    } catch {
      // Fall back to defaults on corrupt or unreadable file
    }
    this.cached = { ...DEFAULT_SETTINGS };
    return { ...this.cached };
  }

  update(patch: Partial<MonitorSettings>): MonitorSettings {
    const current = this.load();
    const next = this.sanitize({ ...current, ...patch });
    this.cached = next;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
      try {
        fs.renameSync(tmp, this.filePath);
      } catch {
        fs.writeFileSync(this.filePath, JSON.stringify(next, null, 2), 'utf8');
        fs.rmSync(tmp, { force: true });
      }
    } catch {
      // Keep in-memory setting even if disk is read-only
    }
    return { ...next };
  }

  private sanitize(input: Partial<MonitorSettings>): MonitorSettings {
    const contextWindowOverride =
      input.contextWindowOverride === null || input.contextWindowOverride === undefined
        ? null
        : Math.max(8_000, Math.min(10_000_000, Math.round(Number(input.contextWindowOverride))));

    const rawPoll = input.pollIntervalMs ?? DEFAULT_SETTINGS.pollIntervalMs;
    const pollIntervalMs = rawPoll === 0 ? 0 : Math.max(1000, Math.min(60_000, Math.round(Number(rawPoll))));

    const rawWarn = input.warningThresholdPct ?? DEFAULT_SETTINGS.warningThresholdPct;
    const warningThresholdPct = Math.max(30, Math.min(95, Math.round(Number(rawWarn))));

    return {
      contextWindowOverride: Number.isFinite(contextWindowOverride as number)
        ? contextWindowOverride
        : null,
      pollIntervalMs: Number.isFinite(pollIntervalMs)
        ? pollIntervalMs
        : DEFAULT_SETTINGS.pollIntervalMs,
      warningThresholdPct: Number.isFinite(warningThresholdPct)
        ? warningThresholdPct
        : DEFAULT_SETTINGS.warningThresholdPct,
    };
  }
}
