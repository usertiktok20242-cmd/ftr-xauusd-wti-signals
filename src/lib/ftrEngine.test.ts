import test from 'node:test';
import assert from 'node:assert/strict';
import {
  advanceLockedSetup,
  appendClosedHistory,
  calculateFloatingPips,
  calculatePositionSize,
  calculateWinrateStats,
  createSeedState,
  detectFreshFtrSetup,
  getRiskLabelForTimeframe,
  getRiskTierForTimeframe,
  getLatestFiveHistory,
  makeSetupZoneKey,
  priceDiffToPips,
} from './ftrEngine';
import type { Candle, FtrSetup } from './types';

function makeBullishFtrCandles(): Candle[] {
  const baseTime = 1798100000;
  const rows: Array<[number, number, number, number]> = [
    // Initial range leading to Major Resistance around 3630.00
    [3622, 3624, 3621, 3623],
    [3623, 3625, 3622, 3624],
    [3624, 3626, 3623, 3625],
    [3625, 3630.0, 3624, 3628.5], // pivot high (Major Resistance 3630.00)
    [3628.5, 3629, 3625.5, 3626],
    [3626, 3627, 3624.5, 3625],
    [3625, 3626.5, 3624, 3625.5],
    [3625.5, 3628, 3625, 3627.5],
    // Strong breakout above 3630.00
    [3627.5, 3633.0, 3627.2, 3632.6],
    // FTR Base (small retracement failing to return below 3630.00)
    [3632.6, 3633.1, 3630.8, 3631.4],
    [3631.4, 3632.4, 3630.9, 3632.0],
    // Rally leg away from Base leaving it Fresh
    [3632.0, 3636.2, 3631.9, 3635.8],
    [3635.8, 3638.5, 3635.2, 3638.0],
    [3638.0, 3639.2, 3636.8, 3638.6],
    [3638.6, 3639.8, 3637.4, 3639.0],
    [3639.0, 3640.5, 3638.0, 3639.9],
    [3639.9, 3641.0, 3638.5, 3640.2],
    [3640.2, 3641.2, 3638.9, 3640.6],
    // Final forming candle (ignored by non-repaint scanner)
    [3640.6, 3641.5, 3639.8, 3640.9],
  ];
  return rows.map(([open, high, low, close], i) => ({
    time: baseTime + i * 300,
    open,
    high,
    low,
    close,
    volume: 100 + i * 5,
  }));
}

test('pip conversion matches XAUUSD (0.10) and WTI (0.01)', () => {
  assert.equal(priceDiffToPips('XAUUSD', 5.0), 50);
  assert.equal(priceDiffToPips('WTI', 0.45), 45);
});

test('non-repaint scanner detects valid Bullish FTR (DBR) and ignores forming candle', () => {
  const candles = makeBullishFtrCandles();
  const setupA = detectFreshFtrSetup('XAUUSD', 'M5', candles, '2026-12-24T10:00:00Z');
  assert.ok(setupA, 'Expected a detected FTR setup');
  assert.equal(setupA.direction, 'BUY');
  assert.equal(setupA.pattern, 'DBR');
  assert.equal(setupA.locked, true);
  assert.equal(setupA.nonRepaint, true);
  assert.ok(setupA.takeProfit > setupA.entryPrice);
  assert.ok(setupA.stopLoss < setupA.zoneLow);

  // Mutating ONLY the last forming candle must not change the detected setup
  const mutated = [...candles];
  mutated[mutated.length - 1] = {
    ...mutated[mutated.length - 1],
    high: 3655.0,
    low: 3620.0,
    close: 3650.0,
  };
  const setupB = detectFreshFtrSetup('XAUUSD', 'M5', mutated, '2026-12-24T10:00:00Z');
  assert.deepEqual(setupB, setupA);
});

