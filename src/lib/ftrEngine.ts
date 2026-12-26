import type {
  AppPersistedState,
  Candle,
  ClosedSetupRecord,
  FtrSetup,
  PairKey,
  PositionCalculation,
  RiskConfig,
  RiskTier,
  ScannerTimeframe,
  SlotKey,
  SetupDirection,
  TimeframeKey,
  WinrateStats,
} from './types';

export const MAX_DISPLAY_HISTORY = 5;
export const MAX_STORED_HISTORY = 200;

export const SCANNER_TIMEFRAMES: readonly ScannerTimeframe[] = ['M5', 'M15'] as const;

export function getRiskTierForTimeframe(timeframe: TimeframeKey): RiskTier {
  return timeframe === 'M15' ? 'low' : 'high';
}

export function getRiskLabelForTimeframe(timeframe: TimeframeKey): string {
  if (timeframe === 'M15') return 'Low Risk (M15)';
  if (timeframe === 'M5') return 'High Risk (M5)';
  return 'High Risk (M1)';
}

export function makeSlotKey(pair: PairKey, timeframe: ScannerTimeframe): SlotKey {
  return `${pair}:${timeframe}` as SlotKey;
}

export function createEmptySlots(): Record<SlotKey, { lockedSetup: FtrSetup | null; lastScannedCandleTime: number }> {
  return {
    'XAUUSD:M5': { lockedSetup: null, lastScannedCandleTime: 0 },
    'XAUUSD:M15': { lockedSetup: null, lastScannedCandleTime: 0 },
    'WTI:M5': { lockedSetup: null, lastScannedCandleTime: 0 },
    'WTI:M15': { lockedSetup: null, lastScannedCandleTime: 0 },
  };
}

export function getPipSize(pair: PairKey): number {
  return pair === 'XAUUSD' ? 0.1 : 0.01;
}

export function getDecimals(_pair: PairKey): number {
  return 3;
}

export function roundPrice(pair: PairKey, price: number): number {
  const factor = Math.pow(10, getDecimals(pair));
  return Math.round(price * factor) / factor;
}

export function priceDiffToPips(pair: PairKey, diff: number): number {
  return Number((diff / getPipSize(pair)).toFixed(1));
}

export function formatPrice(pair: PairKey, price: number): string {
  return price.toFixed(getDecimals(pair));
}

export function formatPips(pips: number): string {
  const rounded = Number(pips.toFixed(1));
  const sign = rounded > 0 ? '+' : '';
  return `${sign}${rounded.toFixed(1)} pips`;
}

function getAverageRange(candles: Candle[], lookback = 20): number {
  const slice = candles.slice(-Math.min(lookback, candles.length));
  if (slice.length === 0) return 0;
  const total = slice.reduce((acc, c) => acc + Math.max(0, c.high - c.low), 0);
  return total / slice.length;
}

function findSwingIndices(
  candles: Candle[],
  kind: 'high' | 'low',
  windowSize: number,
  endExclusive: number,
): number[] {
  const results: number[] = [];
  for (let i = windowSize; i < endExclusive - windowSize; i++) {
    const val = kind === 'high' ? candles[i].high : candles[i].low;
    let isPivot = true;
    for (let j = i - windowSize; j <= i + windowSize; j++) {
      if (j === i) continue;
      const cmp = kind === 'high' ? candles[j].high : candles[j].low;
      if (kind === 'high' ? cmp >= val : cmp <= val) {
        isPivot = false;
        break;
      }
    }
    if (isPivot) results.push(i);
  }
  return results;
}

function makeSetupId(pair: PairKey, timeframe: TimeframeKey, direction: SetupDirection, baseStartTime: number): string {
  return `FTR-${pair}-${timeframe}-${direction}-${baseStartTime}`;
}

