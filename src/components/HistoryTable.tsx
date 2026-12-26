import React from 'react';
import { formatPips, formatPrice, getRiskLabelForTimeframe, getRiskTierForTimeframe } from '../lib/ftrEngine';
import type { ClosedSetupRecord, PairKey, RiskTier, WinrateStats } from '../lib/types';

interface HistoryTableProps {
  items: ClosedSetupRecord[];
  pairFilter: 'ALL' | PairKey;
  onChangeFilter: (next: 'ALL' | PairKey) => void;
  tierFilter: 'ALL' | RiskTier;
  onChangeTierFilter: (next: 'ALL' | RiskTier) => void;
  stats: WinrateStats;
  expanded?: boolean;
  exportHref?: string;
}

function formatShortDate(iso: string): string {
  const d = new Date(iso);
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm} ${hh}:${min}`;
}

export function HistoryTable({
  items,
  pairFilter,
  onChangeFilter,
  tierFilter,
  onChangeTierFilter,
  stats,
  expanded = false,
  exportHref,
}: HistoryTableProps) {
  return (
    <section
      aria-label="Sejarah 5 Setup Terkini"
      className="bg-white border border-[#E4E7EC] rounded-lg overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 border-b border-[#ECEEF2]">
        <div>
          <h2 className="text-[15px] font-display font-semibold text-[#0F172A]">
            Sejarah 5 Setup Terkini
          </h2>
          <p className="text-[12px] text-[#64748B]">
            Setup dikunci direkod secara automatik selepas TP, SL atau tutup BE (SL di entry selepas +50 pip).
          </p>
        </div>

        {exportHref && (
          <a
            href={exportHref}
            download
            data-testid="export-csv"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium text-white bg-[#0A0A0A] hover:bg-[#1E293B] rounded-md transition-colors"
          >
            Eksport CSV
          </a>
        )}

        {/* Interactive segmented filter */}
        <div
          className="inline-flex items-center gap-0.5 p-0.5 bg-[#F1F5F9] rounded-md"
          role="group"
          aria-label="Tapis sejarah mengikut pasangan"
        >
          {(['ALL', 'XAUUSD', 'WTI'] as const).map((key) => {
            const label = key === 'ALL' ? 'Semua' : key;
            const active = pairFilter === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => onChangeFilter(key)}
                className={`px-3 py-1 text-[12px] font-medium rounded transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-white text-[#0F172A] shadow-xs'
                    : 'text-[#64748B] hover:text-[#0F172A]'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>
      </div>

      {expanded && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 px-4 py-4 border-b border-[#ECEEF2] bg-[#FAFAFB]">
          <div>
            <div className="flex items-baseline justify-between text-[13px] mb-1.5">
              <span className="font-medium text-[#0F172A]">Prestasi Harian</span>
              <span className="font-mono tabular-nums text-[#0F172A] font-semibold">
                {stats.dailyWinrate.toFixed(1)}% · {stats.dailyWins}W / {stats.dailyLosses}L
                {(stats.dailyBreakevens ?? 0) > 0 ? ` / ${stats.dailyBreakevens}BE` : ''}
              </span>
            </div>
            <div className="h-2.5 w-full bg-[#E2E8F0] rounded-full overflow-hidden">
              <div
                className="h-full bg-[#0A0A0A] rounded-full transition-all duration-300"
                style={{ width: `${Math.min(100, Math.max(0, stats.dailyWinrate))}%` }}
              />
            </div>
            <div className="mt-1.5 text-[12px] font-mono tabular-nums text-[#64748B]">
              Pips Bersih Harian: {formatPips(stats.dailyPips)}
            </div>
          </div>

          <div>
            <div className="flex items-baseline justify-between text-[13px] mb-1.5">
              <span className="font-medium text-[#0F172A]">Prestasi Bulanan</span>
              <span className="font-mono tabular-nums text-[#0F172A] font-semibold">
                {stats.monthlyWinrate.toFixed(1)}% · {stats.monthlyWins}W / {stats.monthlyLosses}L
                {(stats.monthlyBreakevens ?? 0) > 0 ? ` / ${stats.monthlyBreakevens}BE` : ''}
              </span>
            </div>
            <div className="h-2.5 w-full bg-[#E2E8F0] rounded-full overflow-hidden">
              <div
                className="h-full bg-[#EC4899] rounded-full transition-all duration-300"
                style={{ width: `${Math.min(100, Math.max(0, stats.monthlyWinrate))}%` }}
              />
            </div>
            <div className="mt-1.5 text-[12px] font-mono tabular-nums text-[#64748B]">
              Jumlah Pips Win: +{stats.totalPipsWin.toFixed(1)} pips · Bersih: {formatPips(stats.totalNetPips)}
            </div>
          </div>
        </div>
      )}

      {items.length === 0 ? (
        <div className="px-4 py-10 text-center text-[13px] text-[#64748B]">
          Belum ada sejarah setup yang ditutup bagi tapisan ini.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse" data-testid="history-table">
            <thead>
              <tr className="border-b border-[#ECEEF2] text-[12px] font-medium text-[#64748B] bg-[#FAFAFB]">
                <th className="py-2.5 px-4 whitespace-nowrap">Pasangan</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Arah / Corak</th>
                <th className="py-2.5 px-3 whitespace-nowrap text-right">Entry</th>
                <th className="py-2.5 px-3 whitespace-nowrap text-right">SL</th>
                <th className="py-2.5 px-3 whitespace-nowrap text-right">TP</th>
                <th className="py-2.5 px-3 whitespace-nowrap text-right">Pips</th>
                <th className="py-2.5 px-3 whitespace-nowrap">Keputusan</th>
                <th className="py-2.5 px-4 whitespace-nowrap text-right">Masa Tutup</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1F5F9] text-[13px]">
              {items.map((row) => {
                const isBuy = row.direction === 'BUY';
                const isWin = row.outcome === 'WIN';
                const tier = row.riskTier ?? getRiskTierForTimeframe(row.timeframe);
                const riskLabel = row.riskLabel ?? getRiskLabelForTimeframe(row.timeframe);
                const isLoss = row.outcome === 'LOSS';
                const isBe = row.outcome === 'BE';
                return (
                  <tr
                    key={`${row.id}-${row.closedAt}`}
                    className="h-11 hover:bg-[#F8FAFC] transition-colors"
                  >
                    <td className="px-4 whitespace-nowrap font-semibold text-[#0F172A]">
                      {row.pair} <span className="font-normal text-[#64748B]">· {row.timeframe}</span>
                    </td>
                    <td className="px-3 whitespace-nowrap">
                      <span
                        className={`font-medium ${
                          isBuy ? 'text-[#0A0A0A]' : 'text-[#DB2777]'
                        }`}
                      >
                        {row.direction}
                      </span>
                      <span className="text-[#64748B]"> · {row.pattern}</span>
                    </td>
                    <td className="px-3 whitespace-nowrap text-right font-mono tabular-nums text-[#334155]">
                      {formatPrice(row.pair, row.entryPrice)}
                    </td>
                    <td
                      className={`px-3 whitespace-nowrap text-right font-mono tabular-nums ${
                        isBe ? 'text-[#1D4ED8]' : 'text-[#DC2626]'
                      }`}
                    >
                      {isBe ? `${formatPrice(row.pair, row.entryPrice)} (BE)` : formatPrice(row.pair, row.stopLoss)}
                    </td>
                    <td className="px-3 whitespace-nowrap text-right font-mono tabular-nums text-[#059669]">
                      {formatPrice(row.pair, row.takeProfit)}
                    </td>
                    <td
                      className={`px-3 whitespace-nowrap text-right font-mono tabular-nums font-semibold ${
                        isWin
                          ? 'text-[#059669]'
                          : isLoss
                            ? 'text-[#DC2626]'
                            : isBe
                              ? 'text-[#1D4ED8]'
                              : 'text-[#64748B]'
                      }`}
                    >
                      {row.outcome === 'MISSED_TP' || isBe ? '0.0 pips' : formatPips(row.pips)}
                    </td>
                    <td
                      className="px-3 whitespace-nowrap font-medium"
                    >
                      <span
                        className={`inline-flex px-2 py-0.5 rounded-full text-[11.5px] font-semibold ${
                          isWin
                            ? 'bg-[#ECFDF5] text-[#047857]'
                            : isLoss
                              ? 'bg-[#FEF2F2] text-[#DC2626]'
                              : isBe
                                ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                                : 'bg-[#F1F5F9] text-[#64748B]'
                        }`}
                      >
                        {isWin ? 'TP (Win)' : isLoss ? 'SL (Loss)' : isBe ? 'BE (0p)' : 'Terlepas'}
                      </span>
                    </td>
                    <td className="px-4 whitespace-nowrap text-right font-mono tabular-nums text-[12px] text-[#64748B]">
                      {formatShortDate(row.closedAt)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
