import React from 'react';
import { formatPrice } from '../lib/ftrEngine';
import type { FtrSetup, PairKey } from '../lib/types';

interface SopFtrViewProps {
  pair: PairKey;
  setup: FtrSetup | null;
}

const SOP_STEPS = [
  {
    step: '01',
    title: 'Kenal Pasti Zon Halangan (SNR)',
    body: 'Tentukan arah trend utama dan tandakan paras Support atau Resistance (Major SNR) yang signifikan. Tunggu sehingga berlaku Breakout atau Engulf yang jelas melepasi zon halangan tersebut.',
  },
  {
    step: '02',
    title: 'Sahkan Pembentukan FTR (DBR / RBD)',
    body: 'Bullish FTR (Setup Buy): Harga memecahkan Resistance kukuh, membuat retracement kecil tanpa kembali ke zon asal (Drop-Base-Rally / DBR), lalu menyambung kenaikan melepasi high sebelumnya. Bearish FTR (Setup Sell): Harga memecahkan Support kukuh, membentuk Rally-Base-Drop (RBD), lalu menyambung kejatuhan.',
  },
  {
    step: '03',
    title: 'Cara Marking Zon FTR',
    body: 'Tandakan paras High dan Low pada bahagian Base (kawasan retracement kecil tersebut) untuk entry yang lebih tajam serta nisbah Risk-to-Reward yang optimum. Pastikan zon FTR masih Fresh (belum pernah disentuh semula).',
  },
  {
    step: '04',
    title: 'SOP Entry (FTB — First Time Back)',
    body: 'Tunggu harga kembali semula ke zon FTR buat kali pertama (FTB). Buka posisi Buy apabila harga memasuki zon Bullish FTR, atau Sell apabila memasuki zon Bearish FTR.',
  },
  {
    step: '05',
    title: 'Pengurusan Risiko (SL & TP)',
    body: 'Letakkan Stop Loss (SL) beberapa pips di bawah zon Bullish FTR atau di atas zon Bearish FTR. Sasarkan Take Profit (TP) di paras high/low baharu selepas breakout atau zon halangan terdekat, dengan risiko peratusan modal yang terkawal.',
  },
];

function BullishFtrDiagram() {
  return (
    <svg
      viewBox="0 0 360 190"
      className="w-full h-auto bg-[#FAFAFB] border border-[#ECEEF2] rounded-md"
      role="img"
      aria-label="Rajah Bullish FTR Drop-Base-Rally (Setup Buy)"
    >
      {/* Major Resistance SNR line */}
      <line x1="16" y1="118" x2="344" y2="118" stroke="#2563EB" strokeWidth="1.2" strokeDasharray="4 4" />
      <text x="20" y="112" fill="#2563EB" fontSize="10" fontFamily="JetBrains Mono, monospace" fontWeight="600">
        MAJOR RESISTANCE (SNR)
      </text>

      {/* FTR Base Zone */}
      <rect x="132" y="84" width="208" height="22" fill="rgba(10,10,10,0.08)" stroke="#0A0A0A" strokeWidth="1" />
      <text x="218" y="98" fill="#0A0A0A" fontSize="9.5" fontFamily="JetBrains Mono, monospace" fontWeight="600">
        ZON FTR (FRESH)
      </text>

      {/* Pre-breakout black & pink candles */}
      <line x1="42" y1="126" x2="42" y2="162" stroke="#0A0A0A" strokeWidth="1.5" />
      <rect x="37" y="134" width="10" height="20" fill="#0A0A0A" />
      <line x1="62" y1="118" x2="62" y2="148" stroke="#0A0A0A" strokeWidth="1.5" />
      <rect x="57" y="122" width="10" height="16" fill="#0A0A0A" />
      <line x1="82" y1="120" x2="82" y2="150" stroke="#DB2777" strokeWidth="1.5" />
      <rect x="77" y="126" width="10" height="18" fill="#EC4899" stroke="#DB2777" strokeWidth="0.8" />

      {/* Breakout bullish candle */}
      <line x1="114" y1="78" x2="114" y2="142" stroke="#0A0A0A" strokeWidth="1.5" />
      <rect x="108" y="86" width="12" height="46" fill="#0A0A0A" />

      {/* Base (Drop / Pause) pink candle */}
      <line x1="146" y1="84" x2="146" y2="106" stroke="#DB2777" strokeWidth="1.5" />
      <rect x="140" y="88" width="12" height="13" fill="#EC4899" stroke="#DB2777" strokeWidth="0.8" />

      {/* Rally continuation bullish candles */}
      <line x1="178" y1="42" x2="178" y2="96" stroke="#0A0A0A" strokeWidth="1.5" />
      <rect x="172" y="48" width="12" height="40" fill="#0A0A0A" />
      <line x1="202" y1="28" x2="202" y2="58" stroke="#0A0A0A" strokeWidth="1.5" />
      <rect x="196" y="34" width="12" height="18" fill="#0A0A0A" />

      {/* Pullback to FTB (First Time Back) */}
      <path
        d="M 212 36 Q 248 64 268 88"
        fill="none"
        stroke="#64748B"
        strokeWidth="1.2"
        strokeDasharray="3 3"
      />
      <circle cx="270" cy="92" r="4" fill="#0A0A0A" />
      <text x="255" y="138" fill="#0A0A0A" fontSize="10" fontFamily="JetBrains Mono, monospace" fontWeight="600">
        FTB · BUY
      </text>
      <path
        d="M 274 88 L 316 32"
        fill="none"
        stroke="#059669"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <text x="294" y="25" fill="#059669" fontSize="10" fontFamily="JetBrains Mono, monospace" fontWeight="600">
        TP
      </text>
      <text x="16" y="176" fill="#475569" fontSize="10.5" fontFamily="DM Sans, sans-serif">
        Corak DBR (Drop-Base-Rally) · Bullish Hitam, Bearish Pink
      </text>
    </svg>
  );
}