function buildFtrSetup(params: {
  pair: PairKey;
  timeframe: TimeframeKey;
  direction: SetupDirection;
  snrLevel: number;
  breakoutTime: number;
  baseStartTime: number;
  baseEndTime: number;
  zoneHigh: number;
  zoneLow: number;
  postBreakoutExtreme: number;
  avgRange: number;
  nowIso: string;
}): FtrSetup {
  const {
    pair,
    timeframe,
    direction,
    snrLevel,
    breakoutTime,
    baseStartTime,
    baseEndTime,
    postBreakoutExtreme,
    avgRange,
    nowIso,
  } = params;

  const pip = getPipSize(pair);
  const minZone = pip * (pair === 'XAUUSD' ? 8 : 6);
  const maxZone = Math.max(minZone * 3.5, avgRange * 2.2);

  let zoneHigh = roundPrice(pair, params.zoneHigh);
  let zoneLow = roundPrice(pair, params.zoneLow);
  const rawHeight = zoneHigh - zoneLow;

  if (rawHeight < minZone) {
    const pad = (minZone - rawHeight) / 2;
    zoneHigh = roundPrice(pair, zoneHigh + pad);
    zoneLow = roundPrice(pair, zoneLow - pad);
  } else if (rawHeight > maxZone) {
    const mid = (zoneHigh + zoneLow) / 2;
    zoneHigh = roundPrice(pair, mid + maxZone / 2);
    zoneLow = roundPrice(pair, mid - maxZone / 2);
  }

  const slBuffer = Math.max(pip * (pair === 'XAUUSD' ? 12 : 10), (zoneHigh - zoneLow) * 0.45);
  const entryPrice = roundPrice(pair, (zoneHigh + zoneLow) / 2);

  let stopLoss: number;
  let takeProfit: number;

  if (direction === 'BUY') {
    stopLoss = roundPrice(pair, zoneLow - slBuffer);
    const riskDist = Math.max(entryPrice - stopLoss, pip * 10);
    const minTp = entryPrice + riskDist * 2.2;
    takeProfit = roundPrice(pair, Math.max(postBreakoutExtreme, minTp));
  } else {
    stopLoss = roundPrice(pair, zoneHigh + slBuffer);
    const riskDist = Math.max(stopLoss - entryPrice, pip * 10);
    const minTp = entryPrice - riskDist * 2.2;
    takeProfit = roundPrice(pair, Math.min(postBreakoutExtreme, minTp));
  }

  const riskPips = Math.max(1, Math.abs(priceDiffToPips(pair, entryPrice - stopLoss)));
  const rewardPips = Math.max(1, Math.abs(priceDiffToPips(pair, takeProfit - entryPrice)));
  const riskReward = Number((rewardPips / riskPips).toFixed(2));

  return {
    id: makeSetupId(pair, timeframe, direction, baseStartTime),
    pair,
    timeframe,
    riskTier: getRiskTierForTimeframe(timeframe),
    riskLabel: getRiskLabelForTimeframe(timeframe),
    direction,
    pattern: direction === 'BUY' ? 'DBR' : 'RBD',
    status: 'WAITING_FTB',
    locked: true,
    nonRepaint: true,
    snrLevel: roundPrice(pair, snrLevel),
    breakoutTime,
    baseStartTime,
    baseEndTime,
    zoneHigh,
    zoneLow,
    entryPrice,
    stopLoss,
    takeProfit,
    riskPips,
    rewardPips,
    riskReward,
    zoneFresh: true,
    createdAt: nowIso,
    notes:
      direction === 'BUY'
        ? 'Harga berjaya breakout Major Resistance, gagal kembali ke zon SNR asal (DBR). Tunggu FTB pertama ke zon Base untuk entry Buy.'
        : 'Harga berjaya breakout Major Support, gagal kembali ke zon SNR asal (RBD). Tunggu FTB pertama ke zon Base untuk entry Sell.',
    sopChecklist: {
      snrIdentified: true,
      breakoutConfirmed: true,
      baseMarkedFresh: true,
      ftbTriggered: false,
      riskDefined: true,
    },
  };
}

export interface DetectFtrOptions {
  /** Setup IDs already locked/closed for this slot; never lock them again. */
  usedSetupIds?: readonly string[];
  /** Zone keys (see makeSetupZoneKey) already used for this slot. */
  usedZoneKeys?: readonly string[];
  /** Current live price, used to reject setups whose SL/TP is already breached. */
  livePrice?: number;
}

/** Identity of a zone independent of its ID, so the same zone cannot be locked twice. */
export function makeSetupZoneKey(setup: Pick<FtrSetup, 'direction' | 'zoneLow' | 'zoneHigh'>): string {
  return `${setup.direction}|${setup.zoneLow.toFixed(3)}|${setup.zoneHigh.toFixed(3)}`;
}

/**
 * True when a candidate is no longer a fresh setup waiting for its FTB pullback:
 * price already breached its SL, already reached its TP, or (while price is back
 * outside the zone) the zone was already revisited after the base formed.
 */
export function isSetupAlreadyResolved(
  setup: FtrSetup,
  closedCandles: Candle[],
  livePrice: number,
  baseEndTime: number = setup.baseEndTime,
): boolean {
  const buy = setup.direction === 'BUY';
  const slBreached = (low: number, high: number) => (buy ? low <= setup.stopLoss : high >= setup.stopLoss);
  const tpReached = (low: number, high: number) => (buy ? high >= setup.takeProfit : low <= setup.takeProfit);

  if (slBreached(livePrice, livePrice) || tpReached(livePrice, livePrice)) return true;

  const baseEndIdx = closedCandles.findIndex((c) => c.time === baseEndTime);
  const later = baseEndIdx >= 0 ? closedCandles.slice(baseEndIdx + 1) : [];
  // SL breached by any closed candle after the base = invalidated.
  if (later.some((c) => slBreached(c.low, c.high))) return true;
  // TP is often anchored on the post-breakout extreme itself, so the extreme candle touching
  // TP does not count; a LATER return to TP (after that extreme) means TP was already reached.
  const tpTouchIdx = later.findIndex((c) => tpReached(c.low, c.high));
  if (tpTouchIdx >= 0 && later.slice(tpTouchIdx + 1).some((c) => tpReached(c.low, c.high))) return true;

  // Price inside the zone right now = cleanly entering on the FTB, allowed.
  const insideZone = livePrice >= setup.zoneLow && livePrice <= setup.zoneHigh;
  if (!insideZone) {
    const afterConfirmation = baseEndIdx >= 0 ? closedCandles.slice(baseEndIdx + 3) : [];
    const revisited = afterConfirmation.some((c) => (buy ? c.low <= setup.zoneHigh : c.high >= setup.zoneLow));
    if (revisited) return true;
  }
  return false;
}

