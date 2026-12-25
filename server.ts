import express, { type Request, type Response } from 'express';
import path from 'path';
import fs from 'fs';
import dotenv from 'dotenv';

dotenv.config();

type PairKey = 'XAUUSD' | 'WTI';
type TimeframeKey = 'M1' | 'M5' | 'M15';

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

const TV_RES: Record<TimeframeKey, string> = {
  M1: '1',
  M5: '5',
  M15: '15',
};

const TF_SECONDS: Record<TimeframeKey, number> = {
  M1: 60,
  M5: 300,
  M15: 900,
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

const quotes = new Map<PairKey, QuoteState>();
const seriesStore = new Map<string, Map<number, RawCandle>>(); // key `${pair}:${tf}` -> time -> bar
let wsInstance: WebSocket | null = null;
let wsReconnectTimer: NodeJS.Timeout | null = null;
let wsHeartbeatTimer: NodeJS.Timeout | null = null;
let wsConnected = false;

const SERIES_META: Array<{ key: string; pair: PairKey; tf: TimeframeKey; chartSession: string; seriesId: string; symId: string }> = [
  { key: 'XAUUSD:M1', pair: 'XAUUSD', tf: 'M1', chartSession: 'cs_xau_1', seriesId: 'sds_xau_1', symId: 'sym_xau_1' },
  { key: 'XAUUSD:M5', pair: 'XAUUSD', tf: 'M5', chartSession: 'cs_xau_5', seriesId: 'sds_xau_5', symId: 'sym_xau_5' },
  { key: 'XAUUSD:M15', pair: 'XAUUSD', tf: 'M15', chartSession: 'cs_xau_15', seriesId: 'sds_xau_15', symId: 'sym_xau_15' },
  { key: 'WTI:M1', pair: 'WTI', tf: 'M1', chartSession: 'cs_wti_1', seriesId: 'sds_wti_1', symId: 'sym_wti_1' },
  { key: 'WTI:M5', pair: 'WTI', tf: 'M5', chartSession: 'cs_wti_5', seriesId: 'sds_wti_5', symId: 'sym_wti_5' },
  { key: 'WTI:M15', pair: 'WTI', tf: 'M15', chartSession: 'cs_wti_15', seriesId: 'sds_wti_15', symId: 'sym_wti_15' },
];

for (const meta of SERIES_META) {
  seriesStore.set(meta.key, new Map<number, RawCandle>());
}

const sessionToMeta = new Map(SERIES_META.map((m) => [m.chartSession, m]));

function sendTvPacket(ws: WebSocket, method: string, params: unknown[]) {
  const payload = JSON.stringify({ m: method, p: params });
  ws.send(`~m~${payload.length}~m~${payload}`);
}

function upsertBar(metaKey: string, pair: PairKey, raw: number[]) {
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
  if (map.size > MAX_BARS + 20) {
    const keys = Array.from(map.keys()).sort((a, b) => a - b);
    const removeCount = keys.length - MAX_BARS;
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

function getSortedCandles(pair: PairKey, tf: TimeframeKey): RawCandle[] {
  const map = seriesStore.get(`${pair}:${tf}`);
  if (!map || map.size === 0) return [];
  const sorted = Array.from(map.values()).sort((a, b) => a.time - b.time);
  return sorted.slice(-MAX_BARS);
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
          MAX_BARS,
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
                  upsertBar(meta.key, meta.pair, item.v);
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

async function startServer() {
  connectTradingViewStream();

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
      time: new Date().toISOString(),
    });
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
