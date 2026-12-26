import express, { type Request, type Response } from 'express';
import https from 'node:https';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';
import {
  advanceLockedSetup,
  appendClosedHistory,
  createEmptySlots,
  computeH1Direction,
  detectFreshFtrSetup,
  getClosedH1Candles,
  isSetupAlignedWithH1,
  makeSetupZoneKey,
  formatPips,
  formatPrice,
  getRiskLabelForTimeframe,
  getRiskTierForTimeframe,
  makeSlotKey,
  SCANNER_TIMEFRAMES,
} from './src/lib/ftrEngine.js';
import {
  DEFAULT_RISK_USC,
  REFERENCE_RISK_USC,
  buildTelegramFtbMessage,
  buildTelegramMissedTpMessage,
  computeNewsStatus,
  formatLotRecommendationLine,
  historyToCsv,
  mergeHistory,
  parseUsdHighImpactEvents,
  recommendLotForSetup,
  sanitizeRiskUsc,
  type NewsStatus,
  type UsdNewsEvent,
} from './src/lib/deskExtras.js';
import type {
  ClosedSetupRecord,
  FtrSetup,
  MarketFeedStatus,
  RiskTier,
  SetupDirection,

  ServerFtrState,
  SlotKey,
} from './src/lib/types.js';

dotenv.config();

type PairKey = 'XAUUSD' | 'WTI';
type TimeframeKey = 'M1' | 'M5' | 'M15';
type SeriesTimeframe = TimeframeKey | 'H1';