/**
 * Pure non-repainting FTR scanner.
 * Analyzes ONLY closed candles (excludes the final forming candle) so active signals never flicker or repaint.
 */
export function detectFreshFtrSetup(
  pair: PairKey,
  timeframe: TimeframeKey,
  candles: Candle[],
  nowIso: string = new Date().toISOString(),
  minAfterTime = 0,
  options: DetectFtrOptions = {},
): FtrSetup | null {
  // Always drop the last (still forming) candle to guarantee zero repainting
  const closed = candles.length > 12 ? candles.slice(0, -1) : candles;
  if (closed.length < 18) return null;

  // A watermark at/after the latest closed candle (e.g. the still-forming candle's timestamp)
  // would reject every closed breakout, so ignore such an invalid watermark.
  const latestClosedTime = closed[closed.length - 1].time;
  const effectiveMinAfter = minAfterTime >= latestClosedTime ? 0 : minAfterTime;
  const usedIds = new Set(options.usedSetupIds ?? []);
  const usedZones = new Set(options.usedZoneKeys ?? []);
  const referencePrice =
    typeof options.livePrice === 'number' && Number.isFinite(options.livePrice) && options.livePrice > 0
      ? options.livePrice
      : closed[closed.length - 1].close;

  const isLockable = (setup: FtrSetup, baseEndTime: number): boolean => {
    if (usedIds.has(setup.id)) return false;
    if (usedZones.has(makeSetupZoneKey(setup))) return false;
    return !isSetupAlreadyResolved(setup, closed, referencePrice, baseEndTime);
  };

  const avgRange = getAverageRange(closed, 24);
  const pip = getPipSize(pair);

  const passes: Array<{ pivotWindow: number; requireStrictFresh: boolean }> = [
    { pivotWindow: 3, requireStrictFresh: true },
    { pivotWindow: 2, requireStrictFresh: true },
    { pivotWindow: 2, requireStrictFresh: false },
  ];

  for (const pass of passes) {
    const swingHighs = findSwingIndices(closed, 'high', pass.pivotWindow, closed.length - 6);
    const swingLows = findSwingIndices(closed, 'low', pass.pivotWindow, closed.length - 6);

    const candidates: Array<{ score: number; setup: FtrSetup; baseEndTime: number }> = [];

    // 1. Scan Bullish FTR (DBR): break Major Resistance -> base fails to return below SNR -> rally
    for (let s = swingHighs.length - 1; s >= 0; s--) {
      const snrIdx = swingHighs[s];
      const snrLevel = closed[snrIdx].high;

      // Look for first decisive breakout after SNR
      for (let b = snrIdx + 2; b < closed.length - 4; b++) {
        if (closed[b].close <= snrLevel) continue;
        if (closed[b].time <= effectiveMinAfter) continue;

        // Check for a small 1-2 candle base after breakout
        const baseStart = b + 1;
        const baseEnd = Math.min(closed.length - 3, b + 2);
        const baseCandles = closed.slice(baseStart, baseEnd + 1);
        if (baseCandles.length === 0) break;

        const baseLow = Math.min(...baseCandles.map((c) => c.low));
        const baseHigh = Math.max(...baseCandles.map((c) => c.high));

        // Fail To Return check: base stays above (or barely wicks) original SNR
        if (baseLow < snrLevel - avgRange * 0.6) {
          break;
        }

        // Confirmation rally candle(s) closing above baseHigh
        const rallySlice = closed.slice(baseEnd + 1, Math.min(closed.length, baseEnd + 4));
        const postHigh = Math.max(...rallySlice.map((c) => c.high));
        const rallyConfirmed = rallySlice.some((c) => c.close > baseHigh);
        if (!rallyConfirmed) continue;

        // Freshness check: subsequent closed candles after confirmation haven't swept through zone
        const afterIdx = baseEnd + 3;
        const laterCandles = afterIdx < closed.length ? closed.slice(afterIdx) : [];
        const swept = laterCandles.some((c) => c.low < baseLow - pip * 4);
        const touched = laterCandles.some((c) => c.low <= baseHigh);

        if (pass.requireStrictFresh && touched) continue;
        if (!pass.requireStrictFresh && swept) continue;

        const latestClose = closed[closed.length - 1].close;
        if (latestClose <= baseLow - pip * 2) continue;

        const maxExtreme = Math.max(postHigh, ...laterCandles.map((c) => c.high));
        const setup = buildFtrSetup({
          pair,
          timeframe,
          direction: 'BUY',
          snrLevel,
          breakoutTime: closed[b].time,
          baseStartTime: closed[baseStart].time,
          baseEndTime: closed[baseEnd].time,
          zoneHigh: baseHigh,
          zoneLow: baseLow,
          postBreakoutExtreme: maxExtreme,
          avgRange,
          nowIso,
        });

        candidates.push({ score: b + (touched ? 0 : 20), setup, baseEndTime: closed[baseEnd].time });
        break;
      }
    }

    // 2. Scan Bearish FTR (RBD): break Major Support -> base fails to return above SNR -> drop
    for (let s = swingLows.length - 1; s >= 0; s--) {
      const snrIdx = swingLows[s];
      const snrLevel = closed[snrIdx].low;

      for (let b = snrIdx + 2; b < closed.length - 4; b++) {
        if (closed[b].close >= snrLevel) continue;
        if (closed[b].time <= effectiveMinAfter) continue;

        const baseStart = b + 1;
        const baseEnd = Math.min(closed.length - 3, b + 2);
        const baseCandles = closed.slice(baseStart, baseEnd + 1);
        if (baseCandles.length === 0) break;

        const baseLow = Math.min(...baseCandles.map((c) => c.low));
        const baseHigh = Math.max(...baseCandles.map((c) => c.high));

        // Fail To Return check: base stays below original Support SNR
        if (baseHigh > snrLevel + avgRange * 0.6) {
          break;
        }

        const dropSlice = closed.slice(baseEnd + 1, Math.min(closed.length, baseEnd + 4));
        const postLow = Math.min(...dropSlice.map((c) => c.low));
        const dropConfirmed = dropSlice.some((c) => c.close < baseLow);
        if (!dropConfirmed) continue;

        const afterIdx = baseEnd + 3;
        const laterCandles = afterIdx < closed.length ? closed.slice(afterIdx) : [];
        const swept = laterCandles.some((c) => c.high > baseHigh + pip * 4);
        const touched = laterCandles.some((c) => c.high >= baseLow);

        if (pass.requireStrictFresh && touched) continue;
        if (!pass.requireStrictFresh && swept) continue;

        const latestClose = closed[closed.length - 1].close;
        if (latestClose >= baseHigh + pip * 2) continue;

        const minExtreme = Math.min(postLow, ...laterCandles.map((c) => c.low));
        const setup = buildFtrSetup({
          pair,
          timeframe,
          direction: 'SELL',
          snrLevel,
          breakoutTime: closed[b].time,
          baseStartTime: closed[baseStart].time,
          baseEndTime: closed[baseEnd].time,
          zoneHigh: baseHigh,
          zoneLow: baseLow,
          postBreakoutExtreme: minExtreme,
          avgRange,
          nowIso,
        });

        candidates.push({ score: b + (touched ? 0 : 20), setup, baseEndTime: closed[baseEnd].time });
        break;
      }
    }

    const lockable = candidates.filter((c) => isLockable(c.setup, c.baseEndTime));
    if (lockable.length > 0) {
      lockable.sort((a, b) => b.score - a.score);
      return lockable[0].setup;
    }
  }

  // No valid fresh structural FTR found. Return null cleanly instead of fabricating a fallback zone.
  return null;
}

