import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bell, RefreshCw, Send } from 'lucide-react';
import { FtrLiveChart } from './components/FtrLiveChart';
import { HistoryTable } from './components/HistoryTable';
import { SignalPanel } from './components/SignalPanel';
import { SopFtrView } from './components/SopFtrView';
import { TradingViewOandaChart } from './components/TradingViewOandaChart';
import {
  calculateWinrateStats,
  formatPips,
  formatPrice,
  getLatestFiveHistory,
  makeSlotKey,
} from './lib/ftrEngine';
import { loadHistoryBackup, loadPersistedState, saveHistoryBackup, savePersistedState } from './lib/storage';
import { unionHistoryLocal } from './lib/deskExtras';
import type {
  AppPersistedState,
  Candle,
  ChartSource,
  MarketSnapshot,
  NavTab,
  PairKey,
  RiskConfig,
  RiskTier,
  ScannerTimeframe,
  LotRecommendation,
  ServerFtrState,
  SetupDirection,
  SlotKey,
  UsdNewsStatus,
  TelegramStatus,
  TimeframeKey,
} from './lib/types';

const PAIR_LABELS: Record<PairKey, { short: string; full: string }> = {
  XAUUSD: { short: 'XAUUSD', full: 'Emas Spot · OANDA' },
  WTI: { short: 'WTI', full: 'Minyak Mentah · OANDA' },
};

