import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { FtrLiveChart } from './components/FtrLiveChart';
import { HistoryTable } from './components/HistoryTable';
import { SignalPanel } from './components/SignalPanel';
import { SopFtrView } from './components/SopFtrView';
import { TradingViewOandaChart } from './components/TradingViewOandaChart';
import {
  advanceLockedSetup,
  appendClosedHistory,
  calculateWinrateStats,
  detectFreshFtrSetup,
  formatPips,
  formatPrice,
  getLatestFiveHistory,
} from './lib/ftrEngine';
import { loadPersistedState, savePersistedState } from './lib/storage';
import type {
  AppPersistedState,
  Candle,
  ChartSource,
  MarketSnapshot,
  NavTab,
  PairKey,
  RiskConfig,
  TimeframeKey,
} from './lib/types';

const PAIR_LABELS: Record<PairKey, { short: string; full: string }> = {
  XAUUSD: { short: 'XAUUSD', full: 'Emas Spot · OANDA' },
  WTI: { short: 'WTI', full: 'Minyak Mentah · OANDA' },
};

interface PairRuntime {
  candles: Candle[];
  anchorPrice: number;
  livePrice: number;
  lastTickDir: 'up' | 'down' | 'flat';
  dayChange: number;
  dayChangePct: number;
  source: string;
  isLive: boolean;
  updatedAt: string;
  tickCount: number;
}

const INITIAL_RUNTIME: Record<PairKey, PairRuntime> = {
  XAUUSD: {
    candles: [],
    anchorPrice: 0,
    livePrice: 0,
    lastTickDir: 'flat',
    dayChange: 0,
    dayChangePct: 0,
    source: 'Menghubung OANDA...',
    isLive: false,
    updatedAt: '',
    tickCount: 0,
  },
  WTI: {
    candles: [],
    anchorPrice: 0,
    livePrice: 0,
    lastTickDir: 'flat',
    dayChange: 0,
    dayChangePct: 0,
    source: 'Menghubung OANDA...',
    isLive: false,
    updatedAt: '',
    tickCount: 0,
  },
};

function formatClock(iso: string): string {
  const d = iso ? new Date(iso) : new Date();
  return d.toLocaleTimeString('en-GB', { hour12: false });
}