export interface AdvanceResult {
  nextSetup: FtrSetup | null;
  closedRecord: ClosedSetupRecord | null;
  changed: boolean;
  /** True when this step armed breakeven (+50 pips) for the first time. */
  beJustArmed?: boolean;
}

/**
 * Pure Non-Repainting Lock State Machine:
 * - Never modifies zone/entry/SL/TP of an already locked setup.
 * - Transitions WAITING_FTB -> ACTIVE once price touches the FTR zone (FTB).
 * - Unlocks ONLY when price hits SL (LOSS), TP (WIN), or exceeds TP before ever entering (MISSED_TP).
 */
export function advanceLockedSetup(
  setup: FtrSetup | null,
  livePrice: number,
  nowIso: string = new Date().toISOString(),
): AdvanceResult {
  if (!setup) {
    return { nextSetup: null, closedRecord: null, changed: false };
  }

  let current = setup;
  let changed = false;

  // Step 1: Check FTB (First Time Back) entry trigger
  if (current.status === 'WAITING_FTB') {
    const inZone = livePrice >= current.zoneLow && livePrice <= current.zoneHigh;
    const gappedThroughZone =
      current.direction === 'BUY'
        ? livePrice < current.zoneLow
        : livePrice > current.zoneHigh;

    if (inZone || gappedThroughZone) {
      current = {
        ...current,
        status: 'ACTIVE',
        zoneFresh: false,
        enteredAt: nowIso,
        sopChecklist: {
          ...current.sopChecklist,
          ftbTriggered: true,
        },
      };
      changed = true;
    } else {
      // Price hit TP without ever returning for FTB — unlock cleanly without fake win
      const missedTp =
        current.direction === 'BUY'
          ? livePrice >= current.takeProfit
          : livePrice <= current.takeProfit;
      if (missedTp) {
        return {
          nextSetup: null,
          closedRecord: {
            id: current.id,
            pair: current.pair,
            timeframe: current.timeframe,
            riskTier: current.riskTier ?? getRiskTierForTimeframe(current.timeframe),
            riskLabel: current.riskLabel ?? getRiskLabelForTimeframe(current.timeframe),
            direction: current.direction,
            pattern: current.pattern,
            entryPrice: current.entryPrice,
            stopLoss: current.stopLoss,
            takeProfit: current.takeProfit,
            zoneLow: current.zoneLow,
            zoneHigh: current.zoneHigh,
            closePrice: roundPrice(current.pair, livePrice),
            outcome: 'MISSED_TP',
            pips: 0,
            riskReward: current.riskReward,
            openedAt: current.createdAt,
            closedAt: nowIso,
          },
          changed: true,
        };
      }
      return { nextSetup: current, closedRecord: null, changed: false };
    }
  }

  // Step 2: Active setup — check Stop Loss / Take Profit, with BE (+50 pips) management.
  const baseRecord = {
    id: current.id,
    pair: current.pair,
    timeframe: current.timeframe,
    riskTier: current.riskTier ?? getRiskTierForTimeframe(current.timeframe),
    riskLabel: current.riskLabel ?? getRiskLabelForTimeframe(current.timeframe),
    direction: current.direction,
    pattern: current.pattern,
    entryPrice: current.entryPrice,
    stopLoss: current.stopLoss,
    takeProfit: current.takeProfit,
    zoneLow: current.zoneLow,
    zoneHigh: current.zoneHigh,
    riskReward: current.riskReward,
    openedAt: current.enteredAt ?? current.createdAt,
    closedAt: nowIso,
  };

  const isBuy = current.direction === 'BUY';
  let beJustArmed = false;

  if (!current.beArmed) {
    const favourablePips = priceDiffToPips(
      current.pair,
      isBuy ? livePrice - current.entryPrice : current.entryPrice - livePrice,
    );
    if (favourablePips >= BE_TRIGGER_PIPS - 1e-9) {
      const armedAt = Date.parse(nowIso);
      current = {
        ...current,
        beArmed: true,
        beArmedAt: Number.isFinite(armedAt) ? armedAt : Date.now(),
      };
      beJustArmed = true;
      changed = true;
    }
  }

  if (current.beArmed) {
    // SL is now at entry: a return to entry closes at BE (0 pips); TP stays the original TP.
    const backToEntry = isBuy ? livePrice <= current.entryPrice : livePrice >= current.entryPrice;
    const hitTpAfterBe = isBuy ? livePrice >= current.takeProfit : livePrice <= current.takeProfit;
    if (backToEntry) {
      return {
        nextSetup: null,
        closedRecord: {
          ...baseRecord,
          closePrice: current.entryPrice,
          outcome: 'BE',
          pips: 0,
          beArmed: true,
        },
        changed: true,
      };
    }
    if (hitTpAfterBe) {
      return {
        nextSetup: null,
        closedRecord: {
          ...baseRecord,
          closePrice: current.takeProfit,
          outcome: 'WIN',
          pips: Math.abs(current.rewardPips),
          beArmed: true,
        },
        changed: true,
      };
    }
    return { nextSetup: current, closedRecord: null, changed, beJustArmed };
  }

  const hitSl =
    current.direction === 'BUY'
      ? livePrice <= current.stopLoss
      : livePrice >= current.stopLoss;
  const hitTp =
    current.direction === 'BUY'
      ? livePrice >= current.takeProfit
      : livePrice <= current.takeProfit;

  if (hitSl) {
    return {
      nextSetup: null,
      closedRecord: {
        ...baseRecord,
        closePrice: current.stopLoss,
        outcome: 'LOSS',
        pips: -Math.abs(current.riskPips),
      },
      changed: true,
    };
  }

  if (hitTp) {
    return {
      nextSetup: null,
      closedRecord: {
        ...baseRecord,
        closePrice: current.takeProfit,
        outcome: 'WIN',
        pips: Math.abs(current.rewardPips),
      },
      changed: true,
    };
  }

  return { nextSetup: current, closedRecord: null, changed };
}