const TF_OPTIONS: Array<{ tf: TimeframeKey; label: string; badge?: string; tier?: RiskTier }> = [
  { tf: 'M5', label: 'M5', badge: 'High Risk', tier: 'high' },
  { tf: 'M15', label: 'M15', badge: 'Low Risk', tier: 'low' },
  { tf: 'M1', label: 'M1' },
];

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
  const [tierFilter, setTierFilter] = useState<'ALL' | RiskTier>('ALL');
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [eventBanner, setEventBanner] = useState<string | null>(null);

  const [persisted, setPersisted] = useState<AppPersistedState>(() => loadPersistedState());
  const [runtime, setRuntime] = useState<Record<PairKey, PairRuntime>>(INITIAL_RUNTIME);
  const [tgStatus, setTgStatus] = useState<TelegramStatus | null>(null);
  const [h1Directions, setH1Directions] = useState<Record<PairKey, SetupDirection | null>>({
    XAUUSD: null,
    WTI: null,
  });
  const [newsStatus, setNewsStatus] = useState<UsdNewsStatus | null>(null);
  const [riskUsc, setRiskUsc] = useState<number>(200);
  const [riskInput, setRiskInput] = useState<string>('200');
  const [lotRecs, setLotRecs] = useState<Partial<Record<SlotKey, LotRecommendation | null>>>({});
  const historySyncBusyRef = useRef(false);
  const [tgMenuOpen, setTgMenuOpen] = useState(false);
  const [tgBusy, setTgBusy] = useState(false);

  const timeframeRef = useRef(timeframe);
  timeframeRef.current = timeframe;

  const bannerTimerRef = useRef<number | null>(null);

  const showNotice = useCallback((msg: string) => {
    setEventBanner(msg);
    if (bannerTimerRef.current) window.clearTimeout(bannerTimerRef.current);
    bannerTimerRef.current = window.setTimeout(() => setEventBanner(null), 6000);
  }, []);

  useEffect(() => {
    savePersistedState(persisted);
  }, [persisted]);

  // Fetch authoritative server-side FTR slots (M5 High Risk & M15 Low Risk) and history
  const fetchServerState = useCallback(async () => {
    try {
      const res = await fetch('/api/ftr/state', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as ServerFtrState;
      if (data.h1Direction) {
        setH1Directions({
          XAUUSD: data.h1Direction.XAUUSD ?? null,
          WTI: data.h1Direction.WTI ?? null,
        });
      }
      if (data.news) setNewsStatus(data.news);
      if (typeof data.riskUsc === 'number') setRiskUsc(data.riskUsc);
      if (data.lotRecommendations) setLotRecs(data.lotRecommendations);

      // Persistent history: mirror server history into localStorage, and restore the backup
      // to the server when the server lost records (Render restart / redeploy).
      const serverHistory = Array.isArray(data.history) ? data.history : [];
      const backup = unionHistoryLocal(loadHistoryBackup(), loadPersistedState().history ?? []);
      const serverIds = new Set(serverHistory.map((r) => r.id));
      const missingOnServer = backup.filter((r) => r && typeof r.id === 'string' && !serverIds.has(r.id));
      let merged = unionHistoryLocal(serverHistory, backup);
      if (missingOnServer.length > 0 && !historySyncBusyRef.current) {
        historySyncBusyRef.current = true;
        try {
          const syncRes = await fetch('/api/ftr/history/sync', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ history: backup }),
          });
          if (syncRes.ok) {
            const syncData = (await syncRes.json()) as { history?: ServerFtrState['history']; added?: number };
            if (Array.isArray(syncData.history)) merged = unionHistoryLocal(syncData.history, backup);
          }
        } catch {
          // retry on next poll
        } finally {
          historySyncBusyRef.current = false;
        }
      }
      saveHistoryBackup(merged);
      setPersisted((prev) => ({
        ...prev,
        slots: data.slots ?? prev.slots,
        history: merged,
      }));
    } catch {
      // keep existing state on transient error
    }
  }, []);

  const fetchTelegramStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/telegram/status', { cache: 'no-store' });
      if (!res.ok) return;
      const data = (await res.json()) as TelegramStatus;
      setTgStatus(data);
      if (typeof data.riskUsc === 'number') {
        setRiskUsc(data.riskUsc);
        setRiskInput(String(data.riskUsc));
      }
    } catch {
      // ignore
    }
  }, []);

  const handleToggleTelegramTier = async (tier: RiskTier) => {
    if (!tgStatus || tgBusy) return;
    setTgBusy(true);
    try {
      const next = { ...tgStatus.tiers, [tier]: !tgStatus.tiers[tier] };
      const res = await fetch('/api/telegram/preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
      if (res.ok) {
        const data = (await res.json()) as { ok: boolean; tiers: Record<RiskTier, boolean> };
        setTgStatus((prev) => (prev ? { ...prev, tiers: data.tiers } : prev));
        showNotice(
          `Notifikasi Telegram ${tier === 'high' ? 'High Risk (M5)' : 'Low Risk (M15)'} ${data.tiers[tier] ? 'diaktifkan' : 'dimatikan'}.`,
        );
      }
    } finally {
      setTgBusy(false);
    }
  };

  const handleTestTelegram = async () => {
    if (tgBusy) return;
    setTgBusy(true);
    try {
      const res = await fetch('/api/telegram/test', { method: 'POST' });
      const data = (await res.json()) as { ok: boolean; message: string };
      showNotice(data.ok ? 'Ujian mesej Telegram berjaya dihantar!' : data.message);
    } catch {
      showNotice('Gagal menghantar ujian Telegram.');
    } finally {
      setTgBusy(false);
    }
  };

  const handleSaveRiskUsc = async () => {
    const n = Number(riskInput);
    if (!Number.isFinite(n) || n <= 0) {
      showNotice('Sila masukkan nilai risiko USC yang sah (contoh 200).');
      return;
    }
    setTgBusy(true);
    try {
      const res = await fetch('/api/telegram/preferences', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ riskUsc: n }),
      });
      if (res.ok) {
        const data = (await res.json()) as { riskUsc?: number };
        if (typeof data.riskUsc === 'number') {
          setRiskUsc(data.riskUsc);
          setRiskInput(String(data.riskUsc));
        }
        showNotice('Risiko cadangan lot ditetapkan kepada ' + String(data.riskUsc ?? n) + ' USC.');
        void fetchServerState();
      }
    } catch {
      showNotice('Gagal menyimpan tetapan risiko.');
    } finally {
      setTgBusy(false);
    }
  };

  // Fetch real live market snapshot for a pair + timeframe
  const fetchPairMarket = useCallback(async (targetPair: PairKey, targetTf: TimeframeKey, manual = false) => {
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
    } catch {
      setErrorMsg('Sambungan suapan pasaran terganggu sementara. Carta meneruskan kemas kini tempatan.');
    } finally {
      if (manual) setIsRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void fetchPairMarket('XAUUSD', timeframe);
    void fetchPairMarket('WTI', timeframe);
  }, [timeframe, fetchPairMarket]);

  useEffect(() => {
    void fetchServerState();
    void fetchTelegramStatus();
    const stateId = window.setInterval(() => {
      void fetchServerState();
    }, 2500);
    return () => window.clearInterval(stateId);
  }, [fetchServerState, fetchTelegramStatus]);

  useEffect(() => {
    const id = window.setInterval(() => {
      void fetchPairMarket('XAUUSD', timeframeRef.current);
      void fetchPairMarket('WTI', timeframeRef.current);
    }, 1500);
    return () => window.clearInterval(id);
  }, [fetchPairMarket]);

  const activeRuntime = runtime[pair];
  const scannerTfForChart: ScannerTimeframe = timeframe === 'M15' ? 'M15' : 'M5';
  const activeSetup = persisted.slots[makeSlotKey(pair, scannerTfForChart)]?.lockedSetup ?? null;
  const m5Setup = persisted.slots[makeSlotKey(pair, 'M5')]?.lockedSetup ?? null;
  const m15Setup = persisted.slots[makeSlotKey(pair, 'M15')]?.lockedSetup ?? null;

  const statsAll = useMemo(
    () => calculateWinrateStats(persisted.history, new Date(), 'ALL', 'ALL'),
    [persisted.history],
  );

  const statsFiltered = useMemo(
    () => calculateWinrateStats(persisted.history, new Date(), historyFilter, tierFilter),
    [persisted.history, historyFilter, tierFilter],
  );

  const latestFive = useMemo(
    () => getLatestFiveHistory(persisted.history, historyFilter, tierFilter),
    [persisted.history, historyFilter, tierFilter],
  );

  const handleRiskChange = useCallback((next: RiskConfig) => {
    setPersisted((prev) => ({ ...prev, riskConfig: next }));
  }, []);

  const handleManualRefresh = () => {
    void fetchPairMarket('XAUUSD', timeframe, true);
    void fetchPairMarket('WTI', timeframe, true);
    void fetchServerState();
    void fetchTelegramStatus();
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F6F7F9] text-[#0F172A]">
      {/* Top Bar */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-xs border-b border-[#E4E7EC]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3 sm:gap-6">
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

          <div className="flex items-center gap-2 relative">
            <button
              type="button"
              onClick={() => setTgMenuOpen((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                tgStatus?.configured
                  ? 'bg-[#ECFDF5] text-[#047857] border-[#A7F3D0] hover:bg-[#D1FAE5]'
                  : 'bg-[#FAFAFB] text-[#64748B] border-[#E4E7EC] hover:bg-[#F1F5F9]'
              }`}
            >
              <Bell className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Telegram {tgStatus?.configured ? 'Aktif' : 'Off'}</span>
            </button>

            {tgMenuOpen && (
              <div className="absolute right-0 top-11 w-72 bg-white border border-[#E4E7EC] rounded-lg shadow-lg p-3.5 z-40 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[13px] font-semibold text-[#0F172A]">Alert Telegram</span>
                  <span
                    className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                      tgStatus?.configured
                        ? 'bg-[#ECFDF5] text-[#047857]'
                        : 'bg-[#F1F5F9] text-[#64748B]'
                    }`}
                  >
                    {tgStatus?.configured ? 'Disambung' : 'Belum Konfigurasi'}
                  </span>
                </div>

                <div className="space-y-2 text-[12.5px]">
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="text-[#334155]">High Risk (M5)</span>
                    <input
                      type="checkbox"
                      checked={Boolean(tgStatus?.tiers.high)}
                      disabled={tgBusy || !tgStatus?.configured}
                      onChange={() => void handleToggleTelegramTier('high')}
                      className="w-4 h-4 accent-[#0A0A0A] cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="text-[#334155]">Low Risk (M15)</span>
                    <input
                      type="checkbox"
                      checked={Boolean(tgStatus?.tiers.low)}
                      disabled={tgBusy || !tgStatus?.configured}
                      onChange={() => void handleToggleTelegramTier('low')}
                      className="w-4 h-4 accent-[#0A0A0A] cursor-pointer"
                    />
                  </label>
                </div>

                <div className="space-y-1.5 border-t border-[#ECEEF2] pt-2.5">
                  <label className="text-[12.5px] text-[#334155] font-medium" htmlFor="risk-usc-input">
                    Risiko per setup (USC) untuk cadangan lot
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="risk-usc-input"
                      type="number"
                      min={1}
                      step={10}
                      value={riskInput}
                      onChange={(e) => setRiskInput(e.target.value)}
                      className="w-24 px-2 py-1 text-[12.5px] font-mono border border-[#E4E7EC] rounded-md"
                      data-testid="risk-usc-input"
                    />
                    <button
                      type="button"
                      disabled={tgBusy}
                      onClick={() => void handleSaveRiskUsc()}
                      className="px-2.5 py-1 text-[12px] font-medium border border-[#E4E7EC] rounded-md hover:bg-[#F8FAFC] cursor-pointer"
                    >
                      Simpan
                    </button>
                    {[200, 500].map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => setRiskInput(String(v))}
                        className="px-2 py-1 text-[11.5px] text-[#475569] bg-[#F1F5F9] rounded-md cursor-pointer"
                      >
                        {v}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-[#64748B]">Semasa: {riskUsc} USC · XAUUSDc 0.01 lot = 0.10 USC/pip</p>
                </div>

                <button
                  type="button"
                  disabled={tgBusy || !tgStatus?.configured}
                  onClick={() => void handleTestTelegram()}
                  className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-[12px] font-medium text-white bg-[#0A0A0A] hover:bg-[#1E293B] disabled:opacity-50 rounded-md transition-colors cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" aria-hidden="true" />
                  Hantar Ujian Telegram
                </button>
              </div>
            )}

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
        </div>

        {/* Compact mobile tab strip */}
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
        {/* Workspace Control Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-[#E4E7EC] rounded-lg px-3.5 py-2.5">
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

          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex items-center gap-0.5 p-0.5 bg-[#F1F5F9] rounded-md"
              role="group"
              aria-label="Pilih jangka masa"
            >
              {TF_OPTIONS.map((opt) => (
                <button
                  key={opt.tf}
                  type="button"
                  onClick={() => setTimeframe(opt.tf)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-mono font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    timeframe === opt.tf
                      ? 'bg-white text-[#0F172A] shadow-xs'
                      : 'text-[#64748B] hover:text-[#0F172A]'
                  }`}
                >
                  <span>{opt.label}</span>
                  {opt.badge && (
                    <span
                      className={`font-sans text-[10px] font-semibold px-1.5 py-0.2 rounded-full ${
                        opt.tier === 'high'
                          ? 'bg-[#FEF3C7] text-[#B45309]'
                          : 'bg-[#ECFDF5] text-[#047857]'
                      }`}
                    >
                      {opt.badge}
                    </span>
                  )}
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

        <section
          aria-label="Berita Merah USD"
          data-testid="usd-news-banner"
          className={
            'flex flex-wrap items-center gap-2 rounded-lg px-4 py-2.5 border ' +
            (newsStatus?.blocked ? 'bg-[#FEF2F2] border-[#FECACA]' : 'bg-white border-[#E4E7EC]')
          }
        >
          <span
            className={
              'inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11.5px] font-semibold border ' +
              (newsStatus?.blocked
                ? 'bg-[#DC2626] text-white border-[#DC2626]'
                : newsStatus && !newsStatus.available
                  ? 'bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]'
                  : 'bg-[#F1F5F9] text-[#475569] border-[#E2E8F0]')
            }
          >
            {newsStatus?.blocked ? 'Berita Merah USD · Setup baru dijeda' : 'Berita Merah USD'}
          </span>
          <span className="text-[12px] text-[#475569]">
            {!newsStatus
              ? 'Memuatkan kalendar berita...'
              : !newsStatus.available
                ? 'Kalendar tidak tersedia — tapisan berita tidak digunakan sementara'
                : newsStatus.blocked && newsStatus.activeEvent
                  ? newsStatus.activeEvent.title + ' · ' + newsStatus.activeEvent.timeMyt + ' — tiada setup baru ±30 minit (trade aktif terus diurus: BE / TP / SL)'
                  : newsStatus.nextEvent
                    ? 'Seterusnya: ' + newsStatus.nextEvent.title + ' · ' + newsStatus.nextEvent.timeMyt +
                      (newsStatus.nextEvent.minutesUntil !== undefined
                        ? ' (' + (newsStatus.nextEvent.minutesUntil >= 60
                            ? Math.floor(newsStatus.nextEvent.minutesUntil / 60) + 'j ' + (newsStatus.nextEvent.minutesUntil % 60) + 'm'
                            : newsStatus.nextEvent.minutesUntil + 'm') + ' lagi)'
                        : '')
                    : 'Tiada berita merah USD akan datang minggu ini'}
          </span>
        </section>

        <section
          aria-label="Arah H1 semasa"
          className="flex flex-wrap items-center gap-2 bg-white border border-[#E4E7EC] rounded-lg px-4 py-2.5"
          data-testid="h1-direction-strip"
        >
          <span className="text-[12px] font-medium text-[#475569]">Tapisan Arah H1 · 24 jam</span>
          {(['XAUUSD', 'WTI'] as PairKey[]).map((key) => {
            const dir = h1Directions[key];
            return (
              <span
                key={key}
                className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11.5px] font-semibold border ${
                  dir === 'BUY'
                    ? 'bg-[#0A0A0A] text-white border-[#0A0A0A]'
                    : dir === 'SELL'
                      ? 'bg-[#FDF2F8] text-[#BE185D] border-[#FBCFE8]'
                      : 'bg-[#F1F5F9] text-[#64748B] border-[#E2E8F0]'
                }`}
              >
                {key} · Arah H1: {dir ?? 'Menunggu'}
              </span>
            );
          })}
          <span className="text-[11.5px] text-[#64748B]">
            Setup baru hanya dikunci searah H1 · BE bila +50 pip
          </span>
        </section>

        {/* Dual-Tier Setup Overview Strip for Active Pair (M5 High Risk & M15 Low Risk) */}
        <section
          aria-label="Ringkasan Setup M5 High Risk dan M15 Low Risk"
          className="grid grid-cols-1 md:grid-cols-2 gap-3"
        >
          {([
            { tf: 'M5' as ScannerTimeframe, tier: 'high' as RiskTier, title: 'High Risk · M5', setup: m5Setup },
            { tf: 'M15' as ScannerTimeframe, tier: 'low' as RiskTier, title: 'Low Risk · M15', setup: m15Setup },
          ]).map((card) => {
            const selected = scannerTfForChart === card.tf;
            return (
              <button
                key={card.tf}
                type="button"
                onClick={() => setTimeframe(card.tf)}
                className={`text-left bg-white rounded-lg border px-4 py-3 transition-colors cursor-pointer ${
                  selected
                    ? 'border-[#0F172A] ring-1 ring-[#0F172A]/10'
                    : 'border-[#E4E7EC] hover:border-[#CBD5E1]'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                      card.tier === 'high'
                        ? 'bg-[#FEF3C7] text-[#B45309]'
                        : 'bg-[#ECFDF5] text-[#047857]'
                    }`}
                  >
                    {card.title}
                  </span>
                  <span className="text-[11.5px] text-[#64748B] font-mono">
                    {card.setup
                      ? card.setup.status === 'ACTIVE'
                        ? card.setup.beArmed
                          ? 'BE +50p Aktif'
                          : 'FTB Aktif'
                        : 'Menunggu FTB'
                      : 'Mengimbas...'}
                  </span>
                </div>
                {card.setup ? (
                  <div className="mt-2 flex flex-wrap items-baseline justify-between gap-2">
                    <div className="flex items-baseline gap-2">
                      <span
                        className={`text-[16px] font-display font-bold ${
                          card.setup.direction === 'BUY' ? 'text-[#0A0A0A]' : 'text-[#DB2777]'
                        }`}
                      >
                        {card.setup.direction} {card.setup.pair}
                      </span>
                      <span className="text-[12px] text-[#64748B]">{card.setup.pattern}</span>
                    </div>
                    <div className="text-[12px] font-mono tabular-nums text-[#334155]">
                      Entry {formatPrice(card.setup.pair, card.setup.entryPrice)} · SL{' '}
                      {card.setup.beArmed
                        ? `${formatPrice(card.setup.pair, card.setup.entryPrice)} (BE)`
                        : formatPrice(card.setup.pair, card.setup.stopLoss)}{' '}
                      · TP{' '}
                      {formatPrice(card.setup.pair, card.setup.takeProfit)}
                    </div>
                    {(() => {
                      const rec = lotRecs[(pair + ':' + card.tf) as SlotKey];
                      if (!rec) return null;
                      return (
                        <div
                          className="basis-full text-[12px] font-mono tabular-nums text-[#0F172A]"
                          data-testid={'lot-rec-' + card.tf}
                        >
                          Risiko {rec.riskUsc} USC → Cadangan Lot: {rec.recommendedLot.toFixed(2)} lot (
                          {rec.layerCount001} layer × 0.01) · SL {rec.slPips.toFixed(1)} pip
                          {card.setup.pair === 'WTI' ? ' · WTI standard (anggaran)' : ''}
                          {rec.minLotClamped ? ' · lot minimum' : ''}
                        </div>
                      );
                    })()}
                  </div>
                ) : (
                  <div className="mt-2 text-[12.5px] text-[#64748B]">
                    Menunggu setup FTR baru {card.tf} untuk {pair}...
                  </div>
                )}
              </button>
            );
          })}
        </section>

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

        {/* 4-Column KPI Strip */}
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
                {(statsAll.dailyBreakevens ?? 0) > 0 ? ` / ${statsAll.dailyBreakevens}BE` : ''}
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
                {(statsAll.monthlyBreakevens ?? 0) > 0 ? ` / ${statsAll.monthlyBreakevens}BE` : ''}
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
            <div className="text-[12px] text-[#64748B]">
              Setup Dikunci ({pair} · {scannerTfForChart === 'M15' ? 'Low Risk' : 'High Risk'})
            </div>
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
                    {activeSetup.status === 'ACTIVE'
                      ? activeSetup.beArmed
                        ? 'BE +50p Aktif'
                        : 'Aktif'
                      : 'Tunggu FTB'}
                  </span>
                </>
              ) : (
                <span className="text-[16px] font-medium text-[#64748B]">Mengimbas...</span>
              )}
            </div>
          </div>
        </section>

        {navTab === 'chart' && (
          <>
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
                  h1Direction={h1Directions[pair]}
                />
              </div>
            </div>

            <HistoryTable
              items={latestFive}
              pairFilter={historyFilter}
              onChangeFilter={setHistoryFilter}
              tierFilter={tierFilter}
              onChangeTierFilter={setTierFilter}
              stats={statsFiltered}
              exportHref="/api/ftr/history.csv"
            />
          </>
        )}

        {navTab === 'history' && (
          <HistoryTable
            items={latestFive}
            pairFilter={historyFilter}
            onChangeFilter={setHistoryFilter}
            tierFilter={tierFilter}
            onChangeTierFilter={setTierFilter}
            stats={statsFiltered}
            expanded
            exportHref="/api/ftr/history.csv"
          />
        )}

        {navTab === 'sop' && <SopFtrView pair={pair} setup={activeSetup} />}
      </main>

      <footer className="mt-6 border-t border-[#E4E7EC] bg-white">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-[#64748B]">
          <span>
            FTR Signal Desk · XAUUSD &amp; WTI · M5 High Risk &amp; M15 Low Risk · Suapan: {activeRuntime.source}
          </span>
          <span>
            Nota: Dagangan forex &amp; komoditi mempunyai risiko tinggi. Gunakan pengurusan risiko berdisiplin.
          </span>
        </div>
      </footer>
    </div>
  );
}
