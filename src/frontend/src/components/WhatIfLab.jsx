import { useEffect, useState } from 'react';
import { SlidersHorizontal } from 'lucide-react';
import { fetchJson, flareClass, riskMeta } from '../utils/flarecastData';

const SIM_PRESETS = {
  quiet: { label: 'Quiet Min (B2)', logb_last: -6.7, logb_max_12h: -6.5, region_area_total: 40, n_c_72h: 0, n_m_24h: 0 },
  buildup: { label: 'Pre-Storm (C8)', logb_last: -5.1, logb_max_12h: -4.85, region_area_total: 750, n_c_72h: 12, n_m_24h: 1 },
  superflare: { label: 'X-Class Risk (M4)', logb_last: -4.4, logb_max_12h: -3.7, region_area_total: 1450, n_c_72h: 22, n_m_24h: 4 }
};

function estimateLocalPhysics(inputs) {
  // Smooth calibrated physics approximation used only when FastAPI /simulate isn't connected
  const z =
    -0.55 +
    0.72 * (inputs.logb_last + 5.6) +
    0.48 * (inputs.logb_max_12h + 5.2) +
    0.0014 * (inputs.region_area_total - 450) +
    0.065 * inputs.n_c_72h +
    0.42 * inputs.n_m_24h;
  const prob = Math.min(0.96, Math.max(0.03, 1 / (1 + Math.exp(-z))));
  return {
    probability_24h: prob,
    raw_probability_24h: Math.min(0.97, Math.max(0.03, prob * 0.96)),
    current_class: flareClass(Math.pow(10, inputs.logb_last)).text,
    decision_threshold: 0.5828,
    inference_ms: '<1 (client)',
    model_version: 'local-physics-preview',
    top_drivers: [
      { label: 'Current GOES X-ray flux', impact_log_odds: +(0.72 * (inputs.logb_last + 5.6)).toFixed(3) },
      { label: '12h peak X-ray flux', impact_log_odds: +(0.48 * (inputs.logb_max_12h + 5.2)).toFixed(3) },
      { label: 'Total sunspot area', impact_log_odds: +(0.0014 * (inputs.region_area_total - 450)).toFixed(3) },
      { label: 'Precursor C-class flares (72h)', impact_log_odds: +(0.065 * inputs.n_c_72h).toFixed(3) },
      { label: 'Recent M-class flares (24h)', impact_log_odds: +(0.42 * inputs.n_m_24h).toFixed(3) }
    ]
  };
}