interface RawCandle {
  time: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

interface MarketPayload {
  pair: PairKey;
  timeframe: TimeframeKey;
  symbol: string;
  price: number;
  bid: number;
  ask: number;
  spread: number;
  dayChange: number;
  dayChangePct: number;
  source: string;
  isLive: boolean;
  updatedAt: string;
  candles: RawCandle[];
}

interface QuoteState {
  price: number;
  bid: number;
  ask: number;
  dayChange: number;
  dayChangePct: number;
  prevClose: number;
  updatedAt: string;
  isLive: boolean;
}

const SYMBOLS: Record<PairKey, string> = {
  XAUUSD: 'OANDA:XAUUSD',
  WTI: 'OANDA:WTICOUSD',
};

const TV_RES: Record<SeriesTimeframe, string> = {
  M1: '1',
  M5: '5',
  M15: '15',
  H1: '60',
};

const TF_SECONDS: Record<SeriesTimeframe, number> = {
  M1: 60,
  M5: 300,
  M15: 900,
  H1: 3600,
};

function sanitizePair(input: unknown): PairKey {
  return String(input || '').toUpperCase() === 'WTI' ? 'WTI' : 'XAUUSD';
}

function sanitizeTimeframe(input: unknown): TimeframeKey {
  const val = String(input || '').toUpperCase();
  if (val === 'M1' || val === 'M5' || val === 'M15') return val;
  return 'M5';
}

function roundPrice(pair: PairKey, value: number): number {
  // OANDA:XAUUSD and OANDA:WTICOUSD both quote to 3 decimal places on TradingView
  return Number(value.toFixed(pair === 'XAUUSD' ? 3 : 3));
}

// ---------------------------------------------------------------------------
// Real-time TradingView OANDA WebSocket Store (zero fake jitter)
// ---------------------------------------------------------------------------

const MAX_BARS = 140;
// H1 direction uses a 350-bar closed window (same as the verified backtest); keep extra headroom.
const MAX_H1_BARS = 400;
const H1_REQUEST_BARS = 400;

function maxBarsFor(tf: SeriesTimeframe): number {
  return tf === 'H1' ? MAX_H1_BARS : MAX_BARS;
}

const quotes = new Map<PairKey, QuoteState>();
const seriesStore = new Map<string, Map<number, RawCandle>>(); // key `${pair}:${tf}` -> time -> bar
let wsInstance: WebSocket | null = null;
let wsReconnectTimer: NodeJS.Timeout | null = null;
let wsHeartbeatTimer: NodeJS.Timeout | null = null;
let wsConnected = false;

const SERIES_META: Array<{ key: string; pair: PairKey; tf: SeriesTimeframe; chartSession: string; seriesId: string; symId: string }> = [
  { key: 'XAUUSD:M1', pair: 'XAUUSD', tf: 'M1', chartSession: 'cs_xau_1', seriesId: 'sds_xau_1', symId: 'sym_xau_1' },
  { key: 'XAUUSD:M5', pair: 'XAUUSD', tf: 'M5', chartSession: 'cs_xau_5', seriesId: 'sds_xau_5', symId: 'sym_xau_5' },
  { key: 'XAUUSD:M15', pair: 'XAUUSD', tf: 'M15', chartSession: 'cs_xau_15', seriesId: 'sds_xau_15', symId: 'sym_xau_15' },
  { key: 'XAUUSD:H1', pair: 'XAUUSD', tf: 'H1', chartSession: 'cs_xau_60', seriesId: 'sds_xau_60', symId: 'sym_xau_60' },
  { key: 'WTI:M1', pair: 'WTI', tf: 'M1', chartSession: 'cs_wti_1', seriesId: 'sds_wti_1', symId: 'sym_wti_1' },
  { key: 'WTI:M5', pair: 'WTI', tf: 'M5', chartSession: 'cs_wti_5', seriesId: 'sds_wti_5', symId: 'sym_wti_5' },
  { key: 'WTI:M15', pair: 'WTI', tf: 'M15', chartSession: 'cs_wti_15', seriesId: 'sds_wti_15', symId: 'sym_wti_15' },
  { key: 'WTI:H1', pair: 'WTI', tf: 'H1', chartSession: 'cs_wti_60', seriesId: 'sds_wti_60', symId: 'sym_wti_60' },
];

for (const meta of SERIES_META) {
  seriesStore.set(meta.key, new Map<number, RawCandle>());
}

const sessionToMeta = new Map(SERIES_META.map((m) => [m.chartSession, m]));

function sendTvPacket(ws: WebSocket, method: string, params: unknown[]) {
  const payload = JSON.stringify({ m: method, p: params });
  ws.send(`~m~${payload.length}~m~${payload}`);
}

function upsertBar(metaKey: string, pair: PairKey, raw: number[], maxBars: number = MAX_BARS) {
  if (!Array.isArray(raw) || raw.length < 5) return;
  const [time, open, high, low, close, volume = 0] = raw;
  if (
    !Number.isFinite(time) ||
    !Number.isFinite(open) ||
    !Number.isFinite(high) ||
    !Number.isFinite(low) ||
    !Number.isFinite(close)
  ) {
    return;
  }
  const map = seriesStore.get(metaKey);
  if (!map) return;

  map.set(Math.floor(time), {
    time: Math.floor(time),
    open: roundPrice(pair, open),
    high: roundPrice(pair, Math.max(high, open, close)),
    low: roundPrice(pair, Math.min(low, open, close)),
    close: roundPrice(pair, close),
    volume: Number.isFinite(volume) ? volume : 0,
  });

  // Trim old bars smoothly
  if (map.size > maxBars + 20) {
    const keys = Array.from(map.keys()).sort((a, b) => a - b);
    const removeCount = keys.length - maxBars;
    for (let i = 0; i < removeCount; i++) {
      map.delete(keys[i]);
    }
  }
}

function applyLiveQuoteToBars(pair: PairKey, lp: number) {
  const nowSec = Math.floor(Date.now() / 1000);
  for (const tf of ['M1', 'M5', 'M15'] as TimeframeKey[]) {
    const map = seriesStore.get(`${pair}:${tf}`);
    if (!map || map.size === 0) continue;
    const tfSec = TF_SECONDS[tf];
    const bucket = Math.floor(nowSec / tfSec) * tfSec;
    const existing = map.get(bucket);
    if (existing) {
      map.set(bucket, {
        ...existing,
        high: roundPrice(pair, Math.max(existing.high, lp)),
        low: roundPrice(pair, Math.min(existing.low, lp)),
        close: roundPrice(pair, lp),
      });
    } else {
      const latestKey = Math.max(...Array.from(map.keys()));
      if (bucket > latestKey) {
        const prevClose = map.get(latestKey)?.close ?? lp;
        map.set(bucket, {
          time: bucket,
          open: roundPrice(pair, prevClose),
          high: roundPrice(pair, Math.max(prevClose, lp)),
          low: roundPrice(pair, Math.min(prevClose, lp)),
          close: roundPrice(pair, lp),
          volume: 1,
        });
      }
    }
  }
}

function getSortedCandles(pair: PairKey, tf: SeriesTimeframe): RawCandle[] {
  const map = seriesStore.get(`${pair}:${tf}`);
  if (!map || map.size === 0) return [];
  const sorted = Array.from(map.values()).sort((a, b) => a.time - b.time);
  return sorted.slice(-maxBarsFor(tf));
}

/** Live H1 close-line swing BO direction from CLOSED H1 bars only (null = belum ada / data belum cukup). */
function getLiveH1Direction(pair: PairKey): SetupDirection | null {
  const h1 = getSortedCandles(pair, 'H1');
  if (h1.length < 20) return null;
  return computeH1Direction(h1, pair, Math.floor(Date.now() / 1000));
}

function getClosedH1BarCount(pair: PairKey): number {
  return getClosedH1Candles(getSortedCandles(pair, 'H1'), Math.floor(Date.now() / 1000)).length;
}

function getH1DirectionSnapshot(): Record<PairKey, SetupDirection | null> {
  return { XAUUSD: getLiveH1Direction('XAUUSD'), WTI: getLiveH1Direction('WTI') };
}

function getH1ClosedBarsSnapshot(): Record<PairKey, number> {
  return { XAUUSD: getClosedH1BarCount('XAUUSD'), WTI: getClosedH1BarCount('WTI') };
}

function handleQuotePacket(symbolName: string, values: Record<string, any>) {
  const pair: PairKey | null =
    symbolName === 'OANDA:XAUUSD'
      ? 'XAUUSD'
      : symbolName === 'OANDA:WTICOUSD'
        ? 'WTI'
        : null;
  if (!pair || !values) return;

  const prev = quotes.get(pair) ?? {
    price: 0,
    bid: 0,
    ask: 0,
    dayChange: 0,
    dayChangePct: 0,
    prevClose: 0,
    updatedAt: new Date().toISOString(),
    isLive: false,
  };

  const lp = Number(values.lp);
  const bid = Number(values.bid);
  const ask = Number(values.ask);
  const ch = Number(values.ch);
  const chp = Number(values.chp);
  const prevClose = Number(values.prev_close_price);

  const nextPrice = Number.isFinite(lp) && lp > 0 ? roundPrice(pair, lp) : prev.price;
  const nextPrevClose = Number.isFinite(prevClose) && prevClose > 0 ? roundPrice(pair, prevClose) : prev.prevClose;
  const nextBid = Number.isFinite(bid) && bid > 0 ? roundPrice(pair, bid) : (nextPrice > 0 ? nextPrice : prev.bid);
  const nextAsk = Number.isFinite(ask) && ask > 0 ? roundPrice(pair, ask) : (nextPrice > 0 ? nextPrice : prev.ask);
  const nextCh = Number.isFinite(ch) ? roundPrice(pair, ch) : (nextPrevClose > 0 && nextPrice > 0 ? roundPrice(pair, nextPrice - nextPrevClose) : prev.dayChange);
  const nextChp = Number.isFinite(chp) ? Number(chp.toFixed(2)) : (nextPrevClose > 0 ? Number(((nextCh / nextPrevClose) * 100).toFixed(2)) : prev.dayChangePct);

  const updated: QuoteState = {
    price: nextPrice,
    bid: nextBid,
    ask: nextAsk,
    dayChange: nextCh,
    dayChangePct: nextChp,
    prevClose: nextPrevClose,
    updatedAt: new Date().toISOString(),
    isLive: nextPrice > 0,
  };

  quotes.set(pair, updated);
  if (Number.isFinite(lp) && lp > 0) {
    applyLiveQuoteToBars(pair, nextPrice);
  }
}

function connectTradingViewStream() {
  if (wsInstance && (wsInstance.readyState === WebSocket.OPEN || wsInstance.readyState === WebSocket.CONNECTING)) {
    return;
  }

  try {
    const ws = new (WebSocket as any)('wss://data.tradingview.com/socket.io/websocket', {
      headers: { Origin: 'https://www.tradingview.com' },
    }) as WebSocket;
    wsInstance = ws;

    ws.onopen = () => {
      wsConnected = true;
      sendTvPacket(ws, 'set_auth_token', ['unauthorized_user_token']);

      // Live quote session for exact OANDA bid/ask/lp/ch/chp
      sendTvPacket(ws, 'quote_create_session', ['qs_oanda']);
      sendTvPacket(ws, 'quote_set_fields', [
        'qs_oanda',
        'lp',
        'ch',
        'chp',
        'bid',
        'ask',
        'open_price',
        'high_price',
        'low_price',
        'prev_close_price',
      ]);
      sendTvPacket(ws, 'quote_add_symbols', ['qs_oanda', 'OANDA:XAUUSD', 'OANDA:WTICOUSD']);

      // Live chart sessions for real OANDA M1, M5, M15 candles
      for (const meta of SERIES_META) {
        const symbol = SYMBOLS[meta.pair];
        sendTvPacket(ws, 'chart_create_session', [meta.chartSession, '']);
        sendTvPacket(ws, 'resolve_symbol', [
          meta.chartSession,
          meta.symId,
          `=${JSON.stringify({ symbol, adjustment: 'splits' })}`,
        ]);
        sendTvPacket(ws, 'create_series', [
          meta.chartSession,
          meta.seriesId,
          's1',
          meta.symId,
          TV_RES[meta.tf],
          meta.tf === 'H1' ? H1_REQUEST_BARS : MAX_BARS,
          '',
        ]);
      }

      if (wsHeartbeatTimer) clearInterval(wsHeartbeatTimer);
      wsHeartbeatTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          // Keep connection warm with light ping if quiet
          ws.send('~m~4~m~~h~1');
        }
      }, 25000);
    };

    ws.onmessage = (event) => {
      const raw = typeof event.data === 'string' ? event.data : '';
      if (!raw) return;
      const parts = raw.split(/~m~\d+~m~/).filter(Boolean);
      for (const part of parts) {
        if (part.startsWith('~h~')) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(`~m~${part.length}~m~${part}`);
          }
          continue;
        }
        try {
          const msg = JSON.parse(part);
          if (msg.m === 'qsd' && msg.p?.[1]?.n && msg.p?.[1]?.v) {
            handleQuotePacket(msg.p[1].n, msg.p[1].v);
          } else if ((msg.m === 'timescale_update' || msg.m === 'du') && Array.isArray(msg.p)) {
            const sessionId = msg.p[0];
            const meta = sessionToMeta.get(sessionId);
            if (!meta) continue;
            const seriesObj = msg.p[1]?.[meta.seriesId];
            const items = seriesObj?.s;
            if (Array.isArray(items)) {
              for (const item of items) {
                if (item?.v) {
                  upsertBar(meta.key, meta.pair, item.v, maxBarsFor(meta.tf));
                }
              }
            }
          }
        } catch {
          // ignore non-JSON session headers
        }
      }
    };

    const scheduleReconnect = () => {
      wsConnected = false;
      wsInstance = null;
      if (wsHeartbeatTimer) {
        clearInterval(wsHeartbeatTimer);
        wsHeartbeatTimer = null;
      }
      if (!wsReconnectTimer) {
        wsReconnectTimer = setTimeout(() => {
          wsReconnectTimer = null;
          connectTradingViewStream();
        }, 3000);
      }
    };

    ws.onerror = () => {
      try {
        ws.close();
      } catch {
        // ignore
      }
      scheduleReconnect();
    };

    ws.onclose = () => {
      scheduleReconnect();
    };
  } catch {
    if (!wsReconnectTimer) {
      wsReconnectTimer = setTimeout(() => {
        wsReconnectTimer = null;
        connectTradingViewStream();
      }, 5000);
    }
  }
}