/**
 * Computes floating P&L pips for an active setup (0 while still waiting FTB).
 */
export function calculateFloatingPips(setup: FtrSetup | null, livePrice: number): number {
  if (!setup || setup.status !== 'ACTIVE') return 0;
  const diff =
    setup.direction === 'BUY'
      ? livePrice - setup.entryPrice
      : setup.entryPrice - livePrice;
  return priceDiffToPips(setup.pair, diff);
}

/**
 * Adds a closed setup record to the rolling history ledger (newest first, capped at MAX_STORED_HISTORY).
 */
export function appendClosedHistory(
  history: ClosedSetupRecord[],
  record: ClosedSetupRecord,
): ClosedSetupRecord[] {
  if (history.some((item) => item.id === record.id && item.closedAt === record.closedAt)) {
    return history;
  }
  return [record, ...history].slice(0, MAX_STORED_HISTORY);
}

/**
 * Returns the 5 latest completed setups (optionally filtered by pair).
 */
export function getLatestFiveHistory(
  history: ClosedSetupRecord[],
  pairFilter: 'ALL' | PairKey = 'ALL',
  tierFilter: 'ALL' | RiskTier = 'ALL',
): ClosedSetupRecord[] {
  const filtered = history.filter((item) => {
    if (pairFilter !== 'ALL' && item.pair !== pairFilter) return false;
    if (tierFilter !== 'ALL') {
      const tier = item.riskTier ?? getRiskTierForTimeframe(item.timeframe);
      if (tier !== tierFilter) return false;
    }
    return true;
  });
  return filtered.slice(0, MAX_DISPLAY_HISTORY);
}

