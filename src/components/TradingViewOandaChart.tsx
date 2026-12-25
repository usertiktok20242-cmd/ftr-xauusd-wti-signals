import React, { useEffect, useRef } from 'react';
import type { PairKey, TimeframeKey } from '../lib/types';

interface TradingViewOandaChartProps {
  pair: PairKey;
  timeframe: TimeframeKey;
}

const TV_INTERVAL: Record<TimeframeKey, string> = {
  M1: '1',
  M5: '5',
  M15: '15',
};

export function TradingViewOandaChart({ pair, timeframe }: TradingViewOandaChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const tvSymbol = pair === 'XAUUSD' ? 'OANDA:XAUUSD' : 'OANDA:WTICOUSD';

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    container.innerHTML = '';

    const widgetWrapper = document.createElement('div');
    widgetWrapper.className = 'tradingview-widget-container__widget';
    widgetWrapper.style.height = '100%';
    widgetWrapper.style.width = '100%';
    container.appendChild(widgetWrapper);

    const script = document.createElement('script');
    script.src = 'https://s3.tradingview.com/external-embedding/embed-widget-advanced-chart.js';
    script.type = 'text/javascript';
    script.async = true;

    const config = {
      autosize: true,
      symbol: tvSymbol,
      interval: TV_INTERVAL[timeframe],
      timezone: 'Asia/Kuala_Lumpur',
      theme: 'light',
      style: '1',
      locale: 'ms_MY',
      enable_publishing: false,
      allow_symbol_change: false,
      hide_side_toolbar: false,
      save_image: false,
      calendar: false,
      support_host: 'https://www.tradingview.com',
      overrides: {
        'mainSeriesProperties.candleStyle.upColor': '#0A0A0A',
        'mainSeriesProperties.candleStyle.downColor': '#EC4899',
        'mainSeriesProperties.candleStyle.borderUpColor': '#0A0A0A',
        'mainSeriesProperties.candleStyle.borderDownColor': '#DB2777',
        'mainSeriesProperties.candleStyle.wickUpColor': '#0A0A0A',
        'mainSeriesProperties.candleStyle.wickDownColor': '#DB2777',
      },
    };

    script.innerHTML = JSON.stringify(config);
    container.appendChild(script);

    return () => {
      container.innerHTML = '';
    };
  }, [tvSymbol, timeframe]);

  return (
    <div className="flex flex-col w-full h-full bg-white" data-testid="tradingview-oanda-embed">
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-[#ECEEF2] text-[12px] text-[#475569]">
        <span>
          Suapan Langsung TradingView · <strong className="font-semibold text-[#0F172A]">{tvSymbol}</strong>
        </span>
        <span className="text-[11px] text-[#64748B]">
          Zon FTR dikunci dipaparkan pada tab Carta Zon FTR
        </span>
      </div>
      <div
        ref={containerRef}
        className="tradingview-widget-container flex-1 min-h-[380px] h-full w-full"
      />
    </div>
  );
}