async function fetchScannerQuoteFallback(pair: PairKey): Promise<QuoteState | null> {
  const symbol = pair === 'XAUUSD' ? 'OANDA:XAUUSD' : 'TVC:USOIL';
  try {
    const res = await fetch(
      `https://scanner.tradingview.com/symbol?symbol=${encodeURIComponent(symbol)}&fields=close,open,high,low,change,change_abs`,
      { headers: { 'User-Agent': 'Mozilla/5.0' } },
    );
    if (!res.ok) return null;
    const d = (await res.json()) as any;
    const lp = Number(d?.close);
    if (!Number.isFinite(lp) || lp <= 0) return null;
    const ch = Number.isFinite(Number(d?.change_abs)) ? Number(d.change_abs) : 0;
    const chp = Number.isFinite(Number(d?.change)) ? Number(d.change) : 0;
    const price = roundPrice(pair, lp);
    const state: QuoteState = {
      price,
      bid: price,
      ask: price,
      dayChange: roundPrice(pair, ch),
      dayChangePct: Number(chp.toFixed(2)),
      prevClose: roundPrice(pair, price - ch),
      updatedAt: new Date().toISOString(),
      isLive: true,
    };
    quotes.set(pair, state);
    return state;
  } catch {
    return null;
  }
}

async function waitForOandaReady(pair: PairKey, tf: TimeframeKey, maxWaitMs = 2600) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    if (getSortedCandles(pair, tf).length >= 20 && (quotes.get(pair)?.price ?? 0) > 0) {
      return;
    }
    await new Promise((r) => setTimeout(r, 120));
  }
}

async function getMarketData(pair: PairKey, tf: TimeframeKey): Promise<MarketPayload> {
  if (!wsConnected) {
    connectTradingViewStream();
  }

  let candles = getSortedCandles(pair, tf);
  let quote = quotes.get(pair);

  if (candles.length < 20 || !quote || quote.price <= 0) {
    await waitForOandaReady(pair, tf, 2600);
    candles = getSortedCandles(pair, tf);
    quote = quotes.get(pair);
  }

  if (!quote || quote.price <= 0) {
    const fb = await fetchScannerQuoteFallback(pair);
    if (fb) quote = fb;
  }

  const lastBar = candles[candles.length - 1];
  const price = roundPrice(pair, quote?.price || lastBar?.close || 0);
  const spread =
    quote && quote.ask > quote.bid && quote.bid > 0
      ? roundPrice(pair, quote.ask - quote.bid)
      : pair === 'XAUUSD'
        ? 0.13
        : 0.03;
  const bid = roundPrice(pair, quote?.bid && quote.bid > 0 ? quote.bid : price - spread / 2);
  const ask = roundPrice(pair, quote?.ask && quote.ask > 0 ? quote.ask : price + spread / 2);

  // Ensure last candle close is 100% locked to exact OANDA live price
  if (candles.length > 0 && price > 0) {
    candles = [...candles];
    const last = candles[candles.length - 1];
    candles[candles.length - 1] = {
      ...last,
      high: roundPrice(pair, Math.max(last.high, price)),
      low: roundPrice(pair, Math.min(last.low, price)),
      close: price,
    };
  }

  return {
    pair,
    timeframe: tf,
    symbol: SYMBOLS[pair],
    price,
    bid,
    ask,
    spread,
    dayChange: quote?.dayChange ?? 0,
    dayChangePct: quote?.dayChangePct ?? 0,
    source: `${SYMBOLS[pair]} Live (TradingView)`,
    isLive: Boolean(quote?.isLive && candles.length > 0),
    updatedAt: quote?.updatedAt ?? new Date().toISOString(),
    candles,
  };
}


// ---------------------------------------------------------------------------
// Persistent Data Directory & Server-Side FTR State (M5 High Risk / M15 Low Risk)
// ---------------------------------------------------------------------------

const DATA_DIR = path.resolve(process.cwd(), '.data');
const FTR_STATE_FILE = path.resolve(DATA_DIR, 'ftr-state.json');
const TELEGRAM_PREFS_FILE = path.resolve(DATA_DIR, 'telegram-preferences.json');
const TELEGRAM_SENT_FILE = path.resolve(DATA_DIR, 'telegram-sent-ids.json');
const TELEGRAM_SENT_IDS_MAX = 500;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
  }
}

const SLOT_KEYS: SlotKey[] = ['XAUUSD:M5', 'XAUUSD:M15', 'WTI:M5', 'WTI:M15'];
const USED_SETUPS_MAX = 500;

interface UsedSetups {
  ids: string[];
  zones: string[];
}

type ServerFtrStateWithUsed = ServerFtrState & {
  usedSetups: Record<SlotKey, UsedSetups>;
};

function createEmptyUsedSetups(): Record<SlotKey, UsedSetups> {
  return {
    'XAUUSD:M5': { ids: [], zones: [] },
    'XAUUSD:M15': { ids: [], zones: [] },
    'WTI:M5': { ids: [], zones: [] },
    'WTI:M15': { ids: [], zones: [] },
  };
}

function sanitizeUsed(raw: unknown): UsedSetups {
  const obj = (raw ?? {}) as Partial<UsedSetups>;
  return {
    ids: Array.isArray(obj.ids) ? obj.ids.filter((x): x is string => typeof x === 'string').slice(-USED_SETUPS_MAX) : [],
    zones: Array.isArray(obj.zones) ? obj.zones.filter((x): x is string => typeof x === 'string').slice(-USED_SETUPS_MAX) : [],
  };
}

/** Remember a setup ID + zone for a slot so it can never be locked again. */
function rememberUsedSetup(slotKey: SlotKey, setup: FtrSetup | null | undefined): void {
  if (!setup) return;
  const used = serverFtrState.usedSetups[slotKey];
  const zone = makeSetupZoneKey(setup);
  if (!used.ids.includes(setup.id)) used.ids.push(setup.id);
  if (!used.zones.includes(zone)) used.zones.push(zone);
  if (used.ids.length > USED_SETUPS_MAX) used.ids = used.ids.slice(-USED_SETUPS_MAX);
  if (used.zones.length > USED_SETUPS_MAX) used.zones = used.zones.slice(-USED_SETUPS_MAX);
}

