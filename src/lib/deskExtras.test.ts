import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceLockedSetup } from './ftrEngine';
import {
  buildTelegramFtbMessage,
  buildTelegramMissedTpMessage,
  computeNewsStatus,
  conservativeSlDistance,
  historyToCsv,
  mergeHistory,
  parseUsdHighImpactEvents,
  recommendLot,
  recommendLotForSetup,
  sanitizeRiskUsc,
  HISTORY_CSV_HEADER,
} from './deskExtras';
import type { ClosedSetupRecord, FtrSetup } from './types';

function setup(over: Partial<FtrSetup> = {}): FtrSetup {
  return {
    id: 'XAUUSD-M5-BUY-1',
    pair: 'XAUUSD',
    timeframe: 'M5',
    riskTier: 'high',
    riskLabel: 'High Risk (M5)',
    direction: 'BUY',
    pattern: 'DBR',
    status: 'WAITING_FTB',
    locked: true,
    nonRepaint: true,
    snrLevel: 3630,
    breakoutTime: 1,
    baseStartTime: 1,
    baseEndTime: 2,
    zoneHigh: 3632,
    zoneLow: 3630,
    entryPrice: 3631,
    stopLoss: 3627,
    takeProfit: 3642,
    riskPips: 40,
    rewardPips: 110,
    riskReward: 2.75,
    zoneFresh: true,
    createdAt: '2026-12-24T02:00:00.000Z',
    notes: '',
    sopChecklist: { snrIdentified: true, breakoutConfirmed: true, baseMarkedFresh: true, ftbTriggered: false, riskDefined: true },
    ...over,
  };
}

function rec(id: string, over: Partial<ClosedSetupRecord> = {}): ClosedSetupRecord {
  return {
    id,
    pair: 'XAUUSD',
    timeframe: 'M15',
    riskTier: 'low',
    riskLabel: 'Low Risk (M15)',
    direction: 'SELL',
    pattern: 'RBD',
    entryPrice: 3631,
    stopLoss: 3636,
    takeProfit: 3620,
    zoneLow: 3630,
    zoneHigh: 3632,
    closePrice: 3620,
    outcome: 'WIN',
    pips: 110,
    riskReward: 2.2,
    openedAt: '2026-12-24T02:00:00.000Z',
    closedAt: '2026-12-24T04:30:00.000Z',
    ...over,
  };
}

test('FTB trigger: WAITING_FTB -> ACTIVE when price touches zone', () => {
  const res = advanceLockedSetup(setup(), 3631.5, '2026-12-24T03:00:00.000Z');
  assert.equal(res.nextSetup?.status, 'ACTIVE');
  const msg = buildTelegramFtbMessage(res.nextSetup!, 3631.5, 200);
  assert.match(msg, /FTB Masuk Zon \(Entry Aktif\)/);
  assert.match(msg, /XAU\/USD/);
  assert.match(msg, /High Risk \(M5\) · M5/);
  assert.match(msg, /Zon Entry:<\/b> 3630\.000 – 3632\.000/);
  assert.match(msg, /Harga Trigger:<\/b> 3631\.500/);
  assert.match(msg, /Cadangan Lot/);
});

test('Missed TP: waiting setup reaches TP without FTB, recorded with 0 pips and alert asks to delete pending', () => {
  const res = advanceLockedSetup(setup(), 3642.5, '2026-12-24T03:00:00.000Z');
  assert.equal(res.nextSetup, null);
  assert.equal(res.closedRecord?.outcome, 'MISSED_TP');
  assert.equal(res.closedRecord?.pips, 0);
  assert.equal(res.closedRecord?.zoneLow, 3630);
  const msg = buildTelegramMissedTpMessage(res.closedRecord!);
  assert.match(msg, /Missed TP — Padam Pending Limit/);
  assert.match(msg, /Padam order pending limit/);
  assert.match(msg, /3630\.000 – 3632\.000/);
});

test('lot recommendation XAUUSDc: risk 200 USC, conservative outer edge', () => {
  const s = setup();
  // BUY: outer edge zoneHigh 3632 -> SL 3627 = 5.00 = 50 pips
  assert.equal(conservativeSlDistance(s), 5);
  const r = recommendLotForSetup(s, 200);
  // 200 / (5 * 100) = 0.40 lot
  assert.equal(r.recommendedLot, 0.4);
  assert.equal(r.layerCount001, 40);
  assert.equal(r.slPips, 50);
  assert.ok(r.estRiskUsc <= 200);
});

test('lot recommendation rounds DOWN so risk never exceeds target, min 0.01', () => {
  // distance 3.30 -> 200 / 330 = 0.606 -> 0.60
  const r = recommendLot('XAUUSD', 3.3, 200);
  assert.equal(r.recommendedLot, 0.6);
  assert.equal(r.layerCount001, 60);
  const tiny = recommendLot('XAUUSD', 250, 200);
  assert.equal(tiny.recommendedLot, 0.01);
  assert.equal(tiny.layerCount001, 1);
  assert.equal(tiny.minLotClamped, true);
});