export default function App() {
  const [navTab, setNavTab] = useState<NavTab>('chart');
  const [pair, setPair] = useState<PairKey>('XAUUSD');
  const [timeframe, setTimeframe] = useState<TimeframeKey>('M5');
  const [chartSource, setChartSource] = useState<ChartSource>('ftr');
  const [historyFilter, setHistoryFilter] = useState<'ALL' | PairKey>('ALL');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [eventBanner, setEventBanner] = useState<string | null>(null);

  const [persisted, setPersisted] = useState<AppPersistedState>(() => loadPersistedState());
  const [runtime, setRuntime] = useState<Record<PairKey, PairRuntime>>(INITIAL_RUNTIME);

  // Refs prevent stale closures inside 1-second tick interval
  const persistedRef = useRef(persisted);
  persistedRef.current = persisted;

  const timeframeRef = useRef(timeframe);
  timeframeRef.current = timeframe;

  const runtimeRef = useRef(runtime);
  runtimeRef.current = runtime;

  const bannerTimerRef = useRef<number | null>(null);

  const showNotice = useCallback((msg: string) => {
    setEventBanner(msg);
    if (bannerTimerRef.current) window.clearTimeout(bannerTimerRef.current);
    bannerTimerRef.current = window.setTimeout(() => setEventBanner(null), 6000);
  }, []);

  // Persist locked non-repainting setups, history, and risk config automatically
  useEffect(() => {
    savePersistedState(persisted);
  }, [persisted]);

  // Process a live price tick through the strict non-repainting FTR lock state machine
  const evaluateLockState = useCallback(
    (targetPair: PairKey, price: number, candles: Candle[], tf: TimeframeKey) => {
      if (candles.length < 12 || !Number.isFinite(price) || price <= 0) return;

      const cur = persistedRef.current;
      const existing = cur.pairs[targetPair].lockedSetup;
      const nowIso = new Date().toISOString();

      // Case 1: No setup currently locked -> scan CLOSED candles once and lock 1 setup
      if (!existing) {
        const minAfter = cur.pairs[targetPair].lastScannedCandleTime;
        const fresh = detectFreshFtrSetup(targetPair, tf, candles, nowIso, minAfter);
        if (fresh) {
          setPersisted((prev) => {
            if (prev.pairs[targetPair].lockedSetup) return prev; // double-guard non-repaint
            return {
              ...prev,
              pairs: {
                ...prev.pairs,
                [targetPair]: {
                  lockedSetup: fresh,
                  lastScannedCandleTime: prev.pairs[targetPair].lastScannedCandleTime,
                },
              },
            };
          });
        }
        return;
      }

      // Case 2: Already locked -> advance FTB / SL / TP without ever altering levels
      const res = advanceLockedSetup(existing, price, nowIso);
      if (!res.changed) return;

      if (res.closedRecord) {
        const rec = res.closedRecord;
        // Unlock & immediately search for a fresh setup after this candle time
        const closedCandleTime = candles[candles.length - 1]?.time ?? 0;
        const nextFresh = detectFreshFtrSetup(targetPair, tf, candles, nowIso, closedCandleTime);
        setPersisted((prev) => ({
          ...prev,
          history: appendClosedHistory(prev.history, rec),
          pairs: {
            ...prev.pairs,
            [targetPair]: {
              lockedSetup: nextFresh,
              lastScannedCandleTime: closedCandleTime,
            },
          },
        }));

        if (rec.outcome === 'WIN') {
          showNotice(`${targetPair} mencapai TP (${formatPips(rec.pips)}). Setup baharu dikunci.`);
        } else if (rec.outcome === 'LOSS') {
          showNotice(`${targetPair} terkena SL (${formatPips(rec.pips)}). Setup baharu dikunci.`);
        } else {
          showNotice(`${targetPair} melepasi TP sebelum FTB. Setup baharu dikunci.`);
        }
      } else if (res.nextSetup) {
        // Transitioned WAITING_FTB -> ACTIVE (zone touched for first time)
        const updatedSetup = res.nextSetup;
        setPersisted((prev) => ({
          ...prev,
          pairs: {
            ...prev.pairs,
            [targetPair]: {
              ...prev.pairs[targetPair],
              lockedSetup: updatedSetup,
            },
          },
        }));
        showNotice(`${targetPair} FTB dicetuskan — Posisi ${updatedSetup.direction} kini aktif.`);
      }
    },
    [showNotice],
  );

  // Fetch real live market snapshot for a pair + timeframe
  const fetchPairMarket = useCallback(
    async (targetPair: PairKey, targetTf: TimeframeKey, manual = false) => {
      if (manual) setIsRefreshing(true);
      try {
        const res = await fetch(`/api/market?pair=${targetPair}&timeframe=${targetTf}`, {
          cache: 'no-store',
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as MarketSnapshot;

        setErrorMsg(null);
        setRuntime((prev) => {
          const prevPair = prev[targetPair];
          const nextPrice = data.price;
          const dir: 'up' | 'down' | 'flat' =
            nextPrice > prevPair.livePrice
              ? 'up'
              : nextPrice < prevPair.livePrice
                ? 'down'
                : prevPair.lastTickDir;
          return {
            ...prev,
            [targetPair]: {
              candles: data.candles,
              anchorPrice: nextPrice,
              livePrice: nextPrice,
              lastTickDir: dir,
              dayChange: data.dayChange,
              dayChangePct: data.dayChangePct,
              source: data.source,
              isLive: data.isLive,
              updatedAt: data.updatedAt,
              tickCount: prevPair.tickCount + 1,
            },
          };
        });

        evaluateLockState(targetPair, data.price, data.candles, targetTf);
      } catch {
        setErrorMsg('Sambungan suapan pasaran terganggu sementara. Carta meneruskan kemas kini tempatan.');
      } finally {
        if (manual) setIsRefreshing(false);
      }
    },
    [evaluateLockState],
  );

  // Initial load for BOTH XAUUSD and WTI so switching pairs is instantaneous
  useEffect(() => {
    void fetchPairMarket('XAUUSD', timeframe);
    void fetchPairMarket('WTI', timeframe);
  }, [timeframe, fetchPairMarket]);

  // Real-time 1-second sync straight from backend TradingView OANDA WebSocket cache (zero fake jitter)
  useEffect(() => {
    const id = window.setInterval(() => {
      void fetchPairMarket('XAUUSD', timeframeRef.current);
      void fetchPairMarket('WTI', timeframeRef.current);
    }, 1000);
    return () => window.clearInterval(id);
  }, [fetchPairMarket]);

  const activeRuntime = runtime[pair];
  const activeSetup = persisted.pairs[pair].lockedSetup;

  const statsAll = useMemo(
    () => calculateWinrateStats(persisted.history, new Date(), 'ALL'),
    [persisted.history],
  );

  const statsFiltered = useMemo(
    () => calculateWinrateStats(persisted.history, new Date(), historyFilter),
    [persisted.history, historyFilter],
  );

  const latestFive = useMemo(
    () => getLatestFiveHistory(persisted.history, historyFilter),
    [persisted.history, historyFilter],
  );

  const handleRiskChange = useCallback((next: RiskConfig) => {
    setPersisted((prev) => ({ ...prev, riskConfig: next }));
  }, []);

  const handleManualRefresh = () => {
    void fetchPairMarket('XAUUSD', timeframe, true);
    void fetchPairMarket('WTI', timeframe, true);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F6F7F9] text-[#0F172A]">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-xs border-b border-[#E4E7EC]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4 sm:gap-8">
          {/* Zone 1: Single-line brand wordmark */}
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setNavTab('chart');
            }}
            className="text-[17px] font-display font-bold tracking-tight text-[#0F172A] whitespace-nowrap shrink-0"
          >
            FTR Signal Desk
          </a>

          {/* Zone 2: 3 clean single-line nav links */}
          <nav
            aria-label="Navigasi utama"
            className="hidden sm:flex items-center gap-6 text-[13.5px] font-medium text-[#64748B]"
          >
            <button
              type="button"
              onClick={() => setNavTab('chart')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                navTab === 'chart'
                  ? 'border-[#0F172A] text-[#0F172A]'
                  : 'border-transparent hover:text-[#0F172A]'
              }`}
            >
              Carta &amp; Signal
            </button>
            <button
              type="button"
              onClick={() => setNavTab('history')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                navTab === 'history'
                  ? 'border-[#0F172A] text-[#0F172A]'
                  : 'border-transparent hover:text-[#0F172A]'
              }`}
            >
              Sejarah
            </button>
            <button
              type="button"
              onClick={() => setNavTab('sop')}
              className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                navTab === 'sop'
                  ? 'border-[#0F172A] text-[#0F172A]'
                  : 'border-transparent hover:text-[#0F172A]'
              }`}
            >
              SOP FTR
            </button>
          </nav>

          {/* Zone 3: 1 primary action */}
          <button
            type="button"
            onClick={handleManualRefresh}
            disabled={isRefreshing}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[12.5px] font-medium text-white bg-[#0A0A0A] hover:bg-[#1E293B] disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} aria-hidden="true" />
            Segar Semula
          </button>
        </div>

        {/* Compact mobile tab strip (only below sm breakpoint) */}
        <nav
          aria-label="Navigasi mudah alih"
          className="flex sm:hidden items-center border-t border-[#ECEEF2] bg-white px-2"
        >
          {([
            ['chart', 'Carta'],
            ['history', 'Sejarah'],
            ['sop', 'SOP FTR'],
          ] as Array<[NavTab, string]>).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setNavTab(id)}
              className={`flex-1 py-2 text-[12.5px] font-medium border-b-2 whitespace-nowrap cursor-pointer ${
                navTab === id
                  ? 'border-[#0A0A0A] text-[#0F172A]'
                  : 'border-transparent text-[#64748B]'
              }`}
            >
              {label}
            </button>
          ))}
        </nav>
      </header>

      <main id="top" className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-4 sm:py-5 space-y-4">
        {/* Workspace Control Bar: Pair Selector (XAUUSD & WTI only), Timeframe, Chart Source */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-[#E4E7EC] rounded-lg px-3.5 py-2.5">
          {/* Pair switcher with live streaming quotes */}
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Pilih pasangan forex">
            {(['XAUUSD', 'WTI'] as PairKey[]).map((key) => {
              const rt = runtime[key];
              const isSelected = pair === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setPair(key)}
                  data-testid={`pair-btn-${key}`}
                  className={`flex items-center gap-2.5 px-3 py-1.5 rounded-md border text-left transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isSelected
                      ? 'bg-[#0A0A0A] text-white border-[#0A0A0A]'
                      : 'bg-[#FAFAFB] text-[#0F172A] border-[#E4E7EC] hover:bg-[#F1F5F9]'
                  }`}
                >
                  <span className="text-[13px] font-display font-semibold">{PAIR_LABELS[key].short}</span>
                  <span
                    className={`font-mono tabular-nums text-[12.5px] font-medium ${
                      isSelected
                        ? rt.lastTickDir === 'down'
                          ? 'text-[#F472B6]'
                          : 'text-white'
                        : rt.lastTickDir === 'down'
                          ? 'text-[#DB2777]'
                          : 'text-[#0F172A]'
                    }`}
                  >
                    {rt.livePrice > 0 ? formatPrice(key, rt.livePrice) : '...'}
                  </span>
                  <span
                    className={`hidden md:inline font-mono tabular-nums text-[11px] ${
                      isSelected ? 'text-white/75' : 'text-[#64748B]'
                    }`}
                  >
                    {rt.dayChange >= 0 ? '+' : ''}
                    {rt.dayChangePct.toFixed(2)}%
                  </span>
                </button>
              );
            })}
          </div>

          {/* Right controls: Timeframe & Chart Source toggle */}
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex items-center gap-0.5 p-0.5 bg-[#F1F5F9] rounded-md"
              role="group"
              aria-label="Pilih jangka masa"
            >
              {(['M1', 'M5', 'M15'] as TimeframeKey[]).map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  className={`px-2.5 py-1 text-[12px] font-mono font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    timeframe === tf
                      ? 'bg-white text-[#0F172A] shadow-xs'
                      : 'text-[#64748B] hover:text-[#0F172A]'
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>

            <div
              className="inline-flex items-center gap-0.5 p-0.5 bg-[#F1F5F9] rounded-md"
              role="group"
              aria-label="Pilih sumber carta"
            >
              <button
                type="button"
                onClick={() => {
                  setChartSource('ftr');
                  setNavTab('chart');
                }}
                className={`px-2.5 py-1 text-[12px] font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  chartSource === 'ftr'
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                Carta Zon FTR
              </button>
              <button
                type="button"
                onClick={() => {
                  setChartSource('tradingview');
                  setNavTab('chart');
                }}
                className={`px-2.5 py-1 text-[12px] font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  chartSource === 'tradingview'
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                TradingView OANDA
              </button>
            </div>
          </div>
        </div>

        {/* Transient event / error notifications */}
        {eventBanner && (
          <div
            role="status"
            className="px-4 py-2.5 bg-[#0A0A0A] text-white text-[13px] font-medium rounded-md flex items-center justify-between"
          >
            <span>{eventBanner}</span>
            <button
              type="button"
              onClick={() => setEventBanner(null)}
              className="text-white/75 hover:text-white text-[12px] ml-4 cursor-pointer"
            >
              Tutup
            </button>
          </div>
        )}
        {errorMsg && (
          <div
            role="alert"
            className="px-4 py-2.5 bg-[#FDF2F8] border border-[#FBCFE8] text-[#9D174D] text-[13px] rounded-md"
          >
            {errorMsg}
          </div>
        )}

        {/* 4-Column Full-Width KPI Strip */}
        <section
          aria-label="Ringkasan Winrate dan Pips"
          className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-[#E4E7EC] rounded-lg divide-y lg:divide-y-0 divide-x divide-[#ECEEF2] overflow-hidden"
        >
          <div className="px-4 py-3">
            <div className="text-[12px] text-[#64748B]">Winrate Harian</div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span
                className="text-[22px] font-mono tabular-nums font-semibold text-[#0F172A]"
                data-testid="kpi-daily-winrate"
              >
                {statsAll.dailyWinrate.toFixed(1)}%
              </span>
              <span className="text-[12px] font-mono tabular-nums text-[#64748B] whitespace-nowrap">
                {statsAll.dailyWins}W / {statsAll.dailyLosses}L
              </span>
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="text-[12px] text-[#64748B]">Winrate Bulanan</div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span
                className="text-[22px] font-mono tabular-nums font-semibold text-[#0F172A]"
                data-testid="kpi-monthly-winrate"
              >
                {statsAll.monthlyWinrate.toFixed(1)}%
              </span>
              <span className="text-[12px] font-mono tabular-nums text-[#64748B] whitespace-nowrap">
                {statsAll.monthlyWins}W / {statsAll.monthlyLosses}L
              </span>
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="text-[12px] text-[#64748B]">Pips Win</div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span
                className="text-[22px] font-mono tabular-nums font-semibold text-[#059669]"
                data-testid="kpi-pips-win"
              >
                +{statsAll.totalPipsWin.toFixed(1)}
              </span>
              <span className="text-[12px] font-mono tabular-nums text-[#64748B] whitespace-nowrap">
                Bersih {formatPips(statsAll.totalNetPips)}
              </span>
            </div>
          </div>

          <div className="px-4 py-3">
            <div className="text-[12px] text-[#64748B]">Setup Dikunci ({pair})</div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
              {activeSetup ? (
                <>
                  <span
                    className={`text-[20px] font-display font-bold tracking-tight whitespace-nowrap ${
                      activeSetup.direction === 'BUY' ? 'text-[#0A0A0A]' : 'text-[#DB2777]'
                    }`}
                    data-testid="kpi-locked-setup"
                  >
                    {activeSetup.direction} {activeSetup.pattern}
                  </span>
                  <span className="text-[12px] text-[#64748B] whitespace-nowrap">
                    {activeSetup.status === 'ACTIVE' ? 'Aktif' : 'Tunggu FTB'}
                  </span>
                </>
              ) : (
                <span className="text-[16px] font-medium text-[#64748B]">Mengimbas...</span>
              )}
            </div>
          </div>
        </section>

        {/* Active View Content */}
        {navTab === 'chart' && (
          <>
            {/* Dominant Chart + Locked Signal Side Panel */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
              <div className="lg:col-span-8 xl:col-span-9 bg-white border border-[#E4E7EC] rounded-lg overflow-hidden flex flex-col min-h-[420px] lg:min-h-[555px]">
                {chartSource === 'ftr' ? (
                  <FtrLiveChart
                    pair={pair}
                    timeframe={timeframe}
                    candles={activeRuntime.candles}
                    livePrice={activeRuntime.livePrice}
                    lastTickDir={activeRuntime.lastTickDir}
                    setup={activeSetup}
                    tickCount={activeRuntime.tickCount}
                    lastUpdatedText={`${activeRuntime.isLive ? 'Live' : 'Sim'} · ${formatClock(activeRuntime.updatedAt)}`}
                  />
                ) : (
                  <TradingViewOandaChart pair={pair} timeframe={timeframe} />
                )}
              </div>

              <div className="lg:col-span-4 xl:col-span-3 flex flex-col">
                <SignalPanel
                  pair={pair}
                  livePrice={activeRuntime.livePrice}
                  setup={activeSetup}
                  riskConfig={persisted.riskConfig}
                  onChangeRisk={handleRiskChange}
                />
              </div>
            </div>

            {/* History 5 Setup Table directly below chart workspace */}
            <HistoryTable
              items={latestFive}
              pairFilter={historyFilter}
              onChangeFilter={setHistoryFilter}
              stats={statsFiltered}
            />
          </>
        )}

        {navTab === 'history' && (
          <HistoryTable
            items={latestFive}
            pairFilter={historyFilter}
            onChangeFilter={setHistoryFilter}
            stats={statsFiltered}
            expanded
          />
        )}

        {navTab === 'sop' && <SopFtrView pair={pair} setup={activeSetup} />}
      </main>

      {/* Clean Quiet Footer */}
      <footer className="mt-6 border-t border-[#E4E7EC] bg-white">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#64748B]">
          <span>
            FTR Signal Desk · XAUUSD &amp; WTI · Suapan: {activeRuntime.source}
          </span>
          <span>
            Nota: Dagangan forex &amp; komoditi mempunyai risiko tinggi. Gunakan pengurusan risiko berdisiplin.
          </span>
        </div>
      </footer>
    </div>
  );
}