function loadServerFtrState(): ServerFtrStateWithUsed {
  const usedSetups = createEmptyUsedSetups();
  let slots = createEmptySlots();
  let history: ClosedSetupRecord[] = [];
  let updatedAt = new Date().toISOString();
  try {
    if (fs.existsSync(FTR_STATE_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(FTR_STATE_FILE, 'utf8')) as Partial<ServerFtrStateWithUsed>;
      const empty = createEmptySlots();
      slots = {
        'XAUUSD:M5': parsed.slots?.['XAUUSD:M5'] ?? empty['XAUUSD:M5'],
        'XAUUSD:M15': parsed.slots?.['XAUUSD:M15'] ?? empty['XAUUSD:M15'],
        'WTI:M5': parsed.slots?.['WTI:M5'] ?? empty['WTI:M5'],
        'WTI:M15': parsed.slots?.['WTI:M15'] ?? empty['WTI:M15'],
      };
      history = Array.isArray(parsed.history) ? parsed.history : [];
      updatedAt = typeof parsed.updatedAt === 'string' ? parsed.updatedAt : updatedAt;
      for (const key of SLOT_KEYS) usedSetups[key] = sanitizeUsed(parsed.usedSetups?.[key]);
    }
  } catch {
    // Fall back to fresh state
  }
  const state: ServerFtrStateWithUsed = { slots, history, updatedAt, usedSetups };
  // Seed used IDs from closed history and currently locked setups.
  for (const key of SLOT_KEYS) {
    const [pair, tf] = key.split(':');
    for (const rec of history) {
      if (rec.pair === pair && rec.timeframe === tf && !usedSetups[key].ids.includes(rec.id)) {
        usedSetups[key].ids.push(rec.id);
      }
    }
    const locked = slots[key]?.lockedSetup;
    if (locked) {
      if (!usedSetups[key].ids.includes(locked.id)) usedSetups[key].ids.push(locked.id);
      const zone = makeSetupZoneKey(locked);
      if (!usedSetups[key].zones.includes(zone)) usedSetups[key].zones.push(zone);
    }
  }
  return state;
}

let serverFtrState: ServerFtrStateWithUsed = loadServerFtrState();

function saveServerFtrState(): void {
  try {
    ensureDataDir();
    fs.writeFileSync(FTR_STATE_FILE, JSON.stringify(serverFtrState, null, 2), { mode: 0o600 });
  } catch {
    // Keep in memory if filesystem write fails
  }
}

// ---------------------------------------------------------------------------
// USD Red News Filter (±30 minutes) — ForexFactory free weekly JSON, cached
// ---------------------------------------------------------------------------

const NEWS_URLS = [
  'https://nfs.faireconomy.media/ff_calendar_thisweek.json',
  'https://nfs.faireconomy.media/ff_calendar_nextweek.json',
];
const NEWS_CACHE_FILE = path.resolve(DATA_DIR, 'usd-news-cache.json');
const NEWS_REFRESH_MS = 45 * 60_000;
const NEWS_RETRY_MS = 10 * 60_000;

let usdNewsEvents: UsdNewsEvent[] = [];
let usdNewsFetchedAt: string | null = null;
let usdNewsFetchedMs = 0;
let usdNewsLastError: string | null = null;
let usdNewsFetching = false;

try {
  if (fs.existsSync(NEWS_CACHE_FILE)) {
    const cached = JSON.parse(fs.readFileSync(NEWS_CACHE_FILE, 'utf8')) as { events?: unknown; fetchedAt?: string };
    if (Array.isArray(cached.events)) {
      usdNewsEvents = (cached.events as UsdNewsEvent[]).filter(
        (e) => e && typeof e.timeMs === 'number' && typeof e.title === 'string',
      );
      usdNewsFetchedAt = typeof cached.fetchedAt === 'string' ? cached.fetchedAt : null;
      usdNewsFetchedMs = usdNewsFetchedAt ? Date.parse(usdNewsFetchedAt) || 0 : 0;
    }
  }
} catch {
  // No cache
}

async function fetchJsonWithTimeout(url: string, timeoutMs = 12_000): Promise<unknown> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as unknown;
  } finally {
    clearTimeout(timer);
  }
}

async function refreshUsdNews(force = false): Promise<void> {
  if (usdNewsFetching) return;
  const age = Date.now() - usdNewsFetchedMs;
  if (!force && usdNewsFetchedMs && age < NEWS_REFRESH_MS) return;
  usdNewsFetching = true;
  try {
    const collected: UsdNewsEvent[] = [];
    let okCount = 0;
    let lastErr = '';
    for (const url of NEWS_URLS) {
      try {
        const data = await fetchJsonWithTimeout(url);
        collected.push(...parseUsdHighImpactEvents(data));
        okCount += 1;
      } catch (err) {
        lastErr = err instanceof Error ? err.message : String(err);
        if (url === NEWS_URLS[0]) break; // this-week feed failed: keep old cache
      }
    }
    if (okCount === 0) {
      usdNewsLastError = lastErr || 'fetch failed';
      console.warn(`[News] Kalendar berita USD tidak tersedia (${usdNewsLastError}); guna cache lama jika ada.`);
      return;
    }
    // Keep previously cached events that are older than the new feed window (e.g. earlier this week
    // after a week rollover) only if still within the last 2 days, plus all new events.
    const merged = parseUsdHighImpactEvents(
      collected.map((e) => ({ title: e.title, country: 'USD', impact: 'High', date: new Date(e.timeMs).toISOString() })),
    );
    const minNew = merged.length ? merged[0].timeMs : Infinity;
    const kept = usdNewsEvents.filter((e) => e.timeMs < minNew && e.timeMs > Date.now() - 2 * 86400_000);
    usdNewsEvents = [...kept, ...merged].sort((a, b) => a.timeMs - b.timeMs);
    usdNewsFetchedAt = new Date().toISOString();
    usdNewsFetchedMs = Date.now();
    usdNewsLastError = null;
    try {
      ensureDataDir();
      fs.writeFileSync(NEWS_CACHE_FILE, JSON.stringify({ events: usdNewsEvents, fetchedAt: usdNewsFetchedAt }), {
        mode: 0o600,
      });
    } catch {
      // memory only
    }
  } catch (err) {
    usdNewsLastError = err instanceof Error ? err.message : String(err);
  } finally {
    usdNewsFetching = false;
  }
}

function getNewsStatus(nowMs = Date.now()): NewsStatus {
  // Cache older than 3 days is treated as unavailable (stale week) -> filter not applied.
  const stale = !usdNewsFetchedMs || nowMs - usdNewsFetchedMs > 3 * 86400_000;
  const available = usdNewsEvents.length > 0 ? !stale || usdNewsEvents.some((e) => e.timeMs > nowMs - 86400_000) : Boolean(usdNewsFetchedMs) && !stale;
  return computeNewsStatus(usdNewsEvents, nowMs, {
    available,
    fetchedAt: usdNewsFetchedAt,
    note: available
      ? undefined
      : `Kalendar berita USD tidak tersedia${usdNewsLastError ? ` (${usdNewsLastError})` : ''} — tapisan berita tidak digunakan.`,
  });
}

