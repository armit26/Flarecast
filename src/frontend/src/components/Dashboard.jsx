import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  ArrowLeft,
  ChevronDown,
  Download,
  HelpCircle,
  RefreshCw,
  Server,
  Sparkles
} from 'lucide-react';
import {
  PROFILES,
  buildVerdictCopy,
  flareClass,
  formatSci,
  getSectorStatuses,
  getSopItems,
  riskMeta
} from '../utils/flarecastData';
import FluxChart from './FluxChart';
import WhatIfLab from './WhatIfLab';
import EvaluationView from './EvaluationView';

const BAND_DETAILS = {
  A: 'A-Class (<10⁻⁷ W/m²)\nSolar background calm. Zero terrestrial impact.',
  B: 'B-Class (10⁻⁷–10⁻⁶ W/m²)\nQuiet Sun. Normal radio & satellite operations.',
  C: 'C-Class (10⁻⁶–10⁻⁵ W/m²)\nMinor flares. Rarely disrupts Earth systems.',
  M: 'M-Class (10⁻⁵–10⁻⁴ W/m²)\nForecast target! Causes R1–R2 sunlit HF radio blackouts.',
  X: 'X-Class (≥10⁻⁴ W/m²)\nMajor flares (R3–R5). Wide radio blackouts & satellite drag.'
};

const BENCH_DETAILS = {
  fc: 'FlareCast\nCalibrated LightGBM / Live probability forecast with strict 24h anti-leakage pipeline.',
  noaa: 'NOAA Official\nHuman-issued 24-hour M1.0+ forecast published by NOAA Space Weather Prediction Center.',
  pers: 'Same-as-Today (Persistence)\nNaive baseline: predicts 100% if an M1.0+ flare occurred in the last 24h, otherwise 0%.'
};

