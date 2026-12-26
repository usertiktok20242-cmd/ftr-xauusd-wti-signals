/**
 * FTR Signal Desk extras (pure helpers, shared by server + UI + tests):
 *  - Lot / 0.01-layer recommendation from a risk amount in USC
 *  - USD red (High impact) news ±30 min window
 *  - History merge (client backup restore) + CSV export
 *  - Malay Telegram messages for FTB entry & Missed TP
 */
import { getPipSize, getRiskLabelForTimeframe, getRiskTierForTimeframe, formatPrice } from './ftrEngine.js';
import type { ClosedSetupRecord, FtrSetup, PairKey, RiskTier, SetupOutcome } from './types.js';

// ---------------------------------------------------------------------------
// Lot / layer recommendation
// ---------------------------------------------------------------------------

export const DEFAULT_RISK_USC = 200;
export const REFERENCE_RISK_USC = 500;

export function sanitizeRiskUsc(input: unknown, fallback = DEFAULT_RISK_USC): number {
  const n = typeof input === 'string' ? Number(input.trim()) : Number(input);
  if (!Number.isFinite(n) || n <= 0) return fallback;
  return Math.round(Math.min(1_000_000, Math.max(1, n)) * 100) / 100;
}

/**
 * USC lost per 1.00 price move for 0.01 lot.
 * XAUUSDc (cent): 0.01 lot = 1.00 USC per 1.00 price move (0.10 USC / pip).
 * WTI standard CFD: 1.00 lot = 1,000 bbl => $10 per 0.01 pip => 0.01 lot ≈ $0.10/pip = 10 USC/pip
 *   => 1,000 USC per 1.00 price move per 0.01 lot.
 */
export function uscPerPriceUnitPer001Lot(pair: PairKey): number {
  return pair === 'XAUUSD' ? 1 : 1000;
}

export interface LotRecommendation {
  pair: PairKey;
  riskUsc: number;
  slDistance: number; // price units, conservative (outer zone edge -> SL)
  slPips: number;
  recommendedLot: number;
  layerCount001: number;
  minLotClamped: boolean; // true when the computed lot was below 0.01 and clamped up
  estRiskUsc: number; // estimated loss at SL with recommendedLot
  accountLabel: string;
}

/**
 * Conservative SL distance: from the outer entry-zone edge furthest from SL
 * (BUY: zoneHigh -> SL, SELL: zoneLow -> SL), so a fill anywhere in the zone
 * never risks more than the target.
 */
export function conservativeSlDistance(
  setup: Pick<FtrSetup, 'direction' | 'zoneLow' | 'zoneHigh' | 'entryPrice' | 'stopLoss'>,
): number {
  const edge = setup.direction === 'BUY' ? setup.zoneHigh : setup.zoneLow;
  const fromEdge = Number.isFinite(edge) ? Math.abs(edge - setup.stopLoss) : 0;
  const fromEntry = Math.abs(setup.entryPrice - setup.stopLoss);
  return Math.max(fromEdge, fromEntry);
}

export function recommendLot(
  pair: PairKey,
  slDistance: number,
  riskUsc: number = DEFAULT_RISK_USC,
): LotRecommendation {
  const risk = sanitizeRiskUsc(riskUsc);
  const dist = Number.isFinite(slDistance) && slDistance > 0 ? slDistance : 0;
  const per001 = uscPerPriceUnitPer001Lot(pair);
  const rawLot = dist > 0 ? risk / (dist * per001 * 100) : 0;
  // Round DOWN to 0.01 steps so risk never exceeds target; clamp at broker minimum 0.01.
  const floored = Math.floor(rawLot * 100 + 1e-9) / 100;
  const recommendedLot = Math.max(0.01, floored);
  const layerCount001 = Math.max(1, Math.round(recommendedLot / 0.01));
  const slPips = Number((dist / getPipSize(pair)).toFixed(1));
  return {
    pair,
    riskUsc: risk,
    slDistance: Number(dist.toFixed(3)),
    slPips,
    recommendedLot: Number(recommendedLot.toFixed(2)),
    layerCount001,
    minLotClamped: floored < 0.01,
    estRiskUsc: Number((recommendedLot * 100 * dist * per001).toFixed(2)),
    accountLabel: pair === 'XAUUSD' ? 'XAUUSDc (akaun sen)' : 'WTI standard (anggaran)',
  };
}