/**
 * Computes Daily Winrate, Monthly Winrate, and Pips Win accurately from closed trades.
 * Excludes MISSED_TP from win/loss denominator.
 */
export function calculateWinrateStats(
  history: ClosedSetupRecord[],
  referenceDate: Date = new Date(),
  pairFilter: 'ALL' | PairKey = 'ALL',
  tierFilter: 'ALL' | RiskTier = 'ALL',
): WinrateStats {
  const items = history.filter((r) => {
    if (pairFilter !== 'ALL' && r.pair !== pairFilter) return false;
    if (tierFilter !== 'ALL') {
      const tier = r.riskTier ?? getRiskTierForTimeframe(r.timeframe);
      if (tier !== tierFilter) return false;
    }
    return true;
  });

  const dayKey = `${referenceDate.getFullYear()}-${String(referenceDate.getMonth() + 1).padStart(2, '0')}-${String(referenceDate.getDate()).padStart(2, '0')}`;
  const monthKey = `${referenceDate.getFullYear()}-${String(referenceDate.getMonth() + 1).padStart(2, '0')}`;

  let dailyWins = 0;
  let dailyLosses = 0;
  let dailyBreakevens = 0;
  let dailyPips = 0;

  let monthlyWins = 0;
  let monthlyLosses = 0;
  let monthlyBreakevens = 0;
  let monthlyPips = 0;

  let totalPipsWin = 0;
  let totalNetPips = 0;

  for (const rec of items) {
    if (rec.outcome === 'MISSED_TP') continue;
    const d = new Date(rec.closedAt);
    const recDay = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const recMonth = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;

    totalNetPips += rec.pips;
    if (rec.outcome === 'WIN') {
      totalPipsWin += Math.max(0, rec.pips);
    }

    if (recDay === dayKey) {
      if (rec.outcome === 'WIN') dailyWins += 1;
      if (rec.outcome === 'LOSS') dailyLosses += 1;
      if (rec.outcome === 'BE') dailyBreakevens += 1;
      dailyPips += rec.pips;
    }

    if (recMonth === monthKey) {
      if (rec.outcome === 'WIN') monthlyWins += 1;
      if (rec.outcome === 'LOSS') monthlyLosses += 1;
      if (rec.outcome === 'BE') monthlyBreakevens += 1;
      monthlyPips += rec.pips;
    }
  }

  const dailyTotal = dailyWins + dailyLosses;
  const monthlyTotal = monthlyWins + monthlyLosses;

  return {
    dailyTotal,
    dailyWins,
    dailyLosses,
    dailyWinrate: dailyTotal > 0 ? Number(((dailyWins / dailyTotal) * 100).toFixed(1)) : 0,
    dailyPips: Number(dailyPips.toFixed(1)),
    dailyBreakevens,
    monthlyTotal,
    monthlyWins,
    monthlyLosses,
    monthlyWinrate: monthlyTotal > 0 ? Number(((monthlyWins / monthlyTotal) * 100).toFixed(1)) : 0,
    monthlyPips: Number(monthlyPips.toFixed(1)),
    monthlyBreakevens,
    totalPipsWin: Number(totalPipsWin.toFixed(1)),
    totalNetPips: Number(totalNetPips.toFixed(1)),
  };
}

/**
 * Kawalan Modal (Risk Management & Lot Size Calculator) for XAUUSD & WTI.
 * Both XAUUSD (100 oz, $0.10 pip) and WTI (1,000 bbl, $0.01 pip) yield $10 per pip per 1.00 standard lot.
 */
