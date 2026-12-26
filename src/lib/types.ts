export type PairKey = 'XAUUSD' | 'WTI';
export type TimeframeKey = 'M1' | 'M5' | 'M15';
export type ScannerTimeframe = 'M5' | 'M15';
export type RiskTier = 'high' | 'low';
export type SlotKey = 'XAUUSD:M5' | 'XAUUSD:M15' | 'WTI:M5' | 'WTI:M15';
export type SetupDirection = 'BUY' | 'SELL';
export type SetupStatus = 'WAITING_FTB' | 'ACTIVE';
export type SetupOutcome = 'WIN' | 'LOSS' | 'MISSED_TP' | 'BE';
export type NavTab = 'chart' | 'history' | 'sop';
export type ChartSource = 'ftr' | 'tradingview';

export interface Candle {
  time: number; // unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface MarketSnapshot {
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
  candles: Candle[];
}

export interface MarketFeedStatus {
  mode: 'tradingview_oanda' | 'connecting';
  environment: 'tradingview';
  message: string;
  wsConnected: boolean;
  xauLive: boolean;
  wtiLive: boolean;
  updatedAt: number;
  h1Direction?: Record<PairKey, SetupDirection | null>;
  h1ClosedBars?: Record<PairKey, number>;
  h1Bars?: Record<PairKey, number>;
}

export interface TelegramStatus {
  configured: boolean;
  hasToken: boolean;
  hasChatId: boolean;
  tiers: Record<RiskTier, boolean>;
  riskUsc?: number;
}

export interface FtrSetup {
  id: string;
  pair: PairKey;
  timeframe: TimeframeKey;
  riskTier: RiskTier;
  riskLabel: string;
  direction: SetupDirection;
  pattern: 'DBR' | 'RBD';
  status: SetupStatus;
  locked: true;
  nonRepaint: true;
  snrLevel: number;
  breakoutTime: number;
  baseStartTime: number;
  baseEndTime: number;
  zoneHigh: number;
  zoneLow: number;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  riskPips: number;
  rewardPips: number;
  riskReward: number;
  zoneFresh: boolean;
  createdAt: string; // ISO string
  enteredAt?: string; // ISO string when FTB triggered
  h1Direction?: SetupDirection; // H1 close-line BO direction when the setup was locked
  beArmed?: boolean; // true once price reached +50 pips and SL moved to entry
  beArmedAt?: number; // unix ms when BE was armed
  notes: string;
  sopChecklist: {
    snrIdentified: boolean;
    breakoutConfirmed: boolean;
    baseMarkedFresh: boolean;
    ftbTriggered: boolean;
    riskDefined: boolean;
  };
}

export interface ClosedSetupRecord {
  id: string;
  pair: PairKey;
  timeframe: TimeframeKey;
  riskTier?: RiskTier;
  riskLabel?: string;
  direction: SetupDirection;
  pattern: 'DBR' | 'RBD';
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  zoneLow?: number;
  zoneHigh?: number;
  closePrice: number;
  outcome: SetupOutcome;
  pips: number; // positive for WIN, negative for LOSS, 0 for MISSED_TP / BE
  beArmed?: boolean;
  riskReward: number;
  openedAt: string; // ISO
  closedAt: string; // ISO
}

export interface WinrateStats {
  dailyTotal: number;
  dailyWins: number;
  dailyLosses: number;
  dailyWinrate: number;
  dailyPips: number;
  dailyBreakevens: number;
  monthlyTotal: number;
  monthlyWins: number;
  monthlyLosses: number;
  monthlyWinrate: number;
  monthlyPips: number;
  monthlyBreakevens: number;
  totalPipsWin: number; // sum of positive winning pips
  totalNetPips: number;
}

export interface RiskConfig {
  accountBalance: number;
  riskPercent: number;
}

export interface PositionCalculation {
  riskAmount: number;
  potentialProfit: number;
  lotSize: number;
  pipValuePerLot: number;
  riskReward: number;
}

export interface PairState {
  lockedSetup: FtrSetup | null;
  lastScannedCandleTime: number;
}

export interface ServerFtrState {
  slots: Record<SlotKey, PairState>;
  history: ClosedSetupRecord[];
  updatedAt: string;
  h1Direction?: Record<PairKey, SetupDirection | null>;
  h1ClosedBars?: Record<PairKey, number>;
  news?: UsdNewsStatus;
  riskUsc?: number;
  lotRecommendations?: Partial<Record<SlotKey, LotRecommendation | null>>;
}

export interface LotRecommendation {
  pair: PairKey;
  riskUsc: number;
  slDistance: number;
  slPips: number;
  recommendedLot: number;
  layerCount001: number;
  minLotClamped: boolean;
  estRiskUsc: number;
  accountLabel: string;
}

export interface UsdNewsEventInfo {
  title: string;
  timeMs: number;
  timeMyt: string;
  minutesUntil?: number;
  minutesSince?: number;
}

export interface UsdNewsStatus {
  available: boolean;
  blocked: boolean;
  windowMinutes: number;
  activeEvent: UsdNewsEventInfo | null;
  nextEvent: UsdNewsEventInfo | null;
  previousEvent: UsdNewsEventInfo | null;
  upcoming: UsdNewsEventInfo[];
  fetchedAt: string | null;
  source: string;
  note?: string;
}

export interface AppPersistedState {
  version: number;
  pairs: Record<PairKey, PairState>;
  slots: Record<SlotKey, PairState>;
  history: ClosedSetupRecord[]; // newest first, up to 200 stored, top 5 displayed
  riskConfig: RiskConfig;
}