function BearishFtrDiagram() {
  return (
    <svg
      viewBox="0 0 360 190"
      className="w-full h-auto bg-[#FAFAFB] border border-[#ECEEF2] rounded-md"
      role="img"
      aria-label="Rajah Bearish FTR Rally-Base-Drop (Setup Sell)"
    >
      {/* Major Support SNR line */}
      <line x1="16" y1="68" x2="344" y2="68" stroke="#2563EB" strokeWidth="1.2" strokeDasharray="4 4" />
      <text x="20" y="61" fill="#2563EB" fontSize="10" fontFamily="JetBrains Mono, monospace" fontWeight="600">
        MAJOR SUPPORT (SNR)
      </text>

      {/* FTR Base Zone */}
      <rect x="132" y="80" width="208" height="22" fill="rgba(236,72,153,0.12)" stroke="#DB2777" strokeWidth="1" />
      <text x="218" y="94" fill="#BE185D" fontSize="9.5" fontFamily="JetBrains Mono, monospace" fontWeight="600">
        ZON FTR (FRESH)
      </text>

      {/* Pre-breakout candles */}
      <line x1="42" y1="24" x2="42" y2="62" stroke="#DB2777" strokeWidth="1.5" />
      <rect x="37" y="30" width="10" height="22" fill="#EC4899" stroke="#DB2777" strokeWidth="0.8" />
      <line x1="62" y1="38" x2="62" y2="68" stroke="#DB2777" strokeWidth="1.5" />
      <rect x="57" y="42" width="10" height="18" fill="#EC4899" stroke="#DB2777" strokeWidth="0.8" />
      <line x1="82" y1="34" x2="82" y2="64" stroke="#0A0A0A" strokeWidth="1.5" />
      <rect x="77" y="40" width="10" height="16" fill="#0A0A0A" />

      {/* Breakdown bearish pink candle */}
      <line x1="114" y1="48" x2="114" y2="108" stroke="#DB2777" strokeWidth="1.5" />
      <rect x="108" y="54" width="12" height="46" fill="#EC4899" stroke="#DB2777" strokeWidth="0.8" />

      {/* Base (Rally / Pause) black candle */}
      <line x1="146" y1="80" x2="146" y2="102" stroke="#0A0A0A" strokeWidth="1.5" />
      <rect x="140" y="85" width="12" height="13" fill="#0A0A0A" />

      {/* Drop continuation bearish pink candles */}
      <line x1="178" y1="90" x2="178" y2="142" stroke="#DB2777" strokeWidth="1.5" />
      <rect x="172" y="96" width="12" height="38" fill="#EC4899" stroke="#DB2777" strokeWidth="0.8" />
      <line x1="202" y1="124" x2="202" y2="156" stroke="#DB2777" strokeWidth="1.5" />
      <rect x="196" y="130" width="12" height="18" fill="#EC4899" stroke="#DB2777" strokeWidth="0.8" />

      {/* Pullback to FTB */}
      <path
        d="M 212 146 Q 248 118 268 96"
        fill="none"
        stroke="#64748B"
        strokeWidth="1.2"
        strokeDasharray="3 3"
      />
      <circle cx="270" cy="92" r="4" fill="#EC4899" stroke="#DB2777" strokeWidth="1" />
      <text x="248" y="52" fill="#BE185D" fontSize="10" fontFamily="JetBrains Mono, monospace" fontWeight="600">
        FTB · SELL
      </text>
      <path
        d="M 274 96 L 316 150"
        fill="none"
        stroke="#059669"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <text x="294" y="162" fill="#059669" fontSize="10" fontFamily="JetBrains Mono, monospace" fontWeight="600">
        TP
      </text>
      <text x="16" y="176" fill="#475569" fontSize="10.5" fontFamily="DM Sans, sans-serif">
        Corak RBD (Rally-Base-Drop) · Bullish Hitam, Bearish Pink
      </text>
    </svg>
  );
}