export default function Dashboard({
  payload,
  sourceLabel,
  mode,
  setMode,
  apiUrl,
  onSaveApiUrl,
  selectedProfile,
  setSelectedProfile,
  activeTab,
  setActiveTab,
  replayId,
  setReplayId,
  replays,
  health,
  metricsError,
  countdown,
  lastError,
  onRefreshNow,
  onBackToLanding
}) {
  const [chartHours, setChartHours] = useState(48);
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);
  const [healthOpen, setHealthOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const [apiModalOpen, setApiModalOpen] = useState(false);
  const [apiDraft, setApiDraft] = useState(apiUrl || '');
  const [exportLabel, setExportLabel] = useState('Export Alert ↗');
  const [tooltip, setTooltip] = useState({ visible: false, text: '', x: 0, y: 0 });
  const sourceMenuRef = useRef(null);

  useEffect(() => {
    const onDocClick = (e) => {
      if (sourceMenuRef.current && !sourceMenuRef.current.contains(e.target)) {
        setSourceMenuOpen(false);
      }
    };
    document.addEventListener('click', onDocClick);
    return () => document.removeEventListener('click', onDocClick);
  }, []);

  const showTooltip = (e, text) => {
    if (!text) return;
    setTooltip({
      visible: true,
      text,
      x: Math.min(window.innerWidth - 290, e.clientX + 14),
      y: Math.max(12, e.clientY - 24)
    });
  };

  const hideTooltip = () => setTooltip(t => ({ ...t, visible: false }));

  const d = payload;
  const fc = d?.forecast || { probability: 0.34, ci_low: 0.29, ci_high: 0.39, climatology: 0.12 };
  const cur = d?.current || { flux_wm2: 3e-6, hardness_ratio: 0.3, hardness_change_pct: 42 };
  const bm = d?.benchmark || { noaa_swpc: 0.3, persistence: 0 };
  const profiles = { ...PROFILES, ...(d?.profiles || {}) };
  const cutoff = profiles[selectedProfile] ?? 0.30;
  const p = fc.probability;
  const pctNum = Math.round(p * 100);
  const risk = riskMeta(p);
  const fCls = flareClass(cur.flux_wm2);
  const copy = buildVerdictCopy(p, selectedProfile, cutoff, d?.meta?.replay_meta);
  const sop = getSopItems(p, selectedProfile, cutoff);
  const sectors = getSectorStatuses(p);
  const drivers = [...(d?.shap?.drivers || [])].sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
  const maxAbsShap = Math.max(0.10, ...drivers.map(dr => Math.abs(dr.value)));

  const isLiveSource = sourceLabel.includes('Live') || sourceLabel.startsWith('Replay:');
  const issuedShort = (d?.meta?.issued_utc || '').slice(0, 16).replace('T', ' ');
  const orbCirc = 289.03;

  const hasCi = Number.isFinite(fc.ci_low) && Number.isFinite(fc.ci_high);
  const hc = Number.isFinite(cur.hardness_change_pct) ? cur.hardness_change_pct : null;
  const isReplay = Boolean(d?.meta?.replay_meta);
  const noaaText = Number.isFinite(bm.noaa_swpc) ? `${Math.round(bm.noaa_swpc * 100)}%` : isReplay ? 'Archive N/A' : 'Unavailable';
  const persText = Number.isFinite(bm.persistence) ? `${Math.round(bm.persistence * 100)}%` : isReplay ? 'Archive N/A' : 'Unavailable';

  const shapExplain = (drv) => {
    const dir = drv.value >= 0 ? 'Increases' : 'Reduces';
    const valLine = Number.isFinite(Number(drv.rawValue)) ? `\nMeasured value: ${Number(drv.rawValue).toFixed(3)}` : '';
    const f = (drv.feature || drv.label || '').toLowerCase();
    let why = 'Contributes directly to the calibrated 24h M1.0+ log-odds score.';
    if (f.includes('logb_last') || f.includes('current goes')) why = 'Instantaneous coronal X-ray brightness; elevated floors precede rapid flare onset.';
    else if (f.includes('peak') || f.includes('max')) why = 'Recent X-ray burst peaks show active magnetic reconnection in the corona.';
    else if (f.includes('sunspot') || f.includes('area')) why = 'Larger active sunspot groups store more twisted magnetic energy for M/X eruptions.';
    else if (f.includes('flare') || f.includes('c_')) why = 'Frequent precursor C-class flares signal an unstable active region priming for M1.0+.';
    else if (f.includes('floor') || f.includes('bg')) why = 'Sustained 24h background X-ray heating indicates persistent coronal energy buildup.';
    else if (f.includes('hardness') || f.includes('ratio')) why = 'Hardening 0.5–4 Å vs 1–8 Å spectrum reveals super-heated plasma prior to eruption.';
    return `${drv.label}\n${dir} risk by ${drv.value >= 0 ? '+' : ''}${drv.value.toFixed(2)} log-odds${valLine}\n${why}`;
  };

  const handleExportAlert = async () => {
    if (!d) return;
    const bulletin = {
      service: 'FlareCast 24h Solar Flare Probability Engine',
      model_version: health?.model_version || 'flarecast-lgbm-v2.0',
      issued_utc: d.meta.issued_utc,
      data_source: d.meta.data_source || sourceLabel,
      operator_profile: selectedProfile,
      probability_m1_24h: Number(p.toFixed(4)),
      risk_tier: `${risk.label} (${risk.rdesc})`,
      current_goes_class: fCls.text,
      current_xrsb_wm2: cur.flux_wm2,
      benchmarks: bm,
      top_treeshap_drivers: drivers.slice(0, 5)
    };
    const summary = `[FLARECAST ADVISORY] ${d.meta.issued_utc} | Profile: ${selectedProfile} | 24h M1.0+ Prob: ${pctNum}% (${risk.label}) | Sun Now: ${fCls.text} | Source: ${sourceLabel}`;
    try { await navigator.clipboard.writeText(summary); } catch (_) {}
    const blob = new Blob([JSON.stringify(bulletin, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `flarecast-advisory-${(d.meta.issued_utc || 'live').replace(/[:]/g, '').slice(0, 15)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setExportLabel('Copied & Saved ✓');
    setTimeout(() => setExportLabel('Export Alert ↗'), 2200);
  };

  return (
    <motion.main
      initial={{ opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -10 }}
      transition={{ duration: 0.35 }}
      className="relative z-10 mx-auto max-w-[1180px] px-4 pb-14 pt-6 sm:px-7"
    >
      {/* ── TOP HEADER ── */}
      <header className="mb-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={onBackToLanding}
              title="Back to Overview Landing Page"
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-slate-950/75 px-2.5 py-1 text-xs text-slate-300 transition hover:border-sky-400/40 hover:text-white"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>Overview</span>
            </button>

            <div className="font-display text-xl font-semibold tracking-wider text-white">
              FLARE<span className="font-normal text-sky-400">CAST</span>
            </div>

            <button
              type="button"
              onClick={() => setHealthOpen(v => !v)}
              className="inline-flex items-center gap-2 rounded-full border border-white/10 bg-slate-950/75 px-3 py-1 font-mono-tech text-[10.5px] text-slate-300 transition hover:border-sky-400/35"
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isLiveSource
                    ? 'animate-pulse bg-emerald-400 shadow-[0_0_8px_#10b981]'
                    : lastError
                      ? 'bg-rose-400 shadow-[0_0_8px_#f43f5e]'
                      : 'bg-sky-400 shadow-[0_0_8px_#38bdf8]'
                }`}
              />
              <span>
                {d?.meta?.satellite || 'GOES-18'} · {sourceLabel} · {issuedShort} UTC
                {lastError && !isLiveSource ? ` · ${lastError}` : ''}
              </span>
              <ChevronDown className="h-3 w-3 opacity-70" />
            </button>
          </div>
          <p className="text-xs text-slate-400">
            Predicts the real 24-hour chance of a disruptive solar flare using live NASA/NOAA satellites.
          </p>
        </div>

        <div className="relative flex flex-wrap items-center gap-2.5" ref={sourceMenuRef}>
          <div className="inline-flex rounded-xl border border-white/10 bg-slate-950/80 p-1">
            {[
              ['live', 'Live Forecast'],
              ['sim', 'What-If Lab'],
              ['eval', 'Accuracy & Model']
            ].map(([tabId, label]) => (
              <button
                key={tabId}
                type="button"
                onClick={() => setActiveTab(tabId)}
                className={`rounded-lg px-3.5 py-1.5 text-xs font-medium transition ${
                  activeTab === tabId
                    ? 'bg-sky-400/15 text-white shadow-[inset_0_0_0_1px_rgba(56,189,248,0.28)]'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {replays.length > 0 && (
            <select
              value={replayId}
              onChange={(e) => {
                setReplayId(e.target.value);
                setMode('auto');
              }}
              aria-label="Select live or historical solar replay"
              className="max-w-[235px] cursor-pointer rounded-xl border border-sky-400/30 bg-slate-950/85 px-2.5 py-2 text-xs text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-400"
            >
              <option value="">Live Sun (NOAA)</option>
              {replays.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setSourceMenuOpen(o => !o);
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-slate-950/80 px-3 py-2 text-xs text-slate-300 transition hover:border-white/25 hover:text-white"
          >
            <span>Source</span>
            <span className="font-mono-tech text-[10px] opacity-70">{countdown}s</span>
            <ChevronDown className="h-3 w-3" />
          </button>

          {sourceMenuOpen && (
            <div className="glass-panel absolute right-0 top-[calc(100%+8px)] z-50 flex w-60 flex-col gap-1.5 rounded-2xl bg-[#070d19]/95 p-3 shadow-2xl">
              {[
                ['auto', 'Auto (API / Live NOAA)'],
                ['noaa', 'Raw NOAA Feed (No AI)'],
                ['demo', 'Offline Demo Preview']
              ].map(([mKey, mLabel]) => (
                <button
                  key={mKey}
                  type="button"
                  onClick={() => {
                    setReplayId('');
                    setMode(mKey);
                    setSourceMenuOpen(false);
                  }}
                  className={`flex items-center justify-between rounded-lg border px-2.5 py-2 text-left text-xs transition ${
                    mode === mKey
                      ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300'
                      : 'border-transparent bg-white/5 text-slate-300 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  <span>{mLabel}</span>
                  <span className="font-mono-tech text-[10px]">●</span>
                </button>
              ))}
              <div className="my-1 h-px bg-white/10" />
              <button
                type="button"
                onClick={() => {
                  setSourceMenuOpen(false);
                  setApiDraft(apiUrl);
                  setApiModalOpen(true);
                }}
                className="flex items-center gap-2 rounded-lg bg-white/5 px-2.5 py-2 text-left text-xs text-slate-300 transition hover:bg-white/10 hover:text-white"
              >
                <Server className="h-3.5 w-3.5 text-sky-400" />
                <span>Set Custom API URL…</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSourceMenuOpen(false);
                  window.triggerSolarFlare?.(2.0);
                  window.triggerShootingStar?.();
                }}
                className="flex items-center gap-2 rounded-lg bg-white/5 px-2.5 py-2 text-left text-xs text-slate-300 transition hover:bg-white/10 hover:text-white"
              >
                <Sparkles className="h-3.5 w-3.5 text-amber-400" />
                <span>Simulate Solar Eruption</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setSourceMenuOpen(false);
                  onRefreshNow();
                }}
                className="flex items-center gap-2 rounded-lg bg-white/5 px-2.5 py-2 text-left text-xs text-slate-300 transition hover:bg-white/10 hover:text-white"
              >
                <RefreshCw className="h-3.5 w-3.5 text-emerald-400" />
                <span>Refresh Now</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {/* ── BACKEND HEALTH DRAWER ── */}
      {healthOpen && (
        <div className="glass-panel mb-4 rounded-2xl p-4 text-xs">
          {!health ? (
            <div className="text-slate-300">
              <strong className="text-sky-300">Backend Telemetry:</strong> Running in direct browser / static mode (no FastAPI <code>/health</code> connected).
            </div>
          ) : (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <strong className="text-white">Live Pipeline &amp; Offline Resilience Telemetry</strong>
                <span className="font-mono-tech text-[11px] text-slate-400">
                  Model: {health.model_version || 'flarecast-lgbm-v2.0'} · Source: {health.data_source || 'live'} · Replays: {health.replays_available ?? 0}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {Object.entries(health.feed_status || {}).map(([name, info]) => {
                  const label = typeof info === 'object' ? (info.status || JSON.stringify(info)) : String(info);
                  const ok = info === 'ok' || info === true || String(label).toLowerCase().includes('live') || String(label).toLowerCase().includes('200') || String(label).toLowerCase() === 'ok';
                  return (
                    <div key={name} className="inline-flex items-center gap-2 rounded-lg border border-white/10 bg-slate-950/70 px-2.5 py-1.5">
                      <span className={`h-1.5 w-1.5 rounded-full ${ok ? 'bg-emerald-400' : 'bg-amber-400'}`} />
                      <span className="text-slate-300">{name}</span>
                      <strong className="font-mono-tech text-[11px] text-white">{label}</strong>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── PROFILE STRIP ── */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-xs font-medium text-slate-100 drop-shadow-[0_1px_8px_rgba(2,4,9,0.95)]">
            Who are you protecting?
          </span>
          <div className="inline-flex flex-wrap gap-0.5 rounded-xl border border-white/10 bg-slate-950/75 p-1">
            {[
              ['General', 'General', null],
              ['HF Radio', 'HF Radio', '≥15%'],
              ['Polar Aviation', 'Polar Aviation', '≥30%'],
              ['Satellite Ops', 'Satellites', '≥55%']
            ].map(([profKey, label, cutLabel]) => {
              const active = selectedProfile === profKey;
              return (
                <button
                  key={profKey}
                  type="button"
                  onClick={() => setSelectedProfile(profKey)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-medium transition active:scale-[0.97] ${
                    active
                      ? 'bg-sky-400/15 text-white shadow-[inset_0_0_0_1px_rgba(56,189,248,0.28)]'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {label}
                  {cutLabel && (
                    <span className={`font-mono-tech ml-1.5 text-[10.5px] ${active ? 'text-sky-400' : 'opacity-65'}`}>
                      {cutLabel}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <button
          type="button"
          onClick={() => setGuideOpen(g => !g)}
          className="inline-flex items-center gap-1 text-xs font-medium text-sky-400 hover:underline"
        >
          <HelpCircle className="h-3.5 w-3.5" />
          <span>{guideOpen ? 'Hide guide ▴' : 'How to read this dashboard ▾'}</span>
        </button>
      </div>

      {/* ── FIRST-TIME GUIDE DRAWER ── */}
      {guideOpen && (
        <div className="glass-panel mb-4 grid gap-4 rounded-2xl bg-[#0a1428]/80 p-4 md:grid-cols-3">
          <div>
            <strong className="mb-1 block text-xs text-sky-400">1. Why 24-Hour Probabilities Matter</strong>
            <p className="text-xs leading-relaxed text-slate-400">
              Strong solar flares (M-class or X-class) can fade radio signals and disrupt satellites within 8 minutes of erupting. A reliable 24-hour forecast gives operators time to prepare.
            </p>
          </div>
          <div>
            <strong className="mb-1 block text-xs text-sky-400">2. Why Profiles Have Different Cut-Offs</strong>
            <p className="text-xs leading-relaxed text-slate-400">
              Switching an HF radio channel is cheap (act at 15%). Rerouting a polar flight or putting a satellite into safe mode is expensive—so those wait for higher odds (30%–55%).
            </p>
          </div>
          <div>
            <strong className="mb-1 block text-xs text-sky-400">3. Honest Odds &amp; Interactive Sky</strong>
            <p className="text-xs leading-relaxed text-slate-400">
              FlareCast calibrates GOES X-ray readings with Platt logit calibration. Tip: click empty space for a shooting star or the Sun limb to trigger a coronal flare!
            </p>
          </div>
        </div>
      )}

      {/* ═══ TAB 1: LIVE FORECAST ═══ */}
      {activeTab === 'live' && (
        <div className="space-y-4">
          {/* HERO ROW */}
          <div className="grid gap-4 lg:grid-cols-[1.35fr_1fr]">
            {/* Verdict Card */}
            <div className="glass-panel-interactive flex flex-col justify-between gap-4 rounded-2xl p-6">
              <div className="flex items-center justify-between gap-3">
                <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  Next 24-Hour Solar Flare Outlook
                </span>
                <span className={`rounded-full border px-3 py-1 font-mono-tech text-[11px] font-medium ${risk.pillCls}`}>
                  {risk.label} · {risk.rdesc}
                </span>
              </div>

              <div className="flex flex-col items-start gap-5 sm:flex-row sm:items-center">
                <div className="relative grid h-28 w-28 shrink-0 place-items-center">
                  <svg className="absolute inset-0 h-28 w-28 -rotate-90" viewBox="0 0 112 112" aria-hidden="true">
                    <circle cx="56" cy="56" r="46" fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="6" />
                    <circle
                      cx="56"
                      cy="56"
                      r="46"
                      fill="none"
                      stroke={risk.color}
                      strokeWidth="6"
                      strokeLinecap="round"
                      strokeDasharray={orbCirc}
                      strokeDashoffset={(orbCirc * (1 - p)).toFixed(2)}
                      className="transition-all duration-700"
                    />
                    <circle
                      cx="56"
                      cy="56"
                      r="46"
                      fill="none"
                      stroke="#f1f5f9"
                      strokeWidth="3"
                      strokeDasharray="3.5 285.53"
                      strokeDashoffset={(-orbCirc * cutoff).toFixed(2)}
                      opacity="0.85"
                      className="transition-all duration-500"
                    />
                  </svg>
                  <div className="font-display text-3xl font-semibold text-white">
                    {pctNum}<span className="text-base text-sky-400">%</span>
                  </div>
                </div>

                <div>
                  <h2 className="font-display mb-1 text-lg font-medium text-white">{copy.title}</h2>
                  <p className="text-[13.5px] leading-relaxed text-slate-400">{copy.desc}</p>
                </div>
              </div>

              {/* SOP Action Protocol */}
              <div className="rounded-xl border border-white/10 bg-slate-950/60 p-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`font-mono-tech rounded-md px-2 py-0.5 text-[10px] font-semibold ${
                      sop.triggered
                        ? 'bg-amber-500/20 text-amber-300'
                        : 'bg-emerald-500/15 text-emerald-300'
                    }`}
                  >
                    {sop.triggered ? 'ACTION PROTOCOL ACTIVE' : 'STANDBY PROTOCOL'}
                  </span>
                  <span className="text-[11px] text-slate-400">
                    {selectedProfile} · 24h lead vs 8-min X-ray arrival
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {sop.items.map((item) => (
                    <span key={item} className="rounded-lg bg-white/5 px-2.5 py-1 text-[11px] text-slate-300">
                      • {item}
                    </span>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-3 text-xs text-slate-400">
                <span>
                  {hasCi ? 'Uncertainty interval: ' : '2024 test calibration: '}
                  <strong className="font-medium text-slate-100">
                    {hasCi ? `${Math.round(fc.ci_low * 100)}% – ${Math.round(fc.ci_high * 100)}%` : 'ECE 3.9% (Platt)'}
                  </strong>
                </span>
                <span>
                  Compared to normal rate:{' '}
                  <strong className="font-medium text-slate-100">
                    {Number.isFinite(fc.climatology)
                      ? `${(p / Math.max(0.01, fc.climatology)).toFixed(1)}× (${Math.round(fc.climatology * 100)}%)`
                      : 'Unavailable'}
                  </strong>
                </span>
                <button
                  type="button"
                  onClick={handleExportAlert}
                  className="inline-flex items-center gap-1 rounded-lg border border-sky-400/35 bg-sky-400/10 px-2.5 py-1 text-[11px] font-medium text-sky-200 transition hover:bg-sky-400/20"
                >
                  <Download className="h-3 w-3" />
                  <span>{exportLabel}</span>
                </button>
              </div>
            </div>

            {/* Right Hero Column */}
            <div className="flex flex-col gap-4">
              {/* Sun Right Now */}
              <div className="glass-panel-interactive flex flex-col gap-3 rounded-2xl p-5">
                <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  Sun Activity Right Now
                </div>
                <div className="flex items-baseline justify-between gap-3">
                  <div className="font-display text-3xl font-medium text-white">
                    {fCls.text} <small className="ml-1 font-sans text-sm font-normal text-slate-400">{fCls.word}</small>
                  </div>
                  <div className="font-mono-tech text-right text-xs text-slate-400">
                    <div>{formatSci(cur.flux_wm2)}</div>
                    <div className="text-[11px] opacity-75">{d?.meta?.satellite || 'GOES-18'} Satellite</div>
                  </div>
                </div>

                <div className="grid grid-cols-5 gap-1">
                  {[
                    ['A', 'A · Calm'],
                    ['B', 'B · Quiet'],
                    ['C', 'C · Minor'],
                    ['M', 'M · Storm'],
                    ['X', 'X · Major']
                  ].map(([band, label]) => {
                    const isActive = fCls.letter === band;
                    const activeCls = isActive
                      ? fCls.tone === 'crit'
                        ? 'bg-rose-500/25 text-rose-300 font-semibold'
                        : fCls.tone === 'warn'
                          ? 'bg-amber-500/25 text-amber-300 font-semibold'
                          : fCls.tone === 'mid'
                            ? 'bg-sky-500/25 text-sky-300 font-semibold'
                            : 'bg-emerald-500/20 text-emerald-300 font-semibold'
                      : 'bg-white/5 text-slate-500 hover:bg-white/10 hover:text-slate-200';
                    return (
                      <div
                        key={band}
                        onMouseEnter={(e) => showTooltip(e, BAND_DETAILS[band])}
                        onMouseLeave={hideTooltip}
                        className={`font-mono-tech cursor-help rounded-md py-1.5 text-center text-[10.5px] transition ${activeCls}`}
                      >
                        {label}
                      </div>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>Plasma heating signal (6 h trend)</span>
                  <span className="font-mono-tech text-slate-200">
                    {Number.isFinite(cur.hardness_ratio) ? (
                      <>
                        {cur.hardness_ratio.toFixed(2)} ·{' '}
                        {hc === null ? (
                          'change unavailable'
                        ) : (
                          <span className={hc >= 0 ? 'text-amber-400' : 'text-emerald-400'}>
                            {hc >= 0 ? '▲ +' : '▼ '}{Number(hc).toFixed(1)}%
                          </span>
                        )}
                      </>
                    ) : isReplay ? 'Archive N/A' : 'Unavailable'}
                  </span>
                </div>
              </div>

              {/* 24-Hour Forecast Comparison */}
              <div className="glass-panel-interactive flex flex-col gap-3 rounded-2xl p-5">
                <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  24-Hour Forecast Comparison
                </div>
                <div className="space-y-2">
                  {[
                    ['fc', d?.meta?.forecast_label || 'FlareCast AI', `${pctNum}%`, `${pctNum}%`, 'bg-sky-400'],
                    ['noaa', 'NOAA Official', noaaText, Number.isFinite(bm.noaa_swpc) ? `${Math.round(bm.noaa_swpc * 100)}%` : '0%', 'bg-emerald-400/85'],
                    ['pers', 'Same-as-Today', persText, Number.isFinite(bm.persistence) ? `${Math.round(bm.persistence * 100)}%` : '0%', 'bg-slate-500']
                  ].map(([bKey, bName, bVal, bWidth, bColor]) => (
                    <div
                      key={bKey}
                      onMouseEnter={(e) => showTooltip(e, BENCH_DETAILS[bKey])}
                      onMouseLeave={hideTooltip}
                      className="grid cursor-help grid-cols-[125px_1fr_68px] items-center gap-2.5 rounded-lg px-1.5 py-1 text-xs transition hover:bg-white/5"
                    >
                      <span className="truncate text-slate-400">{bName}</span>
                      <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                        <div className={`h-full rounded-full transition-all duration-700 ${bColor}`} style={{ width: bWidth }} />
                      </div>
                      <span className="font-mono-tech text-right text-[11.5px] text-slate-100">{bVal}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          {/* MAIN WORKSPACE */}
          <div className="grid gap-4 lg:grid-cols-[1.45fr_1fr]">
            <FluxChart
              payload={d}
              chartHours={chartHours}
              onChangeHours={setChartHours}
              onTooltip={showTooltip}
              onHideTooltip={hideTooltip}
            />

            <div className="flex flex-col gap-4">
              {/* SHAP Drivers */}
              <div className="glass-panel rounded-2xl p-5">
                <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  Risk impact (log-odds)
                </div>
                <p className="mb-3 mt-1 text-xs text-slate-400">
                  {drivers.length
                    ? 'Feature impacts in log-odds space (hover any bar for telemetry).'
                    : 'Model driver breakdown is shown in FlareCast AI / Replay modes.'}
                </p>
                <div className="space-y-2">
                  {drivers.map((drv) => {
                    const isPos = drv.value >= 0;
                    const zeroPct = 34;
                    const wPct = isPos
                      ? Math.min(100 - zeroPct, (Math.abs(drv.value) / maxAbsShap) * (100 - zeroPct - 4))
                      : Math.min(zeroPct, (Math.abs(drv.value) / maxAbsShap) * (zeroPct - 4));
                    const leftPct = isPos ? zeroPct : zeroPct - wPct;
                    return (
                      <div
                        key={drv.label}
                        onMouseEnter={(e) => showTooltip(e, shapExplain(drv))}
                        onMouseLeave={hideTooltip}
                        className="grid cursor-help grid-cols-[1.35fr_92px_48px] items-center gap-2.5 rounded-lg px-1.5 py-1 text-xs transition hover:bg-white/5"
                      >
                        <span className="text-slate-200">{drv.label}</span>
                        <div className="relative h-2.5 overflow-hidden rounded bg-white/10">
                          <div className="absolute inset-y-0 left-[34%] w-px bg-white/25" />
                          <div
                            className={`absolute bottom-0.5 top-0.5 rounded-sm transition-all duration-500 ${
                              isPos ? 'bg-sky-400' : 'bg-emerald-400/80'
                            }`}
                            style={{ left: `${leftPct.toFixed(1)}%`, width: `${wPct.toFixed(1)}%` }}
                          />
                        </div>
                        <span className={`font-mono-tech text-right text-[11px] ${isPos ? 'text-sky-400' : 'text-emerald-400'}`}>
                          {drv.value >= 0 ? '+' : ''}{drv.value.toFixed(2)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Sector Impacts */}
              <div className="glass-panel rounded-2xl p-5">
                <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-slate-400">
                  Who Could Be Affected
                </div>
                <div className="space-y-1.5">
                  {sectors.map((s) => (
                    <button
                      key={s.name}
                      type="button"
                      onClick={() => setSelectedProfile(s.profile)}
                      onMouseEnter={(e) => showTooltip(e, `${s.name}\nAlert cut-off: ${s.cutoff}\nClick to view as ${s.profile} profile`)}
                      onMouseLeave={hideTooltip}
                      className="flex w-full items-start gap-2.5 rounded-xl px-2 py-1.5 text-left transition hover:bg-white/5"
                    >
                      <span
                        className="mt-1.5 h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: s.color, boxShadow: `0 0 8px ${s.color}` }}
                      />
                      <div>
                        <div className="text-[13px] font-medium text-white">{s.name}</div>
                        <div className="text-xs text-slate-400">{s.text}</div>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ═══ TAB 2: WHAT-IF LAB ═══ */}
      {activeTab === 'sim' && <WhatIfLab apiUrl={apiUrl} />}

      {/* ═══ TAB 3: ACCURACY & MODEL ═══ */}
      {activeTab === 'eval' && (
        <EvaluationView
          metrics={d?.metrics}
          metricsError={metricsError}
          onTooltip={showTooltip}
          onHideTooltip={hideTooltip}
        />
      )}

      <footer className="mt-6 flex flex-wrap justify-between gap-3 border-t border-white/10 pt-4 text-xs text-slate-500">
        <span>FlareCast · Team Flare Play (StarForge SW-2) · Click sky for shooting stars</span>
        <span>Last updated {new Date().toLocaleTimeString()}</span>
      </footer>

      {/* Floating Tooltip */}
      {tooltip.visible && (
        <div
          className="font-mono-tech pointer-events-none fixed z-[9998] max-w-[280px] whitespace-pre-line rounded-xl border border-sky-400/30 bg-[#040912]/95 px-3 py-2 text-[11px] leading-relaxed text-slate-100 shadow-2xl backdrop-blur-md"
          style={{ left: tooltip.x, top: tooltip.y }}
        >
          {tooltip.text}
        </div>
      )}

      {/* API Endpoint Modal */}
      {apiModalOpen && (
        <div className="fixed inset-0 z-[9990] grid place-items-center bg-[#020409]/80 p-5 backdrop-blur-md">
          <div className="glass-panel modal-box w-full max-w-md rounded-2xl p-6">
            <h3 className="font-display mb-1.5 text-lg font-medium text-white">Connect Custom FlareCast API</h3>
            <p className="mb-3.5 text-xs text-slate-400">
              Enter the FlareCast FastAPI base URL (e.g. <code>http://127.0.0.1:8000</code>). Uses{' '}
              <code>/health</code>, <code>/predict</code>, <code>/history</code>, <code>/metrics</code>, <code>/replays</code>, and <code>/simulate</code>.
            </p>
            <input
              type="url"
              value={apiDraft}
              onChange={(e) => setApiDraft(e.target.value)}
              placeholder="http://localhost:8000"
              className="font-mono-tech mb-4 w-full rounded-xl border border-sky-400/35 bg-slate-950/90 px-3 py-2.5 text-xs text-white focus:outline-none focus:ring-2 focus:ring-sky-400"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setApiDraft('');
                  onSaveApiUrl('');
                  setApiModalOpen(false);
                }}
                className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-slate-300 hover:text-white"
              >
                Clear
              </button>
              <button
                type="button"
                onClick={() => setApiModalOpen(false)}
                className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-slate-300 hover:text-white"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => {
                  onSaveApiUrl(apiDraft.trim());
                  setApiModalOpen(false);
                }}
                className="rounded-lg border border-sky-400/45 bg-sky-400/20 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-sky-400/30"
              >
                Save &amp; Connect
              </button>
            </div>
          </div>
        </div>
      )}
    </motion.main>
  );
}