export function recommendLotForSetup(
  setup: Pick<FtrSetup, 'pair' | 'direction' | 'zoneLow' | 'zoneHigh' | 'entryPrice' | 'stopLoss'>,
  riskUsc: number = DEFAULT_RISK_USC,
): LotRecommendation {
  return recommendLot(setup.pair, conservativeSlDistance(setup), riskUsc);
}

export function formatLotRecommendationLine(rec: LotRecommendation): string {
  const lot = rec.recommendedLot.toFixed(2);
  const clamp = rec.minLotClamped ? ' · lot minimum 0.01 (risiko sebenar lebih tinggi)' : '';
  if (rec.pair === 'XAUUSD') {
    return `Risiko ${rec.riskUsc} USC → Cadangan Lot: ${lot} lot (${rec.layerCount001} layer × 0.01) · SL ${rec.slPips.toFixed(1)} pip${clamp}`;
  }
  return `Risiko ${rec.riskUsc} USC → Cadangan Lot WTI: ${lot} lot standard (${rec.layerCount001} × 0.01) · SL ${rec.slPips.toFixed(1)} pip · anggaran 0.01 lot ≈ 10 USC/pip${clamp}`;
}

// ---------------------------------------------------------------------------
// USD red news (±30 minutes)
// ---------------------------------------------------------------------------

export const NEWS_WINDOW_MS = 30 * 60_000;

export interface UsdNewsEvent {
  title: string;
  timeMs: number; // unix ms (UTC epoch)
  timeMyt: string; // formatted MYT
}

export function formatMyt(ms: number): string {
  const d = new Date(ms + 8 * 3600_000);
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm} ${hh}:${mi} MYT`;
}

/** Parse ForexFactory weekly JSON; keep only USD + High impact events with a valid timestamp. */
export function parseUsdHighImpactEvents(raw: unknown): UsdNewsEvent[] {
  if (!Array.isArray(raw)) return [];
  const out: UsdNewsEvent[] = [];
  for (const item of raw) {
    const e = item as { title?: unknown; country?: unknown; impact?: unknown; date?: unknown };
    if (!e || typeof e !== 'object') continue;
    if (String(e.country ?? '').toUpperCase() !== 'USD') continue;
    if (String(e.impact ?? '').toLowerCase() !== 'high') continue;
    const t = typeof e.date === 'string' ? Date.parse(e.date) : NaN;
    if (!Number.isFinite(t)) continue;
    out.push({ title: String(e.title ?? 'USD High Impact'), timeMs: t, timeMyt: formatMyt(t) });
  }
  const seen = new Set<string>();
  return out
    .sort((a, b) => a.timeMs - b.timeMs)
    .filter((e) => {
      const k = `${e.timeMs}|${e.title}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}

export interface NewsStatus {
  available: boolean;
  blocked: boolean;
  windowMinutes: number;
  activeEvent: (UsdNewsEvent & { minutesSince: number }) | null;
  nextEvent: (UsdNewsEvent & { minutesUntil: number }) | null;
  previousEvent: (UsdNewsEvent & { minutesSince: number }) | null;
  upcoming: UsdNewsEvent[];
  fetchedAt: string | null;
  source: string;
  note?: string;
}

