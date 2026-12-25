import { createSeedState } from './ftrEngine';
import type { AppPersistedState } from './types';

const STORAGE_KEY = 'ftr_signal_desk_state_v2';

export function loadPersistedState(): AppPersistedState {
  if (typeof window === 'undefined') {
    return createSeedState();
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createSeedState();
    const parsed = JSON.parse(raw) as Partial<AppPersistedState>;
    if (
      parsed &&
      parsed.version === 2 &&
      parsed.pairs?.XAUUSD &&
      parsed.pairs?.WTI &&
      Array.isArray(parsed.history) &&
      parsed.riskConfig
    ) {
      return {
        version: 2,
        pairs: {
          XAUUSD: {
            lockedSetup: parsed.pairs.XAUUSD.lockedSetup ?? null,
            lastScannedCandleTime: Number(parsed.pairs.XAUUSD.lastScannedCandleTime) || 0,
          },
          WTI: {
            lockedSetup: parsed.pairs.WTI.lockedSetup ?? null,
            lastScannedCandleTime: Number(parsed.pairs.WTI.lastScannedCandleTime) || 0,
          },
        },
        history: parsed.history,
        riskConfig: {
          accountBalance: Number(parsed.riskConfig.accountBalance) || 2500,
          riskPercent: Number(parsed.riskConfig.riskPercent) || 1.5,
        },
      };
    }
  } catch {
    // ignore corrupt localStorage
  }
  return createSeedState();
}

export function savePersistedState(state: AppPersistedState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota errors
  }
}