function isNewsBlockedNow(nowMs = Date.now()): boolean {
  try {
    return getNewsStatus(nowMs).blocked;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Risk setting (USC per setup) for lot / 0.01-layer recommendation
// ---------------------------------------------------------------------------

const RISK_PREFS_FILE = path.resolve(DATA_DIR, 'risk-preferences.json');

function loadRiskUsc(): number {
  const envDefault = sanitizeRiskUsc(process.env.DEFAULT_RISK_USC, DEFAULT_RISK_USC);
  try {
    if (fs.existsSync(RISK_PREFS_FILE)) {
      const saved = JSON.parse(fs.readFileSync(RISK_PREFS_FILE, 'utf8')) as { riskUsc?: unknown };
      return sanitizeRiskUsc(saved.riskUsc, envDefault);
    }
  } catch {
    // env default
  }
  return envDefault;
}

let riskUscSetting = loadRiskUsc();

function saveRiskUsc(): void {
  try {
    ensureDataDir();
    fs.writeFileSync(RISK_PREFS_FILE, JSON.stringify({ riskUsc: riskUscSetting }), { mode: 0o600 });
  } catch {
    // memory only
  }
}

function lotRecommendationsForSlots(): Record<string, ReturnType<typeof recommendLotForSetup> | null> {
  const out: Record<string, ReturnType<typeof recommendLotForSetup> | null> = {};
  for (const key of SLOT_KEYS) {
    const setup = serverFtrState.slots[key]?.lockedSetup;
    out[key] = setup ? recommendLotForSetup(setup, riskUscSetting) : null;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Telegram Bot Notifications (TELEGRAM_BOT_TOKEN + TELEGRAM_CHAT_ID)
// ---------------------------------------------------------------------------

const TELEGRAM_BOT_TOKEN = (process.env.TELEGRAM_BOT_TOKEN ?? '').trim();
const TELEGRAM_CHAT_ID = (process.env.TELEGRAM_CHAT_ID ?? '').trim();
const TELEGRAM_CONFIGURED = Boolean(TELEGRAM_BOT_TOKEN && TELEGRAM_CHAT_ID);
const TELEGRAM_TEST_TEXT =
  '✅ Ujian Notifikasi FTR Signal Desk berjaya! Pelayan Render sedang mengimbas setup M5 (High Risk) & M15 (Low Risk) untuk XAUUSD & WTI.';

function parseTelegramTiersEnv(): Record<RiskTier, boolean> {
  const raw = (process.env.TELEGRAM_TIERS ?? '').trim();
  if (!raw) return { low: true, high: true };
  const parts = new Set(
    raw
      .split(',')
      .map((p) => p.trim().toLowerCase().replace(/\s*risk$/, ''))
      .filter(Boolean),
  );
  return { low: parts.has('low'), high: parts.has('high') };
}

function loadTelegramTiers(): Record<RiskTier, boolean> {
  const defaults = parseTelegramTiersEnv();
  try {
    if (fs.existsSync(TELEGRAM_PREFS_FILE)) {
      const saved = JSON.parse(fs.readFileSync(TELEGRAM_PREFS_FILE, 'utf8')) as Partial<
        Record<RiskTier, unknown>
      >;
      return {
        low: typeof saved.low === 'boolean' ? saved.low : defaults.low,
        high: typeof saved.high === 'boolean' ? saved.high : defaults.high,
      };
    }
  } catch {
    // Fall back to env defaults
  }
  return defaults;
}

let telegramTiers: Record<RiskTier, boolean> = loadTelegramTiers();

function saveTelegramTiers(): void {
  try {
    ensureDataDir();
    fs.writeFileSync(TELEGRAM_PREFS_FILE, JSON.stringify(telegramTiers, null, 2), { mode: 0o600 });
  } catch {
    // Keep in memory if write fails
  }
}

const telegramSentIds = new Set<string>();
try {
  if (fs.existsSync(TELEGRAM_SENT_FILE)) {
    const saved = JSON.parse(fs.readFileSync(TELEGRAM_SENT_FILE, 'utf8')) as unknown;
    if (Array.isArray(saved)) {
      for (const id of saved) if (typeof id === 'string') telegramSentIds.add(id);
    }
  }
} catch {
  // Start clean if unreadable
}

function rememberTelegramSentId(id: string): void {
  telegramSentIds.add(id);
  while (telegramSentIds.size > TELEGRAM_SENT_IDS_MAX) {
    const first = telegramSentIds.values().next().value;
    if (!first) break;
    telegramSentIds.delete(first);
  }
  try {
    ensureDataDir();
    fs.writeFileSync(TELEGRAM_SENT_FILE, JSON.stringify(Array.from(telegramSentIds)), { mode: 0o600 });
  } catch {
    // Keep in memory
  }
}

function escapeTelegramHtml(text: string): string {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const TELEGRAM_FRESH_ON_BOOT_MS = 15 * 60_000;
const telegramInFlightIds = new Set<string>();

function sanitizeTelegramError(err: unknown): string {
  const e = err as { name?: string; code?: string; message?: string; cause?: { code?: string; message?: string } };
  const parts = [e?.code, e?.cause?.code, e?.name, e?.message, e?.cause?.message].filter(
    (p): p is string => typeof p === 'string' && p.length > 0,
  );
  const raw = parts.join(' | ') || 'unknown error';
  const scrubbed = TELEGRAM_BOT_TOKEN ? raw.split(TELEGRAM_BOT_TOKEN).join('[REDACTED]') : raw;
  return scrubbed.replace(/bot\d+:[A-Za-z0-9_-]+/g, 'bot[REDACTED]').slice(0, 220);
}

function postTelegramHttpsIpv4(payloadJson: string, timeoutMs = 15_000): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const bodyBuf = Buffer.from(payloadJson, 'utf8');
    const req = https.request(
      {
        hostname: 'api.telegram.org',
        port: 443,
        path: `/bot${TELEGRAM_BOT_TOKEN}/sendMessage`,
        method: 'POST',
        family: 4, // Force IPv4 to avoid Node 22 IPv6/Happy Eyeballs issues on Render
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': bodyBuf.length,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(Object.assign(new Error('Telegram request timed out'), { code: 'ETIMEDOUT' }));
    });
    req.on('error', reject);
    req.write(bodyBuf);
    req.end();
  });
}

async function sendTelegramMessage(text: string): Promise<{ ok: boolean; message: string }> {
  if (!TELEGRAM_CONFIGURED) {
    return {
      ok: false,
      message: 'Telegram belum disambung. Tetapkan TELEGRAM_BOT_TOKEN dan TELEGRAM_CHAT_ID di pelayan.',
    };
  }
  const payloadJson = JSON.stringify({
    chat_id: TELEGRAM_CHAT_ID,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  });

  const maxAttempts = 3;
  const retryDelaysMs = [800, 2000];

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await postTelegramHttpsIpv4(payloadJson, 15_000);
      let data: { ok?: boolean; description?: string; parameters?: { retry_after?: number } } = {};
      try {
        data = JSON.parse(res.body) as typeof data;
      } catch {
        data = {};
      }

      if (res.status >= 200 && res.status < 300 && data.ok) {
        return { ok: true, message: 'Mesej Telegram berjaya dihantar.' };
      }

      const reason =
        typeof data.description === 'string' ? data.description.slice(0, 200) : `HTTP ${res.status}`;
      const retryable = res.status === 429 || res.status >= 500 || res.status === 0;
      console.warn(`[Telegram] Gagal menghantar mesej (percubaan ${attempt}/${maxAttempts}): ${reason}`);

      if (retryable && attempt < maxAttempts) {
        const retryAfterMs =
          typeof data.parameters?.retry_after === 'number' && data.parameters.retry_after > 0
            ? Math.min(data.parameters.retry_after * 1000, 10_000)
            : retryDelaysMs[attempt - 1] ?? 1500;
        await new Promise((r) => setTimeout(r, retryAfterMs));
        continue;
      }
      return { ok: false, message: `Telegram menolak mesej: ${reason}` };
    } catch (err) {
      const detail = sanitizeTelegramError(err);
      console.warn(`[Telegram] Ralat rangkaian semasa menghantar mesej (percubaan ${attempt}/${maxAttempts}): ${detail}`);
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, retryDelaysMs[attempt - 1] ?? 1500));
        continue;
      }
      return { ok: false, message: 'Ralat rangkaian semasa menghubungi Telegram.' };
    }
  }
  return { ok: false, message: 'Ralat rangkaian semasa menghubungi Telegram.' };
}

