import React from 'react';
import { Lock } from 'lucide-react';
import {
  calculateFloatingPips,
  calculatePositionSize,
  formatPips,
  formatPrice,
  getRiskLabelForTimeframe,
  getRiskTierForTimeframe,
  priceDiffToPips,
} from '../lib/ftrEngine';
import type { FtrSetup, PairKey, RiskConfig, SetupDirection } from '../lib/types';

interface SignalPanelProps {
  pair: PairKey;
  livePrice: number;
  setup: FtrSetup | null;
  riskConfig: RiskConfig;
  onChangeRisk: (next: RiskConfig) => void;
  h1Direction?: SetupDirection | null;
}

export function SignalPanel({
  pair,
  livePrice,
  setup,
  riskConfig,
  onChangeRisk,
  h1Direction = null,
}: SignalPanelProps) {
  const floatingPips = calculateFloatingPips(setup, livePrice);
  const calc = setup
    ? calculatePositionSize(riskConfig, setup.riskPips, setup.rewardPips)
    : calculatePositionSize(riskConfig, 20, 50);

  const isBuy = setup?.direction === 'BUY';
  const distToZone = setup
    ? setup.direction === 'BUY'
      ? priceDiffToPips(pair, livePrice - setup.zoneHigh)
      : priceDiffToPips(pair, setup.zoneLow - livePrice)
    : 0;

  // Progress ratio between SL (0%) and TP (100%)
  let progressPct = 50;
  if (setup) {
    const totalRange = Math.abs(setup.takeProfit - setup.stopLoss);
    if (totalRange > 0) {
      const raw =
        setup.direction === 'BUY'
          ? (livePrice - setup.stopLoss) / totalRange
          : (setup.stopLoss - livePrice) / totalRange;
      progressPct = Math.max(0, Math.min(100, raw * 100));
    }
  }

  return (
    <aside
      aria-label="Panel Setup FTR Dikunci dan Kawalan Modal"
      className="flex flex-col bg-white border border-[#E4E7EC] rounded-lg overflow-hidden h-full"
    >
      {/* Top Signal Header */}
      <div className="px-4 py-3 border-b border-[#ECEEF2]">
        <div className="flex items-center justify-between gap-2 text-[11.5px] text-[#64748B]">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <Lock className="w-3.5 h-3.5 text-[#0F172A]" aria-hidden="true" />
            1 Setup Dikunci · Non-Repaint
          </span>
          {setup && (() => {
            const tier = setup.riskTier ?? getRiskTierForTimeframe(setup.timeframe);
            const label = setup.riskLabel ?? getRiskLabelForTimeframe(setup.timeframe);
            return (
              <span
                className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold whitespace-nowrap ${
                  tier === 'high'
                    ? 'bg-[#FEF3C7] text-[#B45309] border border-[#FDE68A]'
                    : 'bg-[#ECFDF5] text-[#047857] border border-[#A7F3D0]'
                }`}
              >
                {label}
              </span>
            );
          })()}
        </div>


        <div className="mt-2 flex flex-wrap items-center gap-1.5" data-testid="h1-direction-badge">
          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
              h1Direction === 'BUY'
                ? 'bg-[#0A0A0A] text-white border-[#0A0A0A]'
                : h1Direction === 'SELL'
                  ? 'bg-[#FDF2F8] text-[#BE185D] border-[#FBCFE8]'
                  : 'bg-[#F1F5F9] text-[#64748B] border-[#E2E8F0]'
            }`}
          >
            Arah H1: {h1Direction ?? 'Menunggu'}
          </span>
          <span className="text-[11px] text-[#64748B]">
            {h1Direction
              ? `Setup ${h1Direction} sahaja · 24 jam`
              : 'Tiada BO H1 jelas · tunggu'}
          </span>
        </div>

        {setup ? (
          <div className="mt-1.5 flex items-baseline justify-between gap-3">
            <div className="flex items-baseline gap-2">
              <h2
                className={`text-[21px] font-display font-bold tracking-tight ${
                  isBuy ? 'text-[#0A0A0A]' : 'text-[#DB2777]'
                }`}
              >
                {setup.direction} {setup.pair}
              </h2>
              <span className="text-[12.5px] font-medium text-[#475569]">
                {setup.pattern}
              </span>
            </div>
            <span className="font-mono tabular-nums text-[12px] font-semibold text-[#0F172A]">
              R:R 1:{setup.riskReward.toFixed(2)}
            </span>
          </div>
        ) : (
          <div className="mt-1.5">
            <h2 className="text-base font-display font-semibold text-[#0F172A]">
              Mengimbas Setup FTR Baharu...
            </h2>
            <p className="mt-0.5 text-[12px] text-[#64748B]">
              Menunggu setup FTR baru...
            </p>
          </div>
        )}

        {setup && (
          <div className="mt-1 flex items-center justify-between text-[11.5px]">
            <span className="text-[#475569] inline-flex items-center gap-1.5 flex-wrap">
              <span>
                Status:{' '}
                <strong className="font-semibold text-[#0F172A]">
                  {setup.status === 'ACTIVE' ? 'FTB Aktif (Dalam Posisi)' : 'Menunggu FTB Pertama'}
                </strong>
              </span>
              {setup.status === 'ACTIVE' && setup.beArmed && (
                <span
                  className="px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE]"
                  data-testid="be-active-badge"
                >
                  BE +50p Aktif
                </span>
              )}
            </span>
            <span
              className={`font-mono tabular-nums font-medium ${
                setup.status === 'ACTIVE'
                  ? floatingPips >= 0
                    ? 'text-[#059669]'
                    : 'text-[#DC2626]'
                  : 'text-[#64748B]'
              }`}
            >
              {setup.status === 'ACTIVE'
                ? formatPips(floatingPips)
                : distToZone > 0
                  ? `${distToZone.toFixed(1)}p lagi`
                  : 'Dalam zon'}
            </span>
          </div>
        )}
      </div>

      {/* Key FTR Levels */}
      {setup && (
        <div className="px-4 py-3 border-b border-[#ECEEF2] space-y-2.5">
          <div className="space-y-1.5 text-[12.5px]">
            <div className="flex items-center justify-between">
              <span className="text-[#64748B]">Zon FTR ({setup.zoneFresh ? 'Fresh' : 'Diuji FTB'})</span>
              <span className="font-mono tabular-nums font-medium text-[#0F172A]">
                {formatPrice(pair, setup.zoneLow)} – {formatPrice(pair, setup.zoneHigh)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#64748B]">Paras SNR Breakout</span>
              <span className="font-mono tabular-nums font-medium text-[#2563EB]">
                {formatPrice(pair, setup.snrLevel)}
              </span>
            </div>
            <div className="flex items-center justify-between pt-1.5 border-t border-[#F1F5F9]">
              <span className="text-[#0F172A] font-medium">Entry (FTB)</span>
              <span className="font-mono tabular-nums font-semibold text-[#0F172A]">
                {formatPrice(pair, setup.entryPrice)}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className={`font-medium ${setup.beArmed ? 'text-[#1D4ED8]' : 'text-[#DC2626]'}`}>
                {setup.beArmed ? 'SL (BE)' : 'Stop Loss (SL)'}
              </span>
              <span
                className={`font-mono tabular-nums font-semibold ${setup.beArmed ? 'text-[#1D4ED8]' : 'text-[#DC2626]'}`}
              >
                {setup.beArmed
                  ? `${formatPrice(pair, setup.entryPrice)} · BE 0.0p (SL asal ${formatPrice(pair, setup.stopLoss)})`
                  : `${formatPrice(pair, setup.stopLoss)} · -${setup.riskPips.toFixed(1)}p`}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#059669] font-medium">Take Profit (TP)</span>
              <span className="font-mono tabular-nums font-semibold text-[#059669]">
                {formatPrice(pair, setup.takeProfit)} · +{setup.rewardPips.toFixed(1)}p
              </span>
            </div>
          </div>

          {/* Live SL <-> TP price tracker bar */}
          <div>
            <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#64748B] mb-1">
              <span>SL</span>
              <span>Harga: {formatPrice(pair, livePrice)}</span>
              <span>TP</span>
            </div>
            <div className="relative h-1.5 w-full bg-[#F1F5F9] rounded-full overflow-hidden">
              <div
                className={`absolute inset-y-0 left-0 rounded-full transition-all duration-200 ${
                  isBuy ? 'bg-[#0A0A0A]' : 'bg-[#EC4899]'
                }`}
                style={{ width: `${progressPct}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Kawalan Modal (Risk Management Calculator) */}
      <div className="px-4 py-3 border-b border-[#ECEEF2]">
        <h3 className="text-[12.5px] font-display font-semibold text-[#0F172A] mb-2">
          Kawalan Modal
        </h3>
        <div className="grid grid-cols-2 gap-2.5">
          <label className="flex flex-col gap-1 text-[11.5px] text-[#64748B]">
            <span>Modal Akaun ($)</span>
            <input
              type="number"
              min={50}
              step={100}
              value={riskConfig.accountBalance}
              onChange={(e) =>
                onChangeRisk({
                  ...riskConfig,
                  accountBalance: Math.max(0, Number(e.target.value) || 0),
                })
              }
              className="w-full px-2.5 py-1 text-[12.5px] font-mono tabular-nums text-[#0F172A] bg-[#F8FAFC] border border-[#CBD5E1] rounded-md focus:outline-none focus:border-[#0F172A] transition-colors"
            />
          </label>
          <label className="flex flex-col gap-1 text-[11.5px] text-[#64748B]">
            <span>Risiko (%)</span>
            <input
              type="number"
              min={0.1}
              max={10}
              step={0.1}
              value={riskConfig.riskPercent}
              onChange={(e) =>
                onChangeRisk({
                  ...riskConfig,
                  riskPercent: Math.max(0.1, Math.min(10, Number(e.target.value) || 0.1)),
                })
              }
              className="w-full px-2.5 py-1 text-[12.5px] font-mono tabular-nums text-[#0F172A] bg-[#F8FAFC] border border-[#CBD5E1] rounded-md focus:outline-none focus:border-[#0F172A] transition-colors"
            />
          </label>
        </div>

        <div className="mt-2.5 pt-2 border-t border-[#F1F5F9] grid grid-cols-3 gap-2 text-center">
          <div>
            <div className="text-[11px] text-[#64748B]">Saiz Lot</div>
            <div
              className="mt-0.5 text-[13.5px] font-mono tabular-nums font-semibold text-[#0F172A]"
              data-testid="risk-lot-size"
            >
              {calc.lotSize.toFixed(2)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748B]">Risiko ($)</div>
            <div
              className="mt-0.5 text-[13.5px] font-mono tabular-nums font-semibold text-[#DC2626]"
              data-testid="risk-amount"
            >
              -${calc.riskAmount.toFixed(2)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-[#64748B]">Potensi TP</div>
            <div
              className="mt-0.5 text-[13.5px] font-mono tabular-nums font-semibold text-[#059669]"
              data-testid="risk-reward-amount"
            >
              +${calc.potentialProfit.toFixed(2)}
            </div>
          </div>
        </div>
      </div>

      {/* Compact Live SOP Checklist Summary */}
      {setup && (
        <div className="px-4 py-2.5 mt-auto bg-[#FAFAFB]">
          <div className="text-[11.5px] font-medium text-[#0F172A] mb-1.5">
            Semakan SOP FTR
          </div>
          <ul className="space-y-1 text-[11.5px] text-[#475569]">
            <li className="flex items-center justify-between">
              <span>1. Major SNR &amp; Breakout</span>
              <span className="font-mono text-[11px] text-[#059669]">Sah</span>
            </li>
            <li className="flex items-center justify-between">
              <span>2. Struktur {setup.pattern} &amp; Base Fresh</span>
              <span className="font-mono text-[11px] text-[#059669]">Sah</span>
            </li>
            <li className="flex items-center justify-between">
              <span>3. Entry FTB (First Time Back)</span>
              <span
                className={`font-mono text-[11px] ${
                  setup.sopChecklist.ftbTriggered ? 'text-[#059669]' : 'text-[#64748B]'
                }`}
              >
                {setup.sopChecklist.ftbTriggered ? 'Aktif' : 'Menunggu'}
              </span>
            </li>
            <li className="flex items-center justify-between">
              <span>4. SL/TP Terkunci</span>
              <span className="font-mono text-[11px] text-[#059669]">Sah</span>
            </li>
            <li className="flex items-center justify-between">
              <span>5. Arah H1 searah setup</span>
              <span className="font-mono text-[11px] text-[#059669]">
                {setup.h1Direction ?? setup.direction}
              </span>
            </li>
            <li className="flex items-center justify-between">
              <span>6. BE selepas +50 pip</span>
              <span
                className={`font-mono text-[11px] ${
                  setup.beArmed ? 'text-[#1D4ED8]' : 'text-[#64748B]'
                }`}
              >
                {setup.beArmed ? 'BE Aktif' : 'Belum'}
              </span>
            </li>
          </ul>
        </div>
      )}
    </aside>
  );
}