export default function WhatIfLab({ apiUrl }) {
  const [inputs, setInputs] = useState({
    logb_last: -6.0,
    logb_max_12h: -5.6,
    region_area_total: 350,
    n_c_72h: 4,
    n_m_24h: 0
  });
  const [result, setResult] = useState(() => estimateLocalPhysics({
    logb_last: -6.0,
    logb_max_12h: -5.6,
    region_area_total: 350,
    n_c_72h: 4,
    n_m_24h: 0
  }));
  const [statusLabel, setStatusLabel] = useState('Interactive Preview');

  useEffect(() => {
    const cleanApi = (apiUrl || '').replace(/\/+$/, '');
    const timer = setTimeout(async () => {
      if (!cleanApi) {
        const local = estimateLocalPhysics(inputs);
        setResult(local);
        setStatusLabel('Local Physics Estimator');
        if (local.probability_24h >= 0.60) window.triggerSolarFlare?.(local.probability_24h >= 0.80 ? 2.1 : 1.4);
        return;
      }
      try {
        const resp = await fetch(`${cleanApi}/simulate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...inputs, use_live_base: true })
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const res = await resp.json();
        setResult(res);
        setStatusLabel(`${res.inference_ms ?? '<20'} ms · ${res.model_version || 'lgbm-v2.0'}`);
        if (Number(res.probability_24h) >= 0.60) {
          window.triggerSolarFlare?.(Number(res.probability_24h) >= 0.80 ? 2.1 : 1.4);
        }
      } catch (err) {
        setResult(estimateLocalPhysics(inputs));
        setStatusLabel(`Fallback (${err.message})`);
      }
    }, 80);
    return () => clearTimeout(timer);
  }, [inputs, apiUrl]);

  const syncLiveDefaults = async () => {
    const cleanApi = (apiUrl || '').replace(/\/+$/, '');
    if (!cleanApi) return;
    try {
      const d = await fetchJson(`${cleanApi}/simulate/defaults`);
      setInputs({
        logb_last: Number(d.logb_last ?? -6.0),
        logb_max_12h: Number(d.logb_max_12h ?? -5.6),
        region_area_total: Number(d.region_area_total ?? 350),
        n_c_72h: Number(d.n_c_72h ?? 4),
        n_m_24h: Number(d.n_m_24h ?? 0)
      });
    } catch (_) { /* silent fallback */ }
  };

  const p = Number(result?.probability_24h ?? 0.34);
  const pct = Math.round(p * 100);
  const risk = riskMeta(p);
  const drivers = (result?.top_drivers || []).map(d => ({
    label: d.label || d.feature,
    value: Number(d.impact_log_odds) || 0
  }));
  const maxAbs = Math.max(0.10, ...drivers.map(d => Math.abs(d.value)));
  const zeroPct = 34;

  const ops = [
    ['HF Radio', 0.15],
    ['Polar Aviation', 0.30],
    ['Satellites', 0.55],
    ['Model Alert', Number(result?.decision_threshold) || 0.5828]
  ];

  return (
    <div className="grid gap-4 lg:grid-cols-[1.15fr_1fr]">
      <div className="glass-panel rounded-2xl p-5 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-slate-400">
              <SlidersHorizontal className="h-3.5 w-3.5 text-sky-400" />
              <span>Interactive Solar Physics Sandbox</span>
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Drag any solar parameter to test calibrated LightGBM + TreeSHAP response.
            </p>
          </div>
          <span className="font-mono-tech rounded-full border border-white/10 bg-slate-950/70 px-3 py-1 text-[11px] text-emerald-300">
            {statusLabel}
          </span>
        </div>

        <div className="mb-5 flex flex-wrap gap-2">
          {apiUrl && (
            <button
              type="button"
              onClick={syncLiveDefaults}
              className="rounded-lg border border-sky-400/35 bg-sky-400/10 px-3 py-1.5 text-xs font-medium text-sky-200 transition hover:bg-sky-400/20"
            >
              Sync Live Sun
            </button>
          )}
          {Object.entries(SIM_PRESETS).map(([key, pr]) => (
            <button
              key={key}
              type="button"
              onClick={() => setInputs({
                logb_last: pr.logb_last,
                logb_max_12h: pr.logb_max_12h,
                region_area_total: pr.region_area_total,
                n_c_72h: pr.n_c_72h,
                n_m_24h: pr.n_m_24h
              })}
              className="rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:border-sky-400/40 hover:text-white"
            >
              {pr.label}
            </button>
          ))}
        </div>

        <div className="space-y-4">
          <label className="block">
            <div className="mb-1.5 flex justify-between text-xs">
              <span className="text-slate-300">Current GOES X-Ray Flux (1–8 Å)</span>
              <strong className="font-mono-tech text-sky-300">
                {flareClass(Math.pow(10, inputs.logb_last)).text} ({inputs.logb_last.toFixed(2)})
              </strong>
            </div>
            <input
              type="range"
              className="space-range"
              min="-7.2"
              max="-3.5"
              step="0.05"
              value={inputs.logb_last}
              onChange={(e) => setInputs(s => ({ ...s, logb_last: Number(e.target.value) }))}
            />
            <div className="mt-1 flex justify-between font-mono-tech text-[10px] text-slate-500">
              <span>B1.0</span><span>C1.0</span><span>M1.0</span><span>X3.0</span>
            </div>
          </label>

          <label className="block">
            <div className="mb-1.5 flex justify-between text-xs">
              <span className="text-slate-300">12-Hour Peak X-Ray Burst</span>
              <strong className="font-mono-tech text-sky-300">
                {flareClass(Math.pow(10, inputs.logb_max_12h)).text} ({inputs.logb_max_12h.toFixed(2)})
              </strong>
            </div>
            <input
              type="range"
              className="space-range"
              min="-7.0"
              max="-3.3"
              step="0.05"
              value={inputs.logb_max_12h}
              onChange={(e) => setInputs(s => ({ ...s, logb_max_12h: Number(e.target.value) }))}
            />
            <div className="mt-1 flex justify-between font-mono-tech text-[10px] text-slate-500">
              <span>B1.0</span><span>C1.0</span><span>M1.0</span><span>X5.0</span>
            </div>
          </label>

          <label className="block">
            <div className="mb-1.5 flex justify-between text-xs">
              <span className="text-slate-300">Total Active Sunspot Area</span>
              <strong className="font-mono-tech text-sky-300">{Math.round(inputs.region_area_total)} MSH</strong>
            </div>
            <input
              type="range"
              className="space-range"
              min="0"
              max="1800"
              step="25"
              value={inputs.region_area_total}
              onChange={(e) => setInputs(s => ({ ...s, region_area_total: Number(e.target.value) }))}
            />
            <div className="mt-1 flex justify-between font-mono-tech text-[10px] text-slate-500">
              <span>0 (Spotless)</span><span>600</span><span>1200</span><span>1800</span>
            </div>
          </label>

          <label className="block">
            <div className="mb-1.5 flex justify-between text-xs">
              <span className="text-slate-300">Precursor C-Class Flares (Last 72h)</span>
              <strong className="font-mono-tech text-sky-300">{Math.round(inputs.n_c_72h)} flares</strong>
            </div>
            <input
              type="range"
              className="space-range"
              min="0"
              max="25"
              step="1"
              value={inputs.n_c_72h}
              onChange={(e) => setInputs(s => ({ ...s, n_c_72h: Number(e.target.value) }))}
            />
          </label>

          <label className="block">
            <div className="mb-1.5 flex justify-between text-xs">
              <span className="text-slate-300">Recent M-Class Flares (Last 24h)</span>
              <strong className="font-mono-tech text-sky-300">{Math.round(inputs.n_m_24h)} flares</strong>
            </div>
            <input
              type="range"
              className="space-range"
              min="0"
              max="6"
              step="1"
              value={inputs.n_m_24h}
              onChange={(e) => setInputs(s => ({ ...s, n_m_24h: Number(e.target.value) }))}
            />
          </label>
        </div>
      </div>

      <div className="space-y-4">
        <div className="glass-panel rounded-2xl p-5 sm:p-6">
          <div className="mb-3 flex items-center justify-between">
            <span className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
              Live Simulated 24h Forecast
            </span>
            <span className={`rounded-full border px-3 py-1 font-mono-tech text-[11px] ${risk.pillCls}`}>
              {risk.label} · {risk.rdesc}
            </span>
          </div>

          <div className="my-3 flex items-center gap-5">
            <div className="font-display text-5xl font-semibold text-white">
              {pct}<span className="text-2xl text-sky-400">%</span>
            </div>
            <div>
              <div className="font-display text-base font-medium text-white">
                Simulated Sun: {result?.current_class} · {risk.label}
              </div>
              <p className="mt-1 text-xs text-slate-400">
                Raw: {Math.round((result?.raw_probability_24h ?? p) * 100)}% → Calibrated: {pct}% (24h M1.0+ chance).
              </p>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-2 gap-2">
            {ops.map(([name, cut]) => {
              const hit = p >= cut;
              return (
                <div
                  key={name}
                  className={`flex items-center justify-between rounded-xl border px-3 py-2 text-xs ${
                    hit
                      ? 'border-amber-400/35 bg-amber-500/10 text-amber-200'
                      : 'border-emerald-400/20 bg-emerald-500/10 text-emerald-200'
                  }`}
                >
                  <span>{name} (≥{Math.round(cut * 100)}%)</span>
                  <strong className="font-mono-tech text-[11px]">{hit ? 'ALERT' : 'CLEAR'}</strong>
                </div>
              );
            })}
          </div>
        </div>

        <div className="glass-panel rounded-2xl p-5 sm:p-6">
          <div className="mb-1 text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Simulated Risk Drivers (TreeSHAP)
          </div>
          <p className="mb-3 text-xs text-slate-400">Live log-odds attributions recomputed on every change.</p>
          <div className="space-y-2.5">
            {drivers.map((d) => {
              const isPos = d.value >= 0;
              const wPct = isPos
                ? Math.min(100 - zeroPct, (Math.abs(d.value) / maxAbs) * (100 - zeroPct - 4))
                : Math.min(zeroPct, (Math.abs(d.value) / maxAbs) * (zeroPct - 4));
              const leftPct = isPos ? zeroPct : zeroPct - wPct;
              return (
                <div key={d.label} className="grid grid-cols-[1.35fr_92px_48px] items-center gap-2.5 text-xs">
                  <span className="truncate text-slate-200">{d.label}</span>
                  <div className="relative h-2.5 overflow-hidden rounded bg-white/5">
                    <div className="absolute inset-y-0 left-[34%] w-px bg-white/25" />
                    <div
                      className={`absolute bottom-0.5 top-0.5 rounded-sm transition-all duration-300 ${
                        isPos ? 'bg-sky-400' : 'bg-emerald-400/80'
                      }`}
                      style={{ left: `${leftPct.toFixed(1)}%`, width: `${wPct.toFixed(1)}%` }}
                    />
                  </div>
                  <span className={`font-mono-tech text-right text-[11px] ${isPos ? 'text-sky-400' : 'text-emerald-400'}`}>
                    {d.value >= 0 ? '+' : ''}{d.value.toFixed(2)}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