function buildTelegramSetupMessage(setup: FtrSetup): string {
  const pairLabel = setup.pair === 'XAUUSD' ? 'XAU/USD' : 'WTI';
  const dirEmoji = setup.direction === 'BUY' ? '🟢' : '🔴';
  const tier = setup.riskTier ?? getRiskTierForTimeframe(setup.timeframe);
  const riskEmoji = tier === 'high' ? '🔥' : '🛡️';
  const riskLabel = setup.riskLabel ?? getRiskLabelForTimeframe(setup.timeframe);
  const statusLabel = setup.status === 'ACTIVE' ? 'FTB Aktif (Dalam Posisi)' : 'Menunggu FTB Pertama';
  const e = escapeTelegramHtml;

  return [
    `🔔 <b>Setup Baru · FTR Signal Desk</b>`,
    ``,
    `<b>Instrumen:</b> ${e(pairLabel)}`,
    `<b>Arah:</b> ${dirEmoji} ${e(setup.direction)} (${e(setup.pattern)})`,
    `<b>Arah H1:</b> ${e(setup.h1Direction ?? setup.direction)}`,
    `<b>Tahap Risiko:</b> ${riskEmoji} ${e(riskLabel)}`,
    `<b>Status:</b> ${e(statusLabel)}`,
    ``,
    `<b>Zon Entry:</b> ${e(formatPrice(setup.pair, setup.zoneLow))} – ${e(formatPrice(setup.pair, setup.zoneHigh))}`,
    `<b>Entry:</b> ${e(formatPrice(setup.pair, setup.entryPrice))}`,
    `<b>SL:</b> ${e(formatPrice(setup.pair, setup.stopLoss))} (-${setup.riskPips.toFixed(1)} pips)`,
    `<b>BE:</b> Bila untung +50 pip, SL dialih ke entry ${e(formatPrice(setup.pair, setup.entryPrice))}`,
    `<b>TP:</b> ${e(formatPrice(setup.pair, setup.takeProfit))} (+${setup.rewardPips.toFixed(1)} pips)`,
    `<b>R:R:</b> 1:${setup.riskReward.toFixed(2)}`,
    `<b>Lot:</b> ${e(formatLotRecommendationLine(recommendLotForSetup(setup, riskUscSetting)))}`,
    ...(riskUscSetting !== REFERENCE_RISK_USC
      ? [
          `<b>Rujukan:</b> ${e(formatLotRecommendationLine(recommendLotForSetup(setup, REFERENCE_RISK_USC)))}`,
        ]
      : []),
  ].join('\n');
}

function buildTelegramOutcomeMessage(record: ClosedSetupRecord): string {
  const pairLabel = record.pair === 'XAUUSD' ? 'XAU/USD' : 'WTI';
  const tier = record.riskTier ?? getRiskTierForTimeframe(record.timeframe);
  const riskLabel = record.riskLabel ?? getRiskLabelForTimeframe(record.timeframe);
  const isWin = record.outcome === 'WIN';
  const header =
    record.outcome === 'BE'
      ? '⚖️ <b>Tutup BE (0p) · FTR Signal Desk</b>'
      : isWin
        ? '✅ <b>TP Tercapai · FTR Signal Desk</b>'
        : '❌ <b>SL Terkena · FTR Signal Desk</b>';
  const e = escapeTelegramHtml;

  const lines = [
    header,
    ``,
    `<b>Instrumen:</b> ${e(pairLabel)}`,
    `<b>Arah:</b> ${e(record.direction)} (${e(record.pattern)})`,
    `<b>Tahap Risiko:</b> ${e(riskLabel)}`,
    `<b>Keputusan:</b> ${record.outcome === 'BE' ? 'BE · 0.0 pips' : e(formatPips(record.pips))}`,
    `<b>Entry → Tutup:</b> ${e(formatPrice(record.pair, record.entryPrice))} → ${e(formatPrice(record.pair, record.closePrice))}`,
  ];
  if (record.outcome === 'BE') {
    lines.push(`<b>Nota:</b> Harga kembali ke entry selepas BE +50 pip aktif. Tiada rugi.`);
  }
  return lines.join('\n');
}

function buildTelegramBreakevenMessage(setup: FtrSetup): string {
  const pairLabel = setup.pair === 'XAUUSD' ? 'XAU/USD' : 'WTI';
  const dirEmoji = setup.direction === 'BUY' ? '🟢' : '🔴';
  const tier = setup.riskTier ?? getRiskTierForTimeframe(setup.timeframe);
  const riskEmoji = tier === 'high' ? '🔥' : '🛡️';
  const riskLabel = setup.riskLabel ?? getRiskLabelForTimeframe(setup.timeframe);
  const e = escapeTelegramHtml;
  return [
    `🛡️ <b>BE Aktif (+50p) · FTR Signal Desk</b>`,
    ``,
    `<b>Instrumen:</b> ${e(pairLabel)}`,
    `<b>Tahap Risiko:</b> ${riskEmoji} ${e(riskLabel)}`,
    `<b>Arah:</b> ${dirEmoji} ${e(setup.direction)} (${e(setup.pattern)})`,
    `<b>Entry:</b> ${e(formatPrice(setup.pair, setup.entryPrice))}`,
    `<b>SL Baru (BE):</b> ${e(formatPrice(setup.pair, setup.entryPrice))} (entry)`,
    `<b>SL Asal:</b> ${e(formatPrice(setup.pair, setup.stopLoss))}`,
    `<b>TP Asal:</b> ${e(formatPrice(setup.pair, setup.takeProfit))} (+${setup.rewardPips.toFixed(1)} pips)`,
  ].join('\n');
}

async function notifyTelegramFtb(setup: FtrSetup, triggerPrice: number): Promise<boolean> {
  if (!TELEGRAM_CONFIGURED) return false;
  const tier = setup.riskTier ?? getRiskTierForTimeframe(setup.timeframe);
  if (!telegramTiers[tier]) return false;
  const key = `${setup.id}:ftb`;
  if (telegramSentIds.has(key) || telegramInFlightIds.has(key)) return false;

  telegramInFlightIds.add(key);
  try {
    const res = await sendTelegramMessage(buildTelegramFtbMessage(setup, triggerPrice, riskUscSetting));
    if (res.ok) {
      rememberTelegramSentId(key);
      return true;
    }
    return false;
  } finally {
    telegramInFlightIds.delete(key);
  }
}

async function notifyTelegramBreakeven(setup: FtrSetup): Promise<boolean> {
  if (!TELEGRAM_CONFIGURED) return false;
  const tier = setup.riskTier ?? getRiskTierForTimeframe(setup.timeframe);
  if (!telegramTiers[tier]) return false;
  const key = `${setup.id}:be-armed`;
  if (telegramSentIds.has(key) || telegramInFlightIds.has(key)) return false;

  telegramInFlightIds.add(key);
  try {
    const res = await sendTelegramMessage(buildTelegramBreakevenMessage(setup));
    if (res.ok) {
      rememberTelegramSentId(key);
      return true;
    }
    return false;
  } finally {
    telegramInFlightIds.delete(key);
  }
}