export function SopFtrView({ pair, setup }: SopFtrViewProps) {
  return (
    <div className="space-y-6">
      {/* Header summary */}
      <section className="bg-white border border-[#E4E7EC] rounded-lg p-5">
        <h2 className="text-xl font-display font-bold text-[#0F172A] tracking-tight">
          SOP Lengkap Teknik Trading FTR (Fail To Return)
        </h2>
        <p className="mt-2 text-[14px] leading-relaxed text-[#475569] max-w-3xl">
          Strategi Price Action dan Supply &amp; Demand di mana harga memecahkan zon halangan penting (SNR),
          membuat retracement kecil tetapi gagal kembali melepasi zon tersebut, lalu meneruskan pergerakan mengikut
          arah breakout. Sistem ini mengunci 1 setup sahaja secara non-repaint sehingga terkena SL atau TP.
        </p>

        <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-4">
          <BullishFtrDiagram />
          <BearishFtrDiagram />
        </div>
      </section>

      {/* 5-step rules + active setup verification */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
        <section className="lg:col-span-2 bg-white border border-[#E4E7EC] rounded-lg divide-y divide-[#ECEEF2]">
          {SOP_STEPS.map((item) => (
            <div key={item.step} className="p-5 flex gap-4">
              <span className="font-mono tabular-nums text-[13px] font-semibold text-[#64748B] shrink-0 pt-0.5">
                {item.step}.
              </span>
              <div>
                <h3 className="text-[15px] font-display font-semibold text-[#0F172A]">
                  {item.title}
                </h3>
                <p className="mt-1 text-[13.5px] leading-relaxed text-[#475569]">
                  {item.body}
                </p>
              </div>
            </div>
          ))}
        </section>

        <section className="bg-white border border-[#E4E7EC] rounded-lg p-5">
          <h3 className="text-[15px] font-display font-semibold text-[#0F172A]">
            Status SOP Semasa ({pair})
          </h3>
          {setup ? (
            <div className="mt-4 space-y-3 text-[13px]">
              <div className="flex items-center justify-between pb-2 border-b border-[#F1F5F9]">
                <span className="text-[#475569]">Arah &amp; Corak</span>
                <span className={`font-semibold ${setup.direction === 'BUY' ? 'text-[#0A0A0A]' : 'text-[#DB2777]'}`}>
                  {setup.direction} · {setup.pattern}
                </span>
              </div>
              <div className="flex items-center justify-between pb-2 border-b border-[#F1F5F9]">
                <span className="text-[#475569]">1. Major SNR</span>
                <span className="font-mono tabular-nums text-[#2563EB]">{formatPrice(pair, setup.snrLevel)}</span>
              </div>
              <div className="flex items-center justify-between pb-2 border-b border-[#F1F5F9]">
                <span className="text-[#475569]">2. Breakout Sah</span>
                <span className="font-mono text-[#059669]">Lengkap</span>
              </div>
              <div className="flex items-center justify-between pb-2 border-b border-[#F1F5F9]">
                <span className="text-[#475569]">3. Base Zon FTR</span>
                <span className="font-mono tabular-nums text-[#0F172A]">
                  {formatPrice(pair, setup.zoneLow)} – {formatPrice(pair, setup.zoneHigh)}
                </span>
              </div>
              <div className="flex items-center justify-between pb-2 border-b border-[#F1F5F9]">
                <span className="text-[#475569]">4. Status FTB</span>
                <span className={`font-mono ${setup.sopChecklist.ftbTriggered ? 'text-[#059669]' : 'text-[#64748B]'}`}>
                  {setup.sopChecklist.ftbTriggered ? 'FTB Dicetuskan' : 'Menunggu FTB'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-[#475569]">5. Risiko (SL / TP)</span>
                <span className="font-mono tabular-nums text-[#0F172A]">
                  1:{setup.riskReward.toFixed(2)}
                </span>
              </div>
            </div>
          ) : (
            <p className="mt-3 text-[13px] text-[#64748B]">
              Sedang mengimbas candle tertutup untuk mengunci setup FTR baharu.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