test('locked setup stays frozen until FTB then closes cleanly on TP or SL', () => {
  const locked: FtrSetup = {
    id: 'LOCK-1',
    pair: 'XAUUSD',
    timeframe: 'M5',
    riskTier: 'high',
    riskLabel: 'High Risk (M5)',
    direction: 'BUY',
    pattern: 'DBR',
    status: 'WAITING_FTB',
    locked: true,
    nonRepaint: true,
    snrLevel: 3630.0,
    breakoutTime: 1000,
    baseStartTime: 1300,
    baseEndTime: 1600,
    zoneHigh: 3633.0,
    zoneLow: 3631.0,
    entryPrice: 3632.0,
    stopLoss: 3629.5,
    takeProfit: 3638.0,
    riskPips: 25,
    rewardPips: 60,
    riskReward: 2.4,
    zoneFresh: true,
    createdAt: '2026-12-24T10:00:00Z',
    notes: 'Test lock',
    sopChecklist: {
      snrIdentified: true,
      breakoutConfirmed: true,
      baseMarkedFresh: true,
      ftbTriggered: false,
      riskDefined: true,
    },
  };

  // Price above zone: remains locked WAITING_FTB
  const step1 = advanceLockedSetup(locked, 3635.5, '2026-12-24T10:01:00Z');
  assert.equal(step1.changed, false);
  assert.equal(step1.nextSetup?.status, 'WAITING_FTB');
  assert.equal(step1.closedRecord, null);

  // Price dips into FTR zone -> FTB triggers ACTIVE
  const step2 = advanceLockedSetup(step1.nextSetup, 3632.1, '2026-12-24T10:02:00Z');
  assert.equal(step2.changed, true);
  assert.equal(step2.nextSetup?.status, 'ACTIVE');
  assert.equal(step2.nextSetup?.zoneFresh, false);
  assert.equal(step2.nextSetup?.sopChecklist.ftbTriggered, true);
  assert.equal(calculateFloatingPips(step2.nextSetup, 3634.0), 20);

  // Price hits TP -> unlocks setup and emits WIN record
  const step3 = advanceLockedSetup(step2.nextSetup, 3638.2, '2026-12-24T10:15:00Z');
  assert.equal(step3.nextSetup, null);
  assert.equal(step3.closedRecord?.outcome, 'WIN');
  assert.equal(step3.closedRecord?.pips, 60);

  // Also test SL path
  const stepSl = advanceLockedSetup(step2.nextSetup, 3629.4, '2026-12-24T10:15:00Z');
  assert.equal(stepSl.nextSetup, null);
  assert.equal(stepSl.closedRecord?.outcome, 'LOSS');
  assert.equal(stepSl.closedRecord?.pips, -25);
});

test('history caps display to 5 setups and computes daily/monthly winrate and pips win accurately', () => {
  const now = new Date('2026-12-24T15:00:00Z');
  const seed = createSeedState(now);
  assert.equal(getLatestFiveHistory(seed.history).length, 5);

  const stats = calculateWinrateStats(seed.history, now, 'ALL');
  // Seed has 3 trades today (2 WIN, 1 LOSS -> 66.7%) and 5 this month (4 WIN, 1 LOSS -> 80.0%)
  assert.equal(stats.dailyTotal, 3);
  assert.equal(stats.dailyWins, 2);
  assert.equal(stats.dailyWinrate, 66.7);
  assert.equal(stats.monthlyTotal, 5);
  assert.equal(stats.monthlyWins, 4);
  assert.equal(stats.monthlyWinrate, 80.0);
  assert.equal(stats.totalPipsWin, 230.0);
  assert.equal(stats.totalNetPips, 206.0);

  // Append a 6th closed setup -> displayed history remains strictly 5 newest
  const updatedHistory = appendClosedHistory(seed.history, {
    id: 'NEW-TRADE-6',
    pair: 'XAUUSD',
    timeframe: 'M5',
    direction: 'BUY',
    pattern: 'DBR',
    entryPrice: 3632,
    stopLoss: 3629.5,
    takeProfit: 3638,
    closePrice: 3638,
    outcome: 'WIN',
    pips: 60,
    riskReward: 2.4,
    openedAt: now.toISOString(),
    closedAt: now.toISOString(),
  });
  assert.equal(updatedHistory.length, 6);
  const top5 = getLatestFiveHistory(updatedHistory);
  assert.equal(top5.length, 5);
  assert.equal(top5[0].id, 'NEW-TRADE-6');
});

test('risk calculator computes exact lot size and potential profit', () => {
  const calc = calculatePositionSize({ accountBalance: 2000, riskPercent: 2 }, 20, 50);
  assert.equal(calc.riskAmount, 40);
  assert.equal(calc.lotSize, 0.2);
  assert.equal(calc.potentialProfit, 100);
  assert.equal(calc.riskReward, 2.5);
});