/** Parse TradingView economic calendar JSON ({ result: [...] } or a bare array); keep US + importance 1 (High / red). */
export function parseTradingViewUsdHighImpactEvents(raw: unknown): UsdNewsEvent[] {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === 'object' && Array.isArray((raw as { result?: unknown }).result)
      ? ((raw as { result: unknown[] }).result)
      : null;
  if (!list) return [];
  const out: UsdNewsEvent[] = [];
  for (const item of list) {
    const e = item as { title?: unknown; country?: unknown; currency?: unknown; importance?: unknown; date?: unknown };
    if (!e || typeof e !== 'object') continue;
    const country = String(e.country ?? '').toUpperCase();
    const currency = String(e.currency ?? '').toUpperCase();
    if (country !== 'US' && currency !== 'USD') continue;
    if (country && country !== 'US') continue;
    if (Number(e.importance) !== 1) continue;
    const t = typeof e.date === 'string' ? Date.parse(e.date) : typeof e.date === 'number' ? e.date : NaN;
    if (!Number.isFinite(t)) continue;
    out.push({ title: String(e.title ?? 'USD High Impact'), timeMs: t, timeMyt: formatMyt(t) });
  }
  return dedupeNews(out);
}

function dedupeNews(events: UsdNewsEvent[]): UsdNewsEvent[] {
  const seen = new Set<string>();
  return events
    .sort((a, b) => a.timeMs - b.timeMs)
    .filter((e) => {
      const k = `${e.timeMs}|${e.title}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}

export const NEWS_LOOKBACK_MS = 24 * 3600_000;
/** Look ahead far enough to include the next red-news cluster across holiday weeks (covers the requested +7d window). */
export const NEWS_LOOKAHEAD_MS = 21 * 86400_000;

export function tradingViewCalendarUrl(nowMs: number): string {
  const from = new Date(nowMs - NEWS_LOOKBACK_MS).toISOString();
  const to = new Date(nowMs + NEWS_LOOKAHEAD_MS).toISOString();
  return `https://economic-calendar.tradingview.com/events?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&countries=US`;
}

export const TRADINGVIEW_CALENDAR_HEADERS: Record<string, string> = {
  Origin: 'https://www.tradingview.com',
  Referer: 'https://www.tradingview.com/',
  Accept: 'application/json',
  'User-Agent': 'Mozilla/5.0',
};

export const FOREXFACTORY_CALENDAR_URLS = [
  'https://nfs.faireconomy.media/ff_calendar_thisweek.json',
  'https://nfs.faireconomy.media/ff_calendar_nextweek.json',
];

export type NewsJsonFetcher = (
  url: string,
  headers: Record<string, string>,
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;

export interface UsdNewsLoadResult {
  ok: boolean;
  source: string;
  events: UsdNewsEvent[];
  errors: string[];
}

function isTradingViewPayload(data: unknown): boolean {
  if (Array.isArray(data)) return true;
  return Boolean(data && typeof data === 'object' && Array.isArray((data as { result?: unknown }).result));
}

/**
 * Load USD high-impact events. TradingView is primary; ForexFactory is the fallback.
 * A HTTP 200 with a valid payload wins even when that window has zero red events.
 * Never throws: if both sources fail, ok is false and the caller keeps its cache.
 */
export async function loadUsdRedNews(fetcher: NewsJsonFetcher, nowMs = Date.now()): Promise<UsdNewsLoadResult> {
  const errors: string[] = [];
  try {
    const res = await fetcher(tradingViewCalendarUrl(nowMs), TRADINGVIEW_CALENDAR_HEADERS);
    if (!res.ok) {
      errors.push(`TradingView HTTP ${res.status}`);
    } else {
      const data = await res.json();
      if (!isTradingViewPayload(data)) {
        errors.push('TradingView payload tidak sah');
      } else {
        return {
          ok: true,
          source: 'TradingView economic calendar (USD High impact)',
          events: parseTradingViewUsdHighImpactEvents(data),
          errors,
        };
      }
    }
  } catch (err) {
    errors.push(`TradingView ${err instanceof Error ? err.message : String(err)}`);
  }

  const collected: UsdNewsEvent[] = [];
  let ffOk = 0;
  for (const url of FOREXFACTORY_CALENDAR_URLS) {
    try {
      const res = await fetcher(url, { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' });
      if (!res.ok) {
        errors.push(`ForexFactory HTTP ${res.status}`);
        if (url === FOREXFACTORY_CALENDAR_URLS[0]) break;
        continue;
      }
      const data = await res.json();
      if (!Array.isArray(data)) {
        errors.push('ForexFactory payload tidak sah');
        if (url === FOREXFACTORY_CALENDAR_URLS[0]) break;
        continue;
      }
      collected.push(...parseUsdHighImpactEvents(data));
      ffOk += 1;
    } catch (err) {
      errors.push(`ForexFactory ${err instanceof Error ? err.message : String(err)}`);
      if (url === FOREXFACTORY_CALENDAR_URLS[0]) break;
    }
  }
  if (ffOk > 0) {
    return {
      ok: true,
      source: 'ForexFactory weekly JSON (USD High impact)',
      events: dedupeNews(collected),
      errors,
    };
  }
  return { ok: false, source: '', events: [], errors };
}

export function computeNewsStatus(
  events: UsdNewsEvent[],
  nowMs: number,
  opts: { available: boolean; fetchedAt?: string | null; note?: string; source?: string } = { available: true },
): NewsStatus {
  const sorted = [...events].sort((a, b) => a.timeMs - b.timeMs);
  const hit = sorted.find((e) => Math.abs(nowMs - e.timeMs) <= NEWS_WINDOW_MS) ?? null;
  const next = sorted.find((e) => e.timeMs > nowMs) ?? null;
  const prevList = sorted.filter((e) => e.timeMs <= nowMs);
  const prev = prevList.length ? prevList[prevList.length - 1] : null;
  return {
    available: opts.available,
    blocked: Boolean(opts.available && hit),
    windowMinutes: 30,
    activeEvent: hit ? { ...hit, minutesSince: Math.round((nowMs - hit.timeMs) / 60_000) } : null,
    nextEvent: next ? { ...next, minutesUntil: Math.round((next.timeMs - nowMs) / 60_000) } : null,
    previousEvent: prev ? { ...prev, minutesSince: Math.round((nowMs - prev.timeMs) / 60_000) } : null,
    upcoming: sorted.filter((e) => e.timeMs >= nowMs - NEWS_WINDOW_MS).slice(0, 12),
    fetchedAt: opts.fetchedAt ?? null,
    source: opts.source || 'TradingView economic calendar (USD High impact)',
    ...(opts.note ? { note: opts.note } : {}),
  };
}

// ---------------------------------------------------------------------------
// History merge + CSV
// ---------------------------------------------------------------------------

const OUTCOMES: SetupOutcome[] = ['WIN', 'LOSS', 'MISSED_TP', 'BE'];

export function sanitizeHistoryRecord(raw: unknown): ClosedSetupRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const pair = r.pair === 'XAUUSD' || r.pair === 'WTI' ? r.pair : null;
  const tf = r.timeframe === 'M1' || r.timeframe === 'M5' || r.timeframe === 'M15' ? r.timeframe : null;
  const dir = r.direction === 'BUY' || r.direction === 'SELL' ? r.direction : null;
  const outcome = OUTCOMES.includes(r.outcome as SetupOutcome) ? (r.outcome as SetupOutcome) : null;
  if (typeof r.id !== 'string' || !r.id || r.id.length > 200 || !pair || !tf || !dir || !outcome) return null;
  if (typeof r.closedAt !== 'string' || !Number.isFinite(Date.parse(r.closedAt))) return null;
  const num = (v: unknown, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const rec: ClosedSetupRecord = {
    id: r.id,
    pair,
    timeframe: tf,
    riskTier: r.riskTier === 'low' || r.riskTier === 'high' ? (r.riskTier as RiskTier) : getRiskTierForTimeframe(tf),
    riskLabel: typeof r.riskLabel === 'string' ? r.riskLabel.slice(0, 60) : getRiskLabelForTimeframe(tf),
    direction: dir,
    pattern: r.pattern === 'RBD' ? 'RBD' : 'DBR',
    entryPrice: num(r.entryPrice),
    stopLoss: num(r.stopLoss),
    takeProfit: num(r.takeProfit),
    closePrice: num(r.closePrice),
    outcome,
    pips: outcome === 'MISSED_TP' || outcome === 'BE' ? 0 : num(r.pips),
    riskReward: num(r.riskReward),
    openedAt: typeof r.openedAt === 'string' ? r.openedAt : r.closedAt,
    closedAt: r.closedAt,
  };
  if (typeof r.beArmed === 'boolean') rec.beArmed = r.beArmed;
  if (typeof r.zoneLow === 'number' && Number.isFinite(r.zoneLow)) rec.zoneLow = r.zoneLow;
  if (typeof r.zoneHigh === 'number' && Number.isFinite(r.zoneHigh)) rec.zoneHigh = r.zoneHigh;
  return rec;
}

/** Union by setup id (server record wins on conflict), newest first, capped. */
export function mergeHistory(
  serverHistory: ClosedSetupRecord[],
  incoming: unknown,
  cap = 200,
): { history: ClosedSetupRecord[]; added: number } {
  const byId = new Map<string, ClosedSetupRecord>();
  for (const rec of serverHistory) if (rec && typeof rec.id === 'string') byId.set(rec.id, rec);
  let added = 0;
  if (Array.isArray(incoming)) {
    for (const raw of incoming.slice(0, 1000)) {
      const rec = sanitizeHistoryRecord(raw);
      if (!rec) continue;
      if (!byId.has(rec.id)) {
        byId.set(rec.id, rec);
        added += 1;
      }
    }
  }
  const history = Array.from(byId.values())
    .sort((a, b) => Date.parse(b.closedAt) - Date.parse(a.closedAt))
    .slice(0, cap);
  return { history, added };
}

/** Client-side union used to keep the localStorage backup complete. */
export function unionHistoryLocal(a: ClosedSetupRecord[], b: ClosedSetupRecord[]): ClosedSetupRecord[] {
  return mergeHistory(a, b).history;
}

function csvCell(v: unknown): string {
  const s = String(v ?? '');
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const HISTORY_CSV_HEADER = [
  'ID',
  'Masa (MYT)',
  'Pair',
  'Timeframe',
  'Tier',
  'Arah',
  'Status',
  'Zon Entry',
  'SL',
  'TP',
  'Pips',
  'BE Aktif',
  'Masa Tutup (MYT)',
];

export function outcomeLabelMs(outcome: SetupOutcome): string {
  if (outcome === 'WIN') return 'TP (Win)';
  if (outcome === 'LOSS') return 'SL (Loss)';
  if (outcome === 'BE') return 'BE (0p)';
  return 'Missed TP';
}

export function historyToCsv(history: ClosedSetupRecord[]): string {
  const rows = [HISTORY_CSV_HEADER.join(',')];
  for (const r of history) {
    const tier = r.riskTier ?? getRiskTierForTimeframe(r.timeframe);
    const zone =
      typeof r.zoneLow === 'number' && typeof r.zoneHigh === 'number'
        ? `${formatPrice(r.pair, r.zoneLow)} - ${formatPrice(r.pair, r.zoneHigh)}`
        : `Entry ${formatPrice(r.pair, r.entryPrice)}`;
    const opened = Date.parse(r.openedAt);
    const closed = Date.parse(r.closedAt);
    rows.push(
      [
        r.id,
        Number.isFinite(opened) ? formatMyt(opened) : r.openedAt,
        r.pair,
        r.timeframe,
        tier === 'high' ? 'High Risk (M5)' : 'Low Risk (M15)',
        r.direction,
        outcomeLabelMs(r.outcome),
        zone,
        formatPrice(r.pair, r.stopLoss),
        formatPrice(r.pair, r.takeProfit),
        (r.outcome === 'MISSED_TP' || r.outcome === 'BE' ? 0 : r.pips).toFixed(1),
        r.beArmed ? 'Ya' : 'Tidak',
        Number.isFinite(closed) ? formatMyt(closed) : r.closedAt,
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return '\uFEFF' + rows.join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------------------
// Telegram messages (Malay)
// ---------------------------------------------------------------------------

function esc(text: string): string {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function tierLine(setup: { timeframe: FtrSetup['timeframe']; riskTier?: RiskTier; riskLabel?: string }): string {
  const tier = setup.riskTier ?? getRiskTierForTimeframe(setup.timeframe);
  const label = setup.riskLabel ?? getRiskLabelForTimeframe(setup.timeframe);
  return `${tier === 'high' ? '🔥' : '🛡️'} ${esc(label)} · ${esc(setup.timeframe)}`;
}

export function buildTelegramFtbMessage(setup: FtrSetup, triggerPrice: number, riskUsc = DEFAULT_RISK_USC): string {
  const pairLabel = setup.pair === 'XAUUSD' ? 'XAU/USD' : 'WTI';
  const dirEmoji = setup.direction === 'BUY' ? '🟢' : '🔴';
  const lot = recommendLotForSetup(setup, riskUsc);
  return [
    `✅ <b>FTB Masuk Zon (Entry Aktif) · FTR Signal Desk</b>`,
    ``,
    `<b>Instrumen:</b> ${esc(pairLabel)}`,
    `<b>Tahap Risiko:</b> ${tierLine(setup)}`,
    `<b>Arah:</b> ${dirEmoji} ${esc(setup.direction)} (${esc(setup.pattern)})`,
    `<b>Zon Entry:</b> ${esc(formatPrice(setup.pair, setup.zoneLow))} – ${esc(formatPrice(setup.pair, setup.zoneHigh))}`,
    `<b>Harga Trigger:</b> ${esc(formatPrice(setup.pair, triggerPrice))}`,
    `<b>Entry (Limit):</b> ${esc(formatPrice(setup.pair, setup.entryPrice))}`,
    `<b>SL:</b> ${esc(formatPrice(setup.pair, setup.stopLoss))} (-${setup.riskPips.toFixed(1)} pips)`,
    `<b>TP:</b> ${esc(formatPrice(setup.pair, setup.takeProfit))} (+${setup.rewardPips.toFixed(1)} pips)`,
    `<b>Lot:</b> ${esc(formatLotRecommendationLine(lot))}`,
    ``,
    `BE automatik bila untung +50 pip.`,
  ].join('\n');
}

export function buildTelegramMissedTpMessage(record: ClosedSetupRecord): string {
  const pairLabel = record.pair === 'XAUUSD' ? 'XAU/USD' : 'WTI';
  const dirEmoji = record.direction === 'BUY' ? '🟢' : '🔴';
  const zone =
    typeof record.zoneLow === 'number' && typeof record.zoneHigh === 'number'
      ? `${formatPrice(record.pair, record.zoneLow)} – ${formatPrice(record.pair, record.zoneHigh)}`
      : `Entry ${formatPrice(record.pair, record.entryPrice)}`;
  return [
    `⏭️ <b>Missed TP — Padam Pending Limit · FTR Signal Desk</b>`,
    ``,
    `<b>Instrumen:</b> ${esc(pairLabel)}`,
    `<b>Tahap Risiko:</b> ${tierLine(record)}`,
    `<b>Arah:</b> ${dirEmoji} ${esc(record.direction)} (${esc(record.pattern)})`,
    `<b>Zon Entry:</b> ${esc(zone)}`,
    `<b>TP:</b> ${esc(formatPrice(record.pair, record.takeProfit))}`,
    `<b>Harga Semasa:</b> ${esc(formatPrice(record.pair, record.closePrice))}`,
    ``,
    `⚠️ Harga terus ke TP tanpa kembali ke zon entry. <b>Padam order pending limit</b> yang belum terisi untuk setup ini.`,
  ].join('\n');
}