export function calculatePositionSize(
  config: RiskConfig,
  riskPips: number,
  rewardPips: number,
): PositionCalculation {
  const safeBalance = Math.max(0, Number.isFinite(config.accountBalance) ? config.accountBalance : 0);
  const safeRiskPct = Math.max(0.1, Math.min(20, Number.isFinite(config.riskPercent) ? config.riskPercent : 1));
  const safeRiskPips = Math.max(1, riskPips);
  const safeRewardPips = Math.max(0, rewardPips);

  const pipValuePerLot = 10;
  const riskAmount = Number(((safeBalance * safeRiskPct) / 100).toFixed(2));
  const rawLots = riskAmount / (safeRiskPips * pipValuePerLot);
  const lotSize = Math.max(0.01, Number(rawLots.toFixed(2)));
  const potentialProfit = Number((lotSize * safeRewardPips * pipValuePerLot).toFixed(2));
  const riskReward = Number((safeRewardPips / safeRiskPips).toFixed(2));

  return {
    riskAmount,
    potentialProfit,
    lotSize,
    pipValuePerLot,
    riskReward,
  };
}

/**
 * Deterministic initial seed state so users immediately see 5 realistic historical FTR setups
 * with daily/monthly winrate and pips win calculated cleanly on first load.
 */
export function createSeedState(now: Date = new Date()): AppPersistedState {
  const isoAgo = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString();

  const seedHistory: ClosedSetupRecord[] = [
    {
      id: 'SEED-XAUUSD-BUY-01',
      pair: 'XAUUSD',
      timeframe: 'M5',
      direction: 'BUY',
      pattern: 'DBR',
      entryPrice: 3624.80,
      stopLoss: 3622.20,
      takeProfit: 3631.40,
      closePrice: 3631.40,
      outcome: 'WIN',
      pips: 66.0,
      riskReward: 2.54,
      openedAt: isoAgo(140),
      closedAt: isoAgo(95),
    },
    {
      id: 'SEED-WTI-SELL-02',
      pair: 'WTI',
      timeframe: 'M5',
      direction: 'SELL',
      pattern: 'RBD',
      entryPrice: 81.240,
      stopLoss: 81.420,
      takeProfit: 80.790,
      closePrice: 80.790,
      outcome: 'WIN',
      pips: 45.0,
      riskReward: 2.5,
      openedAt: isoAgo(260),
      closedAt: isoAgo(205),
    },
    {
      id: 'SEED-XAUUSD-SELL-03',
      pair: 'XAUUSD',
      timeframe: 'M15',
      direction: 'SELL',
      pattern: 'RBD',
      entryPrice: 3638.50,
      stopLoss: 3640.90,
      takeProfit: 3632.50,
      closePrice: 3640.90,
      outcome: 'LOSS',
      pips: -24.0,
      riskReward: 2.5,
      openedAt: isoAgo(390),
      closedAt: isoAgo(330),
    },
    {
      id: 'SEED-WTI-BUY-04',
      pair: 'WTI',
      timeframe: 'M15',
      direction: 'BUY',
      pattern: 'DBR',
      entryPrice: 80.150,
      stopLoss: 79.970,
      takeProfit: 80.690,
      closePrice: 80.690,
      outcome: 'WIN',
      pips: 54.0,
      riskReward: 3.0,
      openedAt: isoAgo(1560), // ~1 day ago (monthly stats)
      closedAt: isoAgo(1490),
    },
    {
      id: 'SEED-XAUUSD-BUY-05',
      pair: 'XAUUSD',
      timeframe: 'M5',
      direction: 'BUY',
      pattern: 'DBR',
      entryPrice: 3616.20,
      stopLoss: 3613.70,
      takeProfit: 3622.70,
      closePrice: 3622.70,
      outcome: 'WIN',
      pips: 65.0,
      riskReward: 2.6,
      openedAt: isoAgo(2880), // ~2 days ago (monthly stats)
      closedAt: isoAgo(2810),
    },
  ];

  return {
    version: 3,
    slots: createEmptySlots(),
    pairs: {
      XAUUSD: { lockedSetup: null, lastScannedCandleTime: 0 },
      WTI: { lockedSetup: null, lastScannedCandleTime: 0 },
    },
    history: seedHistory,
    riskConfig: {
      accountBalance: 2500,
      riskPercent: 1.5,
    },
  };
}

// ---------------------------------------------------------------------------
// H1 Close-Line Swing BO Direction (verified backtest rule: H1 direction filter)
// Port of Bonker analyzeTimeframe(H1): direction = latest decisive close-line
// swing BO on CLOSED H1 bars (close beyond tip-area wick by 5 pips), using the
// same 350-bar window and 2-decimal rounding as the backtest reference.
// ---------------------------------------------------------------------------

export type H1Direction = SetupDirection | null;

export const H1_SECONDS = 3600;
export const H1_DIRECTION_WINDOW = 350;
const H1_PIVOT_NEIGHBORHOOD = 2;
const H1_DECISIVE_BO_PIPS = 5;

export const BE_TRIGGER_PIPS = 50;