test('lot recommendation WTI uses standard contract estimate and is labelled', () => {
  // WTI: SL distance 0.50 (50 pips), 0.01 lot = 10 USC/pip -> 500 USC / (50*10) = 1.00? 500/(50*10)=1.0
  const r = recommendLot('WTI', 0.5, 500);
  assert.equal(r.slPips, 50);
  assert.equal(r.recommendedLot, 0.01);
  assert.equal(r.layerCount001, 1);
  const s = setup({ pair: 'WTI', direction: 'SELL', zoneLow: 70.0, zoneHigh: 70.2, entryPrice: 70.1, stopLoss: 70.6 });
  // SELL outer edge zoneLow 70.0 -> SL 70.6 = 0.60
  assert.ok(Math.abs(conservativeSlDistance(s) - 0.6) < 1e-9);
  const msg = buildTelegramFtbMessage({ ...s, status: 'ACTIVE' }, 70.05, 200);
  assert.match(msg, /WTI/);
  assert.match(msg, /lot standard/);
});

test('risk setting sanitizer', () => {
  assert.equal(sanitizeRiskUsc(undefined), 200);
  assert.equal(sanitizeRiskUsc('500'), 500);
  assert.equal(sanitizeRiskUsc(-5), 200);
  assert.equal(sanitizeRiskUsc('abc'), 200);
});

test('USD red news ±30 min window blocks only inside window', () => {
  const events = parseUsdHighImpactEvents([
    { title: 'Core PCE Price Index m/m', country: 'USD', impact: 'High', date: '2026-12-23T08:30:00-05:00' },
    { title: 'Low thing', country: 'USD', impact: 'Low', date: '2026-12-23T08:30:00-05:00' },
    { title: 'ECB', country: 'EUR', impact: 'High', date: '2026-12-23T08:30:00-05:00' },
  ]);
  assert.equal(events.length, 1);
  const t = Date.parse('2026-12-23T08:30:00-05:00');
  assert.equal(events[0].timeMyt, '23/12 21:30 MYT');
  assert.equal(computeNewsStatus(events, t - 31 * 60_000, { available: true }).blocked, false);
  assert.equal(computeNewsStatus(events, t - 30 * 60_000, { available: true }).blocked, true);
  assert.equal(computeNewsStatus(events, t + 29 * 60_000, { available: true }).blocked, true);
  assert.equal(computeNewsStatus(events, t + 31 * 60_000, { available: true }).blocked, false);
  const before = computeNewsStatus(events, t - 90 * 60_000, { available: true });
  assert.equal(before.nextEvent?.minutesUntil, 90);
  // unavailable feed -> never blocks
  assert.equal(computeNewsStatus(events, t, { available: false }).blocked, false);
});

test('news pause does not stop management of active trades (engine independent of news)', () => {
  const active = setup({ status: 'ACTIVE', enteredAt: '2026-12-24T03:00:00.000Z' });
  const be = advanceLockedSetup(active, 3636, '2026-12-24T03:30:00.000Z');
  assert.equal(be.nextSetup?.beArmed, true);
  const tp = advanceLockedSetup(be.nextSetup, 3642, '2026-12-24T03:40:00.000Z');
  assert.equal(tp.closedRecord?.outcome, 'WIN');
});

test('history merge restores missing records idempotently, deduped by id, rejects junk', () => {
  const server = [rec('a')];
  const backup = [rec('a', { pips: 999 }), rec('b', { closedAt: '2026-12-23T04:30:00.000Z' }), { id: 5 }, null];
  const m1 = mergeHistory(server, backup);
  assert.equal(m1.added, 1);
  assert.deepEqual(m1.history.map((r) => r.id), ['a', 'b']);
  assert.equal(m1.history[0].pips, 110); // server record wins
  const m2 = mergeHistory(m1.history, backup);
  assert.equal(m2.added, 0);
  assert.equal(m2.history.length, 2);
  // missed tp pips forced to 0
  const m3 = mergeHistory([], [rec('c', { outcome: 'MISSED_TP', pips: 50 })]);
  assert.equal(m3.history[0].pips, 0);
});

test('CSV export has required headers, MYT times and rows', () => {
  const csv = historyToCsv([rec('a', { beArmed: true }), rec('m', { outcome: 'MISSED_TP', pips: 0 })]);
  const lines = csv.replace(/^\uFEFF/, '').trim().split('\r\n');
  assert.equal(lines[0], HISTORY_CSV_HEADER.join(','));
  assert.equal(lines[0], 'ID,Masa (MYT),Pair,Timeframe,Tier,Arah,Status,Zon Entry,SL,TP,Pips,BE Aktif,Masa Tutup (MYT)');
  assert.equal(lines.length, 3);
  assert.match(lines[1], /^a,24\/12 10:00 MYT,XAUUSD,M15,Low Risk \(M15\),SELL,TP \(Win\),3630\.000 - 3632\.000,3636\.000,3620\.000,110\.0,Ya,24\/12 12:30 MYT$/);
  assert.match(lines[2], /Missed TP/);
});