test('M5 setups are High Risk and M15 setups are Low Risk with distinct setup IDs', () => {
  assert.equal(getRiskTierForTimeframe('M5'), 'high');
  assert.equal(getRiskLabelForTimeframe('M5'), 'High Risk (M5)');
  assert.equal(getRiskTierForTimeframe('M15'), 'low');
  assert.equal(getRiskLabelForTimeframe('M15'), 'Low Risk (M15)');

  const candles = makeBullishFtrCandles();
  const m5Setup = detectFreshFtrSetup('XAUUSD', 'M5', candles, '2026-12-25T08:00:00Z');
  const m15Setup = detectFreshFtrSetup('XAUUSD', 'M15', candles, '2026-12-25T08:00:00Z');

  assert.ok(m5Setup && m15Setup);
  assert.equal(m5Setup.riskTier, 'high');
  assert.equal(m5Setup.riskLabel, 'High Risk (M5)');
  assert.equal(m15Setup.riskTier, 'low');
  assert.equal(m15Setup.riskLabel, 'Low Risk (M15)');
  assert.notEqual(m5Setup.id, m15Setup.id);
});

function makeFlatCandles(): Candle[] {
  const baseTime = 1798100000;
  return Array.from({ length: 40 }, (_, i) => ({
    time: baseTime + i * 300,
    open: 3620,
    high: 3620.3,
    low: 3619.8,
    close: 3620.1,
    volume: 10,
  }));
}

test('returns null when no structural FTR exists (no fabricated fallback)', () => {
  assert.equal(detectFreshFtrSetup('XAUUSD', 'M5', makeFlatCandles(), '2026-12-25T08:00:00Z'), null);
  // Too few candles also returns null cleanly
  assert.equal(detectFreshFtrSetup('WTI', 'M15', makeFlatCandles().slice(0, 10)), null);
});

test('used setup IDs / zones and already-breached setups are skipped', () => {
  const candles = makeBullishFtrCandles();
  const setup = detectFreshFtrSetup('XAUUSD', 'M5', candles, '2026-12-25T08:00:00Z');
  assert.ok(setup);

  // Same ID already used -> not locked again
  assert.equal(
    detectFreshFtrSetup('XAUUSD', 'M5', candles, '2026-12-25T08:00:00Z', 0, { usedSetupIds: [setup.id] }),
    null,
  );
  // Same zone already used -> not locked again
  assert.equal(
    detectFreshFtrSetup('XAUUSD', 'M5', candles, '2026-12-25T08:00:00Z', 0, {
      usedZoneKeys: [makeSetupZoneKey(setup)],
    }),
    null,
  );
  // Live price already beyond SL -> rejected
  assert.equal(
    detectFreshFtrSetup('XAUUSD', 'M5', candles, '2026-12-25T08:00:00Z', 0, { livePrice: setup.stopLoss - 0.5 }),
    null,
  );
  // Live price already beyond TP -> rejected
  assert.equal(
    detectFreshFtrSetup('XAUUSD', 'M5', candles, '2026-12-25T08:00:00Z', 0, { livePrice: setup.takeProfit + 0.5 }),
    null,
  );
  // Live price above the zone, waiting for FTB -> still lockable
  const waiting = detectFreshFtrSetup('XAUUSD', 'M5', candles, '2026-12-25T08:00:00Z', 0, {
    livePrice: setup.zoneHigh + 0.5,
  });
  assert.equal(waiting?.id, setup.id);
});

test('forming-candle watermark does not block closed structural breakouts', () => {
  const candles = makeBullishFtrCandles();
  const setup = detectFreshFtrSetup('XAUUSD', 'M5', candles, '2026-12-25T08:00:00Z');
  assert.ok(setup);
  const formingTime = candles[candles.length - 1].time;
  const withFormingWatermark = detectFreshFtrSetup('XAUUSD', 'M5', candles, '2026-12-25T08:00:00Z', formingTime);
  assert.equal(withFormingWatermark?.id, setup.id);
  // A genuine watermark after the breakout still filters older breakouts
  const afterBreakout = detectFreshFtrSetup('XAUUSD', 'M5', candles, '2026-12-25T08:00:00Z', setup.breakoutTime);
  assert.notEqual(afterBreakout?.id, setup.id);
});

import {
  BE_TRIGGER_PIPS,
  computeH1Direction,
  getClosedH1Candles,
  isSetupAlignedWithH1,
  getEffectiveStopLoss,
} from './ftrEngine';
import fs from 'node:fs';

