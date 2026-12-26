import { createEmptySlots, createSeedState } from './ftrEngine';
import type { AppPersistedState } from './types';

const STORAGE_KEY = 'ftr_signal_desk_state_v3';

export function loadPersistedState(): AppPersistedState {
  if (typeof window === 'undefined') {
    return createSeedState();
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return {
        version: 3,
        slots: createEmptySlots(),
        pairs: {
          XAUUSD: { lockedSetup: null, lastScannedCandleTime: 0 },
          WTI: { lockedSetup: null, lastScannedCandleTime: 0 },
        },
        history: [],
        riskConfig: { accountBalance: 2500, riskPercent: 1.5 },
      };
    }
    const parsed = JSON.parse(raw) as Partial<AppPersistedState>;
    if (parsed && parsed.riskConfig) {
      return {
        version: 3,
        slots: parsed.slots ?? createEmptySlots(),
        pairs: parsed.pairs ?? {
          XAUUSD: { lockedSetup: null, lastScannedCandleTime: 0 },
          WTI: { lockedSetup: null, lastScannedCandleTime: 0 },
        },
        history: Array.isArray(parsed.history) ? parsed.history : [],
        riskConfig: {
          accountBalance: Number(parsed.riskConfig.accountBalance) || 2500,
          riskPercent: Number(parsed.riskConfig.riskPercent) || 1.5,
        },
      };
    }
  } catch {
    // ignore corrupt localStorage
  }
  return {
    version: 3,
    slots: createEmptySlots(),
    pairs: {
      XAUUSD: { lockedSetup: null, lastScannedCandleTime: 0 },
      WTI: { lockedSetup: null, lastScannedCandleTime: 0 },
    },
    history: [],
    riskConfig: { accountBalance: 2500, riskPercent: 1.5 },
  };
}

export function savePersistedState(state: AppPersistedState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}

// Mirror of server trade history so it survives Render free-tier restarts/redeploys.
const HISTORY_BACKUP_KEY = 'ftr_signal_desk_history_backup_v1';

export function loadHistoryBackup(): import('./types').ClosedSetupRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(HISTORY_BACKUP_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? (parsed as import('./types').ClosedSetupRecord[]) : [];
  } catch {
    return [];
  }
}

export function saveHistoryBackup(history: import('./types').ClosedSetupRecord[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(HISTORY_BACKUP_KEY, JSON.stringify(history.slice(0, 200)));
  } catch {
    // ignore quota errors
  }
}