async function notifyTelegramSetup(setup: FtrSetup): Promise<boolean> {
  if (!TELEGRAM_CONFIGURED) return false;
  const tier = setup.riskTier ?? getRiskTierForTimeframe(setup.timeframe);
  if (!telegramTiers[tier]) return false;
  if (telegramSentIds.has(setup.id) || telegramInFlightIds.has(setup.id)) return false;

  telegramInFlightIds.add(setup.id);
  try {
    const res = await sendTelegramMessage(buildTelegramSetupMessage(setup));
    if (res.ok) {
      rememberTelegramSentId(setup.id);
      return true;
    }
    return false;
  } finally {
    telegramInFlightIds.delete(setup.id);
  }
}

async function notifyTelegramOutcome(record: ClosedSetupRecord): Promise<boolean> {
  if (!TELEGRAM_CONFIGURED) return false;
  if (
    record.outcome !== 'WIN' &&
    record.outcome !== 'LOSS' &&
    record.outcome !== 'BE' &&
    record.outcome !== 'MISSED_TP'
  )
    return false;
  const tier = record.riskTier ?? getRiskTierForTimeframe(record.timeframe);
  if (!telegramTiers[tier]) return false;
  const key = `${record.id}:outcome:${record.outcome}`;
  if (telegramSentIds.has(key) || telegramInFlightIds.has(key)) return false;

  telegramInFlightIds.add(key);
  try {
    const res = await sendTelegramMessage(
      record.outcome === 'MISSED_TP' ? buildTelegramMissedTpMessage(record) : buildTelegramOutcomeMessage(record),
    );
    if (res.ok) {
      rememberTelegramSentId(key);
      return true;
    }
    return false;
  } finally {
    telegramInFlightIds.delete(key);
  }
}

// ---------------------------------------------------------------------------
// Server-Side Dual-Tier FTR Scanner (M5 High Risk & M15 Low Risk)
// ---------------------------------------------------------------------------

let isFirstServerScan = true;
let scanRunning = false;

async function runServerFtrScan(): Promise<void> {
  if (scanRunning) return;
  scanRunning = true;
  try {
    const nowIso = new Date().toISOString();
    const nowMs = Date.now();
    let dirty = false;
    const newsBlocked = isNewsBlockedNow(nowMs);

    const pairs: PairKey[] = ['XAUUSD', 'WTI'];
    for (const pair of pairs) {
      const quote = quotes.get(pair);
      if (!quote || !quote.isLive || quote.price <= 0) continue;

      for (const tf of SCANNER_TIMEFRAMES) {
        const candles = getSortedCandles(pair, tf);
        if (candles.length < 18) continue;

        const slotKey = makeSlotKey(pair, tf);
        const slot = serverFtrState.slots[slotKey];

        const closedCandles = candles.length > 12 ? candles.slice(0, -1) : candles;
        const lastClosedCandleTime = closedCandles[closedCandles.length - 1]?.time ?? 0;
        const used = serverFtrState.usedSetups[slotKey];
        const detectOptions = {
          usedSetupIds: used.ids,
          usedZoneKeys: used.zones,
          livePrice: quote.price,
        };

        const h1Direction = getLiveH1Direction(pair);

        if (!slot.lockedSetup) {
          let fresh = detectFreshFtrSetup(
            pair,
            tf,
            candles,
            nowIso,
            slot.lastScannedCandleTime,
            detectOptions,
          );
          // USD red news ±30 min: pause issuing NEW setups (candidate is not marked used,
          // so it can still lock after the window if it remains fresh).
          if (fresh && newsBlocked) fresh = null;
          // H1 direction filter (24h, no time filter): lock only when aligned with H1.
          // Counter-H1 / H1-null candidates are NOT marked used, so they can lock later if H1 aligns.
          if (fresh && isSetupAlignedWithH1(fresh.direction, h1Direction)) {
            fresh.h1Direction = h1Direction ?? fresh.direction;
            rememberUsedSetup(slotKey, fresh);
            serverFtrState.slots[slotKey] = {
              lockedSetup: fresh,
              lastScannedCandleTime: slot.lastScannedCandleTime,
            };
            dirty = true;

            const breakoutAgeMs = nowMs - fresh.breakoutTime * 1000;
            if (isFirstServerScan && breakoutAgeMs > TELEGRAM_FRESH_ON_BOOT_MS) {
              if (TELEGRAM_CONFIGURED && !telegramSentIds.has(fresh.id)) {
                rememberTelegramSentId(fresh.id);
              }
            } else {
              void notifyTelegramSetup(fresh);
            }
          }
        } else {
          const wasBeArmed = Boolean(slot.lockedSetup.beArmed);
          const wasWaiting = slot.lockedSetup.status === 'WAITING_FTB';
          const lockedBefore = slot.lockedSetup;
          const res = advanceLockedSetup(slot.lockedSetup, quote.price, nowIso);
          if (res.changed) {
            dirty = true;
            // FTB triggered: WAITING_FTB -> ACTIVE (or closed on the same tick after entering).
            const ftbTriggered =
              wasWaiting &&
              ((res.nextSetup && res.nextSetup.status === 'ACTIVE') ||
                (res.closedRecord && res.closedRecord.outcome !== 'MISSED_TP'));
            if (ftbTriggered) {
              const activeSetup: FtrSetup =
                res.nextSetup ?? { ...lockedBefore, status: 'ACTIVE', enteredAt: nowIso };
              void notifyTelegramFtb(activeSetup, quote.price);
            }
            if (res.closedRecord) {
              const rec = res.closedRecord;
              rememberUsedSetup(slotKey, slot.lockedSetup);
              serverFtrState.history = appendClosedHistory(serverFtrState.history, rec);
              void notifyTelegramOutcome(rec);

              // Watermark = last CLOSED candle, so breakouts confirmed on later closed bars
              // can still be detected (the forming candle's timestamp would block them all).
              const candidate = detectFreshFtrSetup(pair, tf, candles, nowIso, lastClosedCandleTime, {
                ...detectOptions,
                usedSetupIds: serverFtrState.usedSetups[slotKey].ids,
                usedZoneKeys: serverFtrState.usedSetups[slotKey].zones,
              });
              const nextFresh =
                candidate && !newsBlocked && isSetupAlignedWithH1(candidate.direction, h1Direction)
                  ? candidate
                  : null;
              if (nextFresh) {
                nextFresh.h1Direction = h1Direction ?? nextFresh.direction;
                rememberUsedSetup(slotKey, nextFresh);
              }
              serverFtrState.slots[slotKey] = {
                lockedSetup: nextFresh,
                lastScannedCandleTime: lastClosedCandleTime,
              };
              if (nextFresh) {
                void notifyTelegramSetup(nextFresh);
              }
            } else if (res.nextSetup) {
              serverFtrState.slots[slotKey] = {
                ...slot,
                lockedSetup: res.nextSetup,
              };
              if (res.nextSetup.beArmed && !wasBeArmed) {
                void notifyTelegramBreakeven(res.nextSetup);
              }
            }
          }
        }
      }
    }

    if (dirty) {
      serverFtrState.updatedAt = nowIso;
      saveServerFtrState();
    }
    if (quotes.get('XAUUSD')?.isLive || quotes.get('WTI')?.isLive) {
      isFirstServerScan = false;
    }
  } finally {
    scanRunning = false;
  }
}

