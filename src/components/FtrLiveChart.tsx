import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Plus, RotateCcw } from 'lucide-react';
import { formatPrice, priceDiffToPips } from '../lib/ftrEngine';
import type { Candle, FtrSetup, PairKey, TimeframeKey } from '../lib/types';

interface FtrLiveChartProps {
  pair: PairKey;
  timeframe: TimeframeKey;
  candles: Candle[];
  livePrice: number;
  lastTickDir: 'up' | 'down' | 'flat';
  setup: FtrSetup | null;
  tickCount: number;
  lastUpdatedText: string;
}

const BULL_COLOR = '#0A0A0A';
const BEAR_COLOR = '#EC4899';
const TP_COLOR = '#059669';
const SL_COLOR = '#DC2626';
const SNR_COLOR = '#2563EB';
const GRID_COLOR = '#ECEEF2';
const TEXT_MUTED = '#64748B';
const TEXT_MAIN = '#0F172A';

function formatTimeLabel(unixSec: number, timeframe: TimeframeKey): string {
  const d = new Date(unixSec * 1000);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (timeframe === 'M15') {
    const dd = String(d.getDate()).padStart(2, '0');
    return `${dd} ${hh}:${mm}`;
  }
  return `${hh}:${mm}`;
}

export function FtrLiveChart({
  pair,
  timeframe,
  candles,
  livePrice,
  lastTickDir,
  setup,
  tickCount,
  lastUpdatedText,
}: FtrLiveChartProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState({ width: 820, height: 500 });
  const [visibleCount, setVisibleCount] = useState(() =>
    typeof window !== 'undefined' && window.innerWidth < 520 ? 30 : 54,
  );
  const [panOffset, setPanOffset] = useState(0);
  const [hoverIndex, setHoverIndex] = useState<number | null>(null);
  const [hoverY, setHoverY] = useState<number | null>(null);
  const dragRef = useRef<{ active: boolean; startX: number; startPan: number }>({
    active: false,
    startX: 0,
    startPan: 0,
  });

  useEffect(() => {
    setPanOffset(0);
    setHoverIndex(null);
  }, [pair, timeframe]);

  useEffect(() => {
    const el = wrapperRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(280, Math.floor(entry.contentRect.width));
        const h = Math.max(360, Math.floor(entry.contentRect.height));
        setSize({ width: w, height: h });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const visibleSlice = useMemo(() => {
    const total = candles.length;
    if (total === 0) return { start: 0, end: 0, bars: [] as Candle[] };
    const count = Math.min(Math.max(20, visibleCount), total);
    const maxPan = Math.max(0, total - count);
    const clampedPan = Math.min(Math.max(0, panOffset), maxPan);
    const end = total - clampedPan;
    const start = Math.max(0, end - count);
    return { start, end, bars: candles.slice(start, end) };
  }, [candles, visibleCount, panOffset]);

  const hoveredCandle =
    hoverIndex !== null && hoverIndex >= 0 && hoverIndex < visibleSlice.bars.length
      ? visibleSlice.bars[hoverIndex]
      : candles[candles.length - 1] ?? null;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { width, height } = size;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);

    const isCompact = width < 520;
    const padLeft = isCompact ? 8 : 14;
    const padRight = isCompact ? 80 : 96; // room for exact 3-decimal OANDA tags
    const padTop = 26;
    const padBottom = 30;
    const plotW = Math.max(120, width - padLeft - padRight);
    const plotH = Math.max(180, height - padTop - padBottom);

    const bars = visibleSlice.bars;
    if (bars.length === 0) {
      ctx.fillStyle = TEXT_MUTED;
      ctx.font = '500 13px "DM Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Menghubung suapan live OANDA...', width / 2, height / 2);
      return;
    }

    const futureSlots = panOffset === 0 ? 9 : 2;
    const totalSlots = bars.length + futureSlots;
    const stepX = plotW / totalSlots;

    // Standard TradingView candlestick geometry: identical odd-pixel body width centered strictly on 1px wick
    let bodyW = Math.floor(stepX * 0.66);
    if (bodyW % 2 === 0 && bodyW >= 4) bodyW -= 1; // odd width ensures exact dead-center 1px wick
    bodyW = Math.max(3, Math.min(13, bodyW));
    const halfBody = Math.floor(bodyW / 2);

    // Price scale fits visible candles + locked FTR setup levels cleanly
    let minP = Infinity;
    let maxP = -Infinity;
    for (const b of bars) {
      if (b.low < minP) minP = b.low;
      if (b.high > maxP) maxP = b.high;
    }
    if (livePrice > 0) {
      minP = Math.min(minP, livePrice);
      maxP = Math.max(maxP, livePrice);
    }
    if (setup && setup.pair === pair) {
      minP = Math.min(minP, setup.stopLoss, setup.zoneLow, setup.takeProfit, setup.snrLevel);
      maxP = Math.max(maxP, setup.stopLoss, setup.zoneHigh, setup.takeProfit, setup.snrLevel);
    }
    const rawSpan = Math.max(maxP - minP, pair === 'XAUUSD' ? 4 : 0.35);
    const padP = rawSpan * 0.09;
    const yMin = minP - padP;
    const yMax = maxP + padP;

    const priceToY = (p: number) => padTop + ((yMax - p) / (yMax - yMin)) * plotH;
    const yToPrice = (y: number) => yMax - ((y - padTop) / plotH) * (yMax - yMin);
    const idxToCenterX = (i: number) => Math.round(padLeft + (i + 0.5) * stepX);

    // 1. Hairline horizontal gridlines & price axis
    ctx.strokeStyle = GRID_COLOR;
    ctx.lineWidth = 1;
    ctx.font = '500 10.5px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    const gridRows = 6;
    for (let r = 0; r <= gridRows; r++) {
      const y = Math.round(padTop + (r / gridRows) * plotH) + 0.5;
      const val = yToPrice(y);
      ctx.beginPath();
      ctx.moveTo(padLeft, y);
      ctx.lineTo(padLeft + plotW, y);
      ctx.stroke();

      ctx.fillStyle = TEXT_MUTED;
      ctx.fillText(formatPrice(pair, val), padLeft + plotW + 8, y);
    }

    // 2. Vertical time gridlines
    const labelEvery = Math.max(5, Math.round(bars.length / (isCompact ? 4 : 7)));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i < bars.length; i += labelEvery) {
      const cx = idxToCenterX(i) + 0.5;
      ctx.strokeStyle = GRID_COLOR;
      ctx.beginPath();
      ctx.moveTo(cx, padTop);
      ctx.lineTo(cx, padTop + plotH);
      ctx.stroke();

      ctx.fillStyle = TEXT_MUTED;
      ctx.fillText(formatTimeLabel(bars[i].time, timeframe), cx, padTop + plotH + 9);
    }

    // 3. Draw Locked Non-Repainting FTR Setup Zones & Levels
    const axisTags: Array<{ y: number; label: string; bg: string; priority: number }> = [];

    if (setup && setup.pair === pair) {
      let zoneStartIdx = bars.findIndex((b) => b.time >= setup.baseStartTime);
      if (zoneStartIdx === -1) {
        zoneStartIdx = bars[0].time > setup.baseStartTime ? 0 : Math.max(0, bars.length - 10);
      }
      const zoneX = Math.round(padLeft + Math.max(0, zoneStartIdx - 0.35) * stepX);
      const zoneRightX = padLeft + plotW;
      const zoneW = Math.max(36, zoneRightX - zoneX);

      const yZoneTop = priceToY(setup.zoneHigh);
      const yZoneBottom = priceToY(setup.zoneLow);
      const yEntry = priceToY(setup.entryPrice);
      const ySl = priceToY(setup.beArmed ? setup.entryPrice : setup.stopLoss);
      const yTp = priceToY(setup.takeProfit);
      const ySnr = priceToY(setup.snrLevel);

      // Subtle Risk (SL) / Reward (TP) box in right projection area
      const projX = Math.round(padLeft + Math.max(zoneStartIdx, bars.length - 1) * stepX);
      const projW = Math.max(20, zoneRightX - projX);

      ctx.fillStyle = 'rgba(5, 150, 105, 0.08)';
      ctx.fillRect(projX, Math.min(yEntry, yTp), projW, Math.abs(yTp - yEntry));

      ctx.fillStyle = 'rgba(220, 38, 38, 0.08)';
      ctx.fillRect(projX, Math.min(yEntry, ySl), projW, Math.abs(ySl - yEntry));

      // FTR Base Zone rectangle
      const isBuy = setup.direction === 'BUY';
      ctx.fillStyle = isBuy ? 'rgba(10, 10, 10, 0.085)' : 'rgba(236, 72, 153, 0.12)';
      ctx.strokeStyle = isBuy ? 'rgba(10, 10, 10, 0.5)' : 'rgba(219, 39, 119, 0.6)';
      ctx.lineWidth = 1;
      const zH = Math.max(6, yZoneBottom - yZoneTop);
      ctx.fillRect(zoneX, yZoneTop, zoneW, zH);
      ctx.strokeRect(zoneX + 0.5, Math.round(yZoneTop) + 0.5, zoneW, Math.round(zH));

      // Right-aligned non-overlapping zone badge
      ctx.font = '600 10px "JetBrains Mono", monospace';
      const freshLabel = setup.zoneFresh ? 'FRESH' : 'FTB AKTIF';
      const zoneTitle = `${setup.pattern} ${setup.direction} · ${freshLabel}`;
      const textW = ctx.measureText(zoneTitle).width;
      const badgePadX = 6;
      const badgeH = 16;
      const badgeX = Math.max(zoneX + 4, zoneRightX - textW - badgePadX * 2 - 5);
      const badgeY = yZoneTop > padTop + 20 ? yZoneTop - badgeH - 4 : yZoneBottom + 4;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.94)';
      ctx.strokeStyle = isBuy ? 'rgba(10, 10, 10, 0.28)' : 'rgba(219, 39, 119, 0.35)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.roundRect(badgeX, badgeY, textW + badgePadX * 2, badgeH, 3);
      ctx.fill();
      ctx.stroke();

      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = isBuy ? '#0A0A0A' : '#BE185D';
      ctx.fillText(zoneTitle, badgeX + badgePadX, badgeY + badgeH / 2 + 0.5);

      // SNR Breakout dashed line
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = SNR_COLOR;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padLeft, Math.round(ySnr) + 0.5);
      ctx.lineTo(zoneRightX, Math.round(ySnr) + 0.5);
      ctx.stroke();
      ctx.restore();

      const snrText = `SNR ${formatPrice(pair, setup.snrLevel)}`;
      const snrW = ctx.measureText(snrText).width;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      ctx.fillRect(padLeft + 4, Math.max(padTop + 2, ySnr - 14), snrW + 6, 13);
      ctx.fillStyle = SNR_COLOR;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(snrText, padLeft + 7, Math.max(padTop + 14, ySnr - 2));

      // TP / SL / Entry lines
      ctx.strokeStyle = TP_COLOR;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(zoneX, Math.round(yTp) + 0.5);
      ctx.lineTo(zoneRightX, Math.round(yTp) + 0.5);
      ctx.stroke();

      ctx.strokeStyle = SL_COLOR;
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(zoneX, Math.round(ySl) + 0.5);
      ctx.lineTo(zoneRightX, Math.round(ySl) + 0.5);
      ctx.stroke();

      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = TEXT_MAIN;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(zoneX, Math.round(yEntry) + 0.5);
      ctx.lineTo(zoneRightX, Math.round(yEntry) + 0.5);
      ctx.stroke();
      ctx.restore();

      axisTags.push(
        { y: yTp, label: `TP ${formatPrice(pair, setup.takeProfit)}`, bg: TP_COLOR, priority: 2 },
        { y: ySl, label: `${setup.beArmed ? 'SL (BE)' : 'SL'} ${formatPrice(pair, setup.beArmed ? setup.entryPrice : setup.stopLoss)}`, bg: SL_COLOR, priority: 2 },
        { y: yEntry, label: `E ${formatPrice(pair, setup.entryPrice)}`, bg: '#334155', priority: 1 },
      );
    }

    // 4. Draw STANDARD TradingView Candlesticks
    // Bullish = solid Jet Black (#0A0A0A), Bearish = solid Rose Pink (#EC4899)
    // Identical symmetric body geometry & crisp 1px dead-center wick
    for (let i = 0; i < bars.length; i++) {
      const c = bars[i];
      const isBull = c.close >= c.open;
      const color = isBull ? BULL_COLOR : BEAR_COLOR;
      const cx = idxToCenterX(i);

      const yHigh = Math.round(priceToY(c.high));
      const yLow = Math.round(priceToY(c.low));
      const yOpen = Math.round(priceToY(c.open));
      const yClose = Math.round(priceToY(c.close));

      // Standard crisp 1px centered wick
      ctx.fillStyle = color;
      const wickH = Math.max(1, yLow - yHigh);
      ctx.fillRect(cx, yHigh, 1, wickH);

      // Standard solid rectangular body (exact symmetric centering around wick cx)
      const bodyTop = Math.min(yOpen, yClose);
      const rawBodyH = Math.abs(yClose - yOpen);
      const bodyH = rawBodyH < 1 ? 1 : rawBodyH; // crisp horizontal doji bar when O === C
      ctx.fillRect(cx - halfBody, bodyTop, bodyW, bodyH);
    }

    // 5. Standard live horizontal dotted price line & right-axis tag (no giant circle dot!)
    if (livePrice > 0) {
      const yLive = Math.round(priceToY(livePrice));
      const liveCol = lastTickDir === 'down' ? BEAR_COLOR : BULL_COLOR;
      ctx.save();
      ctx.setLineDash([2, 2]);
      ctx.strokeStyle = liveCol;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(padLeft, yLive + 0.5);
      ctx.lineTo(padLeft + plotW, yLive + 0.5);
      ctx.stroke();
      ctx.restore();

      axisTags.push({
        y: yLive,
        label: formatPrice(pair, livePrice),
        bg: liveCol,
        priority: 3, // highest priority (always keeps exact position)
      });
    }

    // Smart collision avoidance for right-axis price tags
    axisTags.sort((a, b) => a.y - b.y);
    const minGap = 18;
    const placed: Array<{ y: number; label: string; bg: string; priority: number }> = [];
    for (const tag of axisTags) {
      let y = Math.max(padTop + 9, Math.min(padTop + plotH - 9, tag.y));
      for (const p of placed) {
        if (Math.abs(y - p.y) < minGap) {
          if (tag.priority > p.priority) {
            p.y = p.y <= y ? Math.max(padTop + 9, y - minGap) : Math.min(padTop + plotH - 9, y + minGap);
          } else {
            y = Math.min(padTop + plotH - 9, p.y + minGap);
          }
        }
      }
      placed.push({ ...tag, y });
    }

    for (const tag of placed) {
      const tagW = padRight - 6;
      const tagH = tag.priority === 3 ? 19 : 16;
      ctx.fillStyle = tag.bg;
      ctx.beginPath();
      ctx.roundRect(padLeft + plotW + 3, tag.y - tagH / 2, tagW, tagH, 3);
      ctx.fill();
      ctx.fillStyle = '#FFFFFF';
      ctx.font = tag.priority === 3 ? '600 10.5px "JetBrains Mono", monospace' : '600 9.5px "JetBrains Mono", monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(tag.label, padLeft + plotW + 7, tag.y + 0.5);
    }

    // 6. Crosshair on hover
    if (hoverIndex !== null && hoverIndex >= 0 && hoverIndex < bars.length) {
      const cx = idxToCenterX(hoverIndex) + 0.5;
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.28)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, padTop);
      ctx.lineTo(cx, padTop + plotH);
      ctx.stroke();

      if (hoverY !== null && hoverY >= padTop && hoverY <= padTop + plotH) {
        const cy = Math.round(hoverY) + 0.5;
        ctx.beginPath();
        ctx.moveTo(padLeft, cy);
        ctx.lineTo(padLeft + plotW, cy);
        ctx.stroke();

        const hp = yToPrice(hoverY);
        ctx.fillStyle = '#0F172A';
        ctx.fillRect(padLeft + plotW + 3, cy - 8, padRight - 6, 16);
        ctx.fillStyle = '#FFFFFF';
        ctx.font = '500 10px "JetBrains Mono", monospace';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(formatPrice(pair, hp), padLeft + plotW + 7, cy + 0.5);
      }
      ctx.restore();
    }

    // Plot border lines
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padLeft + plotW + 0.5, padTop);
    ctx.lineTo(padLeft + plotW + 0.5, padTop + plotH);
    ctx.moveTo(padLeft, padTop + plotH + 0.5);
    ctx.lineTo(padLeft + plotW, padTop + plotH + 0.5);
    ctx.stroke();
  }, [size, visibleSlice, livePrice, lastTickDir, setup, pair, timeframe, panOffset, hoverIndex, hoverY, tickCount]);

  const handlePointerMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;

    if (dragRef.current.active) {
      const dx = x - dragRef.current.startX;
      const barPx = Math.max(4, (size.width - 108) / (visibleCount + 8));
      const deltaBars = Math.round(dx / barPx);
      const maxPan = Math.max(0, candles.length - visibleCount);
      setPanOffset(Math.min(maxPan, Math.max(0, dragRef.current.startPan + deltaBars)));
      return;
    }

    const isCompact = size.width < 520;
    const padLeft = isCompact ? 8 : 14;
    const padRight = isCompact ? 80 : 96;
    const plotW = Math.max(120, size.width - padLeft - padRight);
    const futureSlots = panOffset === 0 ? 9 : 2;
    const stepX = plotW / (visibleSlice.bars.length + futureSlots);
    const idx = Math.floor((x - padLeft) / stepX);
    if (idx >= 0 && idx < visibleSlice.bars.length) {
      setHoverIndex(idx);
      setHoverY(y);
    } else {
      setHoverIndex(null);
      setHoverY(null);
    }
  };

  const handlePointerDown = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    dragRef.current = {
      active: true,
      startX: e.clientX - rect.left,
      startPan: panOffset,
    };
  };

  const handlePointerUp = () => {
    dragRef.current.active = false;
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? 6 : -6;
    setVisibleCount((prev) => Math.min(Math.max(20, prev + delta), Math.max(40, candles.length)));
  };

  const distToEntry = setup && livePrice > 0
    ? priceDiffToPips(pair, livePrice - setup.entryPrice)
    : 0;

  return (
    <div
      className="relative flex flex-col w-full h-full bg-white"
      data-testid="ftr-live-chart"
      data-pair={pair}
      data-live-price={livePrice > 0 ? formatPrice(pair, livePrice) : ''}
      data-tick-count={tickCount}
    >
      {/* Top inline OHLC telemetry & legend */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 border-b border-[#ECEEF2] text-[12px]">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono tabular-nums text-[#334155]">
          <span className="font-sans font-semibold text-[#0F172A]">
            {pair === 'XAUUSD' ? 'OANDA:XAUUSD' : 'OANDA:WTICOUSD'} · {timeframe}
          </span>
          {hoveredCandle && (
            <>
              <span>O <strong className="font-medium text-[#0F172A]">{formatPrice(pair, hoveredCandle.open)}</strong></span>
              <span>H <strong className="font-medium text-[#0F172A]">{formatPrice(pair, hoveredCandle.high)}</strong></span>
              <span>L <strong className="font-medium text-[#0F172A]">{formatPrice(pair, hoveredCandle.low)}</strong></span>
              <span>C <strong className={`font-medium ${hoveredCandle.close >= hoveredCandle.open ? 'text-[#0A0A0A]' : 'text-[#DB2777]'}`}>{formatPrice(pair, hoveredCandle.close)}</strong></span>
            </>
          )}
        </div>

        <div className="flex items-center gap-3 text-[11px] text-[#64748B]">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="inline-block w-2.5 h-2.5 rounded-[1px] bg-[#0A0A0A]" aria-hidden="true" />
            Bullish Hitam
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <span className="inline-block w-2.5 h-2.5 rounded-[1px] bg-[#EC4899]" aria-hidden="true" />
            Bearish Pink
          </span>
          <span className="hidden sm:inline whitespace-nowrap">·</span>
          <span className="hidden sm:inline font-mono tabular-nums whitespace-nowrap">{lastUpdatedText}</span>
          {setup && livePrice > 0 && (
            <>
              <span className="hidden md:inline whitespace-nowrap">·</span>
              <span className="hidden md:inline font-mono tabular-nums text-[#334155] whitespace-nowrap">
                Entry {distToEntry > 0 ? `+${distToEntry}` : distToEntry}p
              </span>
            </>
          )}
        </div>
      </div>

      {/* Main interactive canvas viewport */}
      <div ref={wrapperRef} className="relative flex-1 min-h-[380px] lg:min-h-[450px] w-full overflow-hidden">
        <canvas
          ref={canvasRef}
          aria-label={`Carta live ${pair} ${timeframe} OANDA dengan candle bullish hitam dan bearish pink serta zon FTR`}
          className="block w-full h-full cursor-crosshair select-none touch-none"
          onMouseMove={handlePointerMove}
          onMouseDown={handlePointerDown}
          onMouseUp={handlePointerUp}
          onMouseLeave={() => {
            dragRef.current.active = false;
            setHoverIndex(null);
            setHoverY(null);
          }}
          onWheel={handleWheel}
        />

        {/* Compact floating zoom controls */}
        <div className="absolute bottom-9 left-3 flex items-center gap-1 bg-white/95 border border-[#E4E7EC] rounded-md p-0.5 shadow-xs">
          <button
            type="button"
            onClick={() => setVisibleCount((prev) => Math.max(20, prev - 10))}
            aria-label="Zum masuk carta"
            className="p-1.5 text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] rounded transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setVisibleCount((prev) => Math.min(Math.max(40, candles.length), prev + 10))}
            aria-label="Zum keluar carta"
            className="p-1.5 text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] rounded transition-colors cursor-pointer"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setVisibleCount(typeof window !== 'undefined' && window.innerWidth < 520 ? 30 : 54);
              setPanOffset(0);
            }}
            aria-label="Reset paparan carta"
            className="p-1.5 text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] rounded transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