function makeActiveSetup(pair: 'XAUUSD' | 'WTI', direction: 'BUY' | 'SELL'): FtrSetup {
  const entry = pair === 'XAUUSD' ? 3632.0 : 81.2;
  const risk = pair === 'XAUUSD' ? 2.5 : 0.25;
  const reward = pair === 'XAUUSD' ? 10.0 : 1.0;
  const sign = direction === 'BUY' ? 1 : -1;
  return {
    id: `BE-${pair}-${direction}`,
    pair,
    timeframe: 'M15',
    riskTier: 'low',
    riskLabel: 'Low Risk (M15)',
    direction,
    pattern: direction === 'BUY' ? 'DBR' : 'RBD',
    status: 'ACTIVE',
    locked: true,
    nonRepaint: true,
    snrLevel: entry,
    breakoutTime: 1000,
    baseStartTime: 1300,
    baseEndTime: 1600,
    zoneHigh: entry + (pair === 'XAUUSD' ? 1 : 0.1),
    zoneLow: entry - (pair === 'XAUUSD' ? 1 : 0.1),
    entryPrice: entry,
    stopLoss: entry - sign * risk,
    takeProfit: entry + sign * reward,
    riskPips: 25,
    rewardPips: 100,
    riskReward: 4,
    zoneFresh: false,
    createdAt: '2026-12-24T10:00:00Z',
    enteredAt: '2026-12-24T10:05:00Z',
    notes: 'BE test',
    sopChecklist: {
      snrIdentified: true,
      breakoutConfirmed: true,
      baseMarkedFresh: true,
      ftbTriggered: true,
      riskDefined: true,
    },
  };
}

test('BE arms at +50 pips (XAUUSD +5.00, WTI +0.50) and closes as BE (0 pips) on pullback to entry', () => {
  assert.equal(BE_TRIGGER_PIPS, 50);

  for (const pair of ['XAUUSD', 'WTI'] as const) {
    const beDist = pair === 'XAUUSD' ? 5.0 : 0.5;
    for (const direction of ['BUY', 'SELL'] as const) {
      const sign = direction === 'BUY' ? 1 : -1;
      const setup = makeActiveSetup(pair, direction);
      const entry = setup.entryPrice;

      // +49 pips: not yet armed, original SL still active
      const before = advanceLockedSetup(setup, entry + sign * beDist * 0.98, '2026-12-24T10:10:00Z');
      assert.equal(before.changed, false);
      assert.equal(before.nextSetup?.beArmed ?? false, false);

      // +50 pips: BE armed, effective SL moves to entry
      const armed = advanceLockedSetup(setup, entry + sign * beDist, '2026-12-24T10:11:00Z');
      assert.equal(armed.changed, true);
      assert.equal(armed.beJustArmed, true);
      assert.equal(armed.nextSetup?.beArmed, true);
      assert.equal(armed.nextSetup?.beArmedAt, Date.parse('2026-12-24T10:11:00Z'));
      assert.equal(armed.nextSetup?.stopLoss, setup.stopLoss); // original SL kept for display
      assert.equal(getEffectiveStopLoss(armed.nextSetup!), entry);
      assert.equal(armed.closedRecord, null);

      // Pullback toward entry but not touching it: stays open
      const pull = advanceLockedSetup(armed.nextSetup, entry + sign * beDist * 0.2, '2026-12-24T10:20:00Z');
      assert.equal(pull.closedRecord, null);
      assert.equal(pull.nextSetup?.beArmed, true);
      assert.equal(pull.beJustArmed ?? false, false);

      // Back to entry: closes BE at 0 pips
      const be = advanceLockedSetup(pull.nextSetup, entry, '2026-12-24T10:30:00Z');
      assert.equal(be.nextSetup, null);
      assert.equal(be.closedRecord?.outcome, 'BE');
      assert.equal(be.closedRecord?.pips, 0);
      assert.equal(be.closedRecord?.closePrice, entry);

      // Gap through entry after BE armed is still BE, not a full SL loss
      const gap = advanceLockedSetup(armed.nextSetup, setup.stopLoss - sign * 1, '2026-12-24T10:31:00Z');
      assert.equal(gap.closedRecord?.outcome, 'BE');
      assert.equal(gap.closedRecord?.pips, 0);

      // TP after BE armed is still a WIN
      const win = advanceLockedSetup(armed.nextSetup, setup.takeProfit + sign * 0.01, '2026-12-24T10:40:00Z');
      assert.equal(win.closedRecord?.outcome, 'WIN');
      assert.equal(win.closedRecord?.pips, 100);

      // Without BE armed, hitting original SL is still LOSS
      const loss = advanceLockedSetup(setup, setup.stopLoss, '2026-12-24T10:41:00Z');
      assert.equal(loss.closedRecord?.outcome, 'LOSS');
    }
  }
});