async function startServer() {
  connectTradingViewStream();
  setTimeout(() => {
    void runServerFtrScan();
  }, 3_000);
  setInterval(() => {
    void runServerFtrScan();
  }, 5_000);
  void refreshUsdNews(true);
  setInterval(() => {
    void refreshUsdNews();
  }, NEWS_RETRY_MS);

  const app = express();
  const port = Number(process.env.PORT || 3000);
  const isProd = process.env.NODE_ENV === 'production';

  app.use(express.json());

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      wsConnected,
      xauBars: getSortedCandles('XAUUSD', 'M5').length,
      wtiBars: getSortedCandles('WTI', 'M5').length,
      h1ClosedBars: getH1ClosedBarsSnapshot(),
      h1Direction: getH1DirectionSnapshot(),
      time: new Date().toISOString(),
    });
  });


  app.get('/api/market/status', (_req: Request, res: Response) => {
    const xauQuote = quotes.get('XAUUSD');
    const wtiQuote = quotes.get('WTI');
    const xauLive = Boolean(xauQuote?.isLive && getSortedCandles('XAUUSD', 'M5').length > 0);
    const wtiLive = Boolean(wtiQuote?.isLive && getSortedCandles('WTI', 'M5').length > 0);
    const ready = xauLive || wtiLive;
    const status: MarketFeedStatus = {
      mode: ready ? 'tradingview_oanda' : 'connecting',
      environment: 'tradingview',
      message: ready
        ? 'Suapan live disegerakkan terus dari TradingView (OANDA:XAUUSD & OANDA:WTICOUSD)'
        : 'Menyambung ke suapan TradingView OANDA...',
      wsConnected,
      xauLive,
      wtiLive,
      updatedAt: Date.now(),
      h1Direction: getH1DirectionSnapshot(),
      h1ClosedBars: getH1ClosedBarsSnapshot(),
      h1Bars: {
        XAUUSD: getSortedCandles('XAUUSD', 'H1').length,
        WTI: getSortedCandles('WTI', 'H1').length,
      },
    };
    res.setHeader('Cache-Control', 'no-store');
    res.json(status);
  });

  app.get('/api/ftr/state', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ...serverFtrState,
      h1Direction: getH1DirectionSnapshot(),
      h1ClosedBars: getH1ClosedBarsSnapshot(),
      news: getNewsStatus(),
      riskUsc: riskUscSetting,
      lotRecommendations: lotRecommendationsForSlots(),
    });
  });

  app.get('/api/news/usd', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(getNewsStatus());
  });

  app.get('/api/ftr/history.csv', (_req: Request, res: Response) => {
    const stamp = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="ftr-sejarah-${stamp}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(historyToCsv(serverFtrState.history));
  });

  // Idempotent merge of client-backed history (e.g. localStorage backup after a Render restart).
  app.post('/api/ftr/history/sync', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { history?: unknown };
    const incoming = Array.isArray(body.history) ? body.history : Array.isArray(req.body) ? req.body : [];
    const before = serverFtrState.history.length;
    const { history, added } = mergeHistory(serverFtrState.history, incoming);
    if (added > 0) {
      serverFtrState.history = history;
      // Restored closed setups must never be locked again.
      for (const key of SLOT_KEYS) {
        const [pair, tf] = key.split(':');
        const used = serverFtrState.usedSetups[key];
        for (const rec of history) {
          if (rec.pair === pair && rec.timeframe === tf && !used.ids.includes(rec.id)) used.ids.push(rec.id);
        }
        if (used.ids.length > USED_SETUPS_MAX) used.ids = used.ids.slice(-USED_SETUPS_MAX);
      }
      serverFtrState.updatedAt = new Date().toISOString();
      saveServerFtrState();
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, added, before, total: serverFtrState.history.length, history: serverFtrState.history });
  });

  app.get('/api/telegram/status', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      configured: TELEGRAM_CONFIGURED,
      hasToken: Boolean(TELEGRAM_BOT_TOKEN),
      hasChatId: Boolean(TELEGRAM_CHAT_ID),
      tiers: { ...telegramTiers },
      riskUsc: riskUscSetting,
    });
  });

  app.post('/api/telegram/test', async (_req: Request, res: Response) => {
    if (!TELEGRAM_CONFIGURED) {
      res.status(400).json({
        ok: false,
        message: 'Telegram belum disambung. Tetapkan TELEGRAM_BOT_TOKEN dan TELEGRAM_CHAT_ID di pelayan.',
      });
      return;
    }
    const result = await sendTelegramMessage(escapeTelegramHtml(TELEGRAM_TEST_TEXT));
    res.status(result.ok ? 200 : 502).json({
      ok: result.ok,
      message: result.ok ? TELEGRAM_TEST_TEXT : result.message,
    });
  });

  app.post('/api/telegram/preferences', (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Partial<Record<RiskTier, unknown>>;
    const next: Record<RiskTier, boolean> = {
      low: typeof body.low === 'boolean' ? body.low : telegramTiers.low,
      high: typeof body.high === 'boolean' ? body.high : telegramTiers.high,
    };
    telegramTiers = next;
    saveTelegramTiers();
    const riskBody = (req.body ?? {}) as { riskUsc?: unknown };
    if (riskBody.riskUsc !== undefined && riskBody.riskUsc !== null && riskBody.riskUsc !== '') {
      riskUscSetting = sanitizeRiskUsc(riskBody.riskUsc, riskUscSetting);
      saveRiskUsc();
    }
    res.json({ ok: true, tiers: { ...telegramTiers }, riskUsc: riskUscSetting });
  });

  app.get('/api/market', async (req: Request, res: Response) => {
    try {
      const pair = sanitizePair(req.query.pair);
      const tf = sanitizeTimeframe(req.query.timeframe);
      const data = await getMarketData(pair, tf);
      res.setHeader('Cache-Control', 'no-store');
      res.json(data);
    } catch {
      res.status(502).json({ error: 'Gagal mendapatkan data OANDA semasa.' });
    }
  });

  app.get('/api/market/quotes', async (_req: Request, res: Response) => {
    try {
      const [xau, wti] = await Promise.all([
        getMarketData('XAUUSD', 'M5'),
        getMarketData('WTI', 'M5'),
      ]);
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        XAUUSD: {
          price: xau.price,
          bid: xau.bid,
          ask: xau.ask,
          dayChange: xau.dayChange,
          dayChangePct: xau.dayChangePct,
          isLive: xau.isLive,
          source: xau.source,
          updatedAt: xau.updatedAt,
        },
        WTI: {
          price: wti.price,
          bid: wti.bid,
          ask: wti.ask,
          dayChange: wti.dayChange,
          dayChangePct: wti.dayChangePct,
          isLive: wti.isLive,
          source: wti.source,
          updatedAt: wti.updatedAt,
        },
      });
    } catch {
      res.status(502).json({ error: 'Gagal mendapatkan sebut harga OANDA.' });
    }
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    const srcAssets = path.resolve(process.cwd(), 'src/assets');
    if (fs.existsSync(srcAssets)) {
      app.use('/src/assets', express.static(srcAssets));
    }
    // Unknown API routes must not fall through to the SPA HTML.
    app.all('/api/*', (_req: Request, res: Response) => {
      res.status(404).json({ error: 'API endpoint tidak dijumpai.' });
    });
    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          const name = path.basename(filePath);
          // Always revalidate the service worker, manifest and HTML so updates reach installed apps.
          if (name === 'sw.js' || name === 'manifest.json' || name === 'index.html') {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    app.get('*', (_req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`FTR Signal Desk server listening on http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Server startup failed:', err);
  process.exit(1);
});