interface H1Bar {
  high: number;
  low: number;
  close: number;
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}

function h1NeighborhoodWick(
  candles: readonly H1Bar[],
  centerIdx: number,
  type: 'R' | 'S',
  maxIdxInclusive: number,
): number {
  const lo = Math.max(0, centerIdx - H1_PIVOT_NEIGHBORHOOD);
  const hi = Math.min(candles.length - 1, maxIdxInclusive, centerIdx + H1_PIVOT_NEIGHBORHOOD);
  if (type === 'R') {
    let highest = candles[centerIdx].high;
    for (let k = lo; k <= hi; k++) if (candles[k].high > highest) highest = candles[k].high;
    return highest;
  }
  let lowest = candles[centerIdx].low;
  for (let k = lo; k <= hi; k++) if (candles[k].low < lowest) lowest = candles[k].low;
  return lowest;
}

interface H1Pivot {
  index: number;
  type: 'R' | 'S';
}

function detectH1CloseLinePivots(candles: readonly H1Bar[]): H1Pivot[] {
  if (candles.length < 3) return [];
  const pivots: H1Pivot[] = [];
  let slope: -1 | 0 | 1 = 0;
  let extremeIdx = 0;

  for (let i = 1; i < candles.length; i++) {
    const diff = candles[i].close - candles[i - 1].close;
    if (Math.abs(diff) < 1e-9) continue;
    const stepDir: -1 | 1 = diff > 0 ? 1 : -1;
    if (slope === 0) {
      slope = stepDir;
      extremeIdx = i;
      continue;
    }
    if (stepDir === slope) {
      extremeIdx = i;
    } else {
      pivots.push({ index: extremeIdx, type: slope === 1 ? 'R' : 'S' });
      slope = stepDir;
      extremeIdx = i;
    }
  }
  return pivots;
}

/**
 * Returns only CLOSED H1 bars (bar open time + 1h <= nowSec), oldest first.
 */
export function getClosedH1Candles(candles: readonly Candle[], nowSec: number = Math.floor(Date.now() / 1000)): Candle[] {
  return candles
    .filter((c) => Number.isFinite(c.time) && c.time + H1_SECONDS <= nowSec)
    .slice()
    .sort((a, b) => a.time - b.time);
}

/**
 * Strictly causal H1 direction: direction of the latest decisive close-line swing
 * breakout on CLOSED H1 candles. Returns null when no decisive H1 BO exists yet.
 */
export function computeH1Direction(
  h1Candles: readonly Candle[],
  pair: PairKey,
  nowSec: number = Math.floor(Date.now() / 1000),
): H1Direction {
  const closed = getClosedH1Candles(h1Candles, nowSec).slice(-H1_DIRECTION_WINDOW);
  const bars: H1Bar[] = closed.map((c) => ({ high: round2(c.high), low: round2(c.low), close: round2(c.close) }));
  const pivots = detectH1CloseLinePivots(bars);
  if (bars.length < 3 || pivots.length < 2) return null;

  const pip = getPipSize(pair);
  const decisiveMargin = pip * H1_DECISIVE_BO_PIPS - 1e-9;

  let latestR: H1Pivot | null = null;
  let latestS: H1Pivot | null = null;
  let pivotCursor = 0;
  const brokenR = new Set<number>();
  const brokenS = new Set<number>();
  let direction: H1Direction = null;

  for (let i = 0; i < bars.length; i++) {
    while (pivotCursor < pivots.length && pivots[pivotCursor].index < i - 1) {
      const p = pivots[pivotCursor];
      if (p.type === 'R') latestR = p;
      else latestS = p;
      pivotCursor++;
    }
    const close = bars[i].close;

    if (latestR && !brokenR.has(latestR.index) && latestS) {
      const rTipWick = h1NeighborhoodWick(bars, latestR.index, 'R', i - 1);
      if (close >= rTipWick + decisiveMargin) {
        direction = 'BUY';
        brokenR.add(latestR.index);
      }
    }

    if (latestS && !brokenS.has(latestS.index) && latestR) {
      const sTipWick = h1NeighborhoodWick(bars, latestS.index, 'S', i - 1);
      if (close <= sTipWick - decisiveMargin) {
        direction = 'SELL';
        brokenS.add(latestS.index);
      }
    }
  }

  return direction;
}

/**
 * H1 direction filter: a new FTR setup may lock only when its direction equals
 * the H1 direction. If H1 is null, wait (no lock).
 */
export function isSetupAlignedWithH1(direction: SetupDirection, h1Direction: H1Direction): boolean {
  return h1Direction !== null && direction === h1Direction;
}

/** Effective stop: entry price once BE (+50 pips) is armed, otherwise the original SL. */
export function getEffectiveStopLoss(setup: Pick<FtrSetup, 'beArmed' | 'entryPrice' | 'stopLoss'>): number {
  return setup.beArmed ? setup.entryPrice : setup.stopLoss;
}