test('BE is not armed while setup is still waiting for FTB', () => {
  const setup = { ...makeActiveSetup('XAUUSD', 'BUY'), status: 'WAITING_FTB' as const };
  // Price far above the zone (never returned) and beyond +50 pips from entry: stays waiting, no BE
  const res = advanceLockedSetup(setup, setup.entryPrice + 6, '2026-12-24T10:10:00Z');
  assert.equal(res.nextSetup?.status, 'WAITING_FTB');
  assert.equal(res.nextSetup?.beArmed ?? false, false);
});

test('winrate counts BE separately and excludes it from WIN / (WIN + LOSS)', () => {
  const now = new Date('2026-12-24T15:00:00Z');
  const seed = createSeedState(now);
  const withBe = appendClosedHistory(seed.history, {
    id: 'BE-REC',
    pair: 'XAUUSD',
    timeframe: 'M15',
    direction: 'BUY',
    pattern: 'DBR',
    entryPrice: 3632,
    stopLoss: 3629.5,
    takeProfit: 3642,
    closePrice: 3632,
    outcome: 'BE',
    pips: 0,
    riskReward: 4,
    openedAt: now.toISOString(),
    closedAt: now.toISOString(),
  });
  const stats = calculateWinrateStats(withBe, now, 'ALL');
  assert.equal(stats.dailyWins, 2);
  assert.equal(stats.dailyLosses, 1);
  assert.equal(stats.dailyBreakevens, 1);
  assert.equal(stats.dailyTotal, 3);
  assert.equal(stats.dailyWinrate, 66.7);
  assert.equal(stats.monthlyBreakevens, 1);
  assert.equal(stats.monthlyWinrate, 80.0);
});

test('H1 direction filter blocks counter-H1 FTR setups and allows aligned setups', () => {
  assert.equal(isSetupAlignedWithH1('BUY', 'BUY'), true);
  assert.equal(isSetupAlignedWithH1('SELL', 'SELL'), true);
  assert.equal(isSetupAlignedWithH1('BUY', 'SELL'), false);
  assert.equal(isSetupAlignedWithH1('SELL', 'BUY'), false);
  assert.equal(isSetupAlignedWithH1('BUY', null), false);
  assert.equal(isSetupAlignedWithH1('SELL', null), false);
});

test('H1 close-line direction matches verified backtest reference and ignores the forming H1 bar', () => {
  const fixture = JSON.parse(
    fs.readFileSync(new URL('./fixtures/h1-direction-reference.json', import.meta.url), 'utf8'),
  ) as {
    cases: Array<{
      pair: 'XAUUSD' | 'WTI';
      candles: Candle[];
      expected: Array<[number, 'BUY' | 'SELL' | null]>;
    }>;
  };
  let compared = 0;
  for (const c of fixture.cases) {
    for (const [k, expected] of c.expected) {
      // Evaluate during the hour AFTER bar k closed, while bar k+1 is still forming.
      const nowSec = c.candles[k].time + 3600 + 600;
      const input = c.candles.slice(Math.max(0, k - 420), k + 2);
      const closed = getClosedH1Candles(input, nowSec);
      assert.ok(closed.every((bar) => bar.time + 3600 <= nowSec));
      assert.equal(closed[closed.length - 1].time, c.candles[k].time);
      assert.equal(computeH1Direction(input, c.pair, nowSec), expected, `${c.pair} k=${k}`);
      compared++;
    }
  }
  assert.ok(compared > 50, `expected reference comparisons, got ${compared}`);
});

test('H1 direction is null when there are not enough closed H1 bars', () => {
  const candles: Candle[] = Array.from({ length: 5 }, (_, i) => ({
    time: 1798100000 + i * 3600,
    open: 3600 + i,
    high: 3601 + i,
    low: 3599 + i,
    close: 3600.5 + i,
  }));
  assert.equal(computeH1Direction(candles, 'XAUUSD', 1798100000 + 10 * 3600), null);
});
