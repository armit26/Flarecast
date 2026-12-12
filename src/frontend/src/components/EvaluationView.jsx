import { useMemo, useState } from 'react';

export default function EvaluationView({ metrics, metricsError, onTooltip, onHideTooltip }) {
  const [cut, setCut] = useState(0.58);

  const explorer = useMemo(() => {
    const rel = metrics?.reliability;
    if (!rel) return null;
    let tp = 0;
    let fp = 0;
    let fn = 0;
    let tn = 0;
    let total = 0;
    for (let i = 0; i < rel.bin_center.length; i++) {
      const n = Number(rel.count[i]) || 0;
      const pos = n * (Number(rel.observed[i]) || 0);
      const neg = n - pos;
      total += n;
      if (rel.bin_center[i] >= cut) {
        tp += pos;
        fp += neg;
      } else {
        fn += pos;
        tn += neg;
      }
    }
    const pod = tp + fn > 0 ? tp / (tp + fn) : 0;
    const pofd = fp + tn > 0 ? fp / (fp + tn) : 0;
    const tss = pod - pofd;
    const alertPct = total > 0 ? ((tp + fp) / total) * 100 : 0;
    const baseRate = total > 0 ? (tp + fn) / total : 0.14;
    const expModel = (cut * (tp + fp)) / Math.max(1, total) + fn / Math.max(1, total);
    const expClim = Math.min(cut, baseRate);
    const expPerf = cut * baseRate;
    const econVal = expClim > expPerf ? Math.max(0, (expClim - expModel) / (expClim - expPerf)) : 0;
    return { pod, pofd, tss, alertPct, baseRate, econVal };
  }, [metrics, cut]);

  const formatMetric = (value, interval) => {
    if (!Number.isFinite(value)) return '—';
    const score = value.toFixed(3);
    return Array.isArray(interval) && interval.length === 2
      ? `${score} [${interval[0].toFixed(3)}, ${interval[1].toFixed(3)}]`
      : score;
  };

  const rel = metrics?.reliability;
  const W = 500;
  const H = 280;
  const pad = { l: 48, r: 18, t: 16, b: 36 };
  const pw = W - pad.l - pad.r;
  const ph = H - pad.t - pad.b;
  const xScale = (v) => pad.l + v * pw;
  const yScale = (v) => pad.t + (1 - v) * ph;

  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
        {/* Scorecard Table */}
        <div className="glass-panel rounded-2xl p-5 sm:p-6">
          <div className="mb-1 text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Model Scorecard (Unseen Test Days)
          </div>
          <p className="mb-3 text-xs text-slate-400">
            {metrics?.note || metricsError || 'Walk-forward evaluation'}
          </p>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b border-white/10 font-mono-tech text-[10.5px] uppercase tracking-wider text-slate-500">
                  <th className="px-2.5 py-2.5">Model</th>
                  <th className="px-2.5 py-2.5">Brier (↓)</th>
                  <th className="px-2.5 py-2.5">BSS vs. Persistence</th>
                  <th className="px-2.5 py-2.5">True Skill (TSS)</th>
                </tr>
              </thead>
              <tbody>
                {(metrics?.table || []).map((row) => {
                  const winner = row.model.includes('FlareCast');
                  return (
                    <tr
                      key={row.model}
                      className={`border-b border-white/5 font-mono-tech text-xs ${
                        winner ? 'bg-sky-400/10 font-semibold text-sky-300' : 'text-slate-400'
                      }`}
                    >
                      <td className={`px-2.5 py-2.5 font-sans text-[13px] ${winner ? 'text-sky-200' : 'text-slate-100'}`}>
                        {row.model}
                      </td>
                      <td className="px-2.5 py-2.5">{formatMetric(row.brier, row.brier_ci)}</td>
                      <td className="px-2.5 py-2.5">{formatMetric(row.bss, row.bss_ci)}</td>
                      <td className="px-2.5 py-2.5">{formatMetric(row.tss, row.tss_ci)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* Reliability Diagram */}
        <div className="glass-panel rounded-2xl p-5 sm:p-6">
          <div className="mb-2 text-[11px] font-medium uppercase tracking-wider text-slate-400">
            Can You Trust the Percentages? (Reliability)
          </div>
          <div className="rounded-xl border border-white/5 bg-[#02050b]/70 p-2">
            <svg viewBox={`0 0 ${W} ${H}`} className="block h-[270px] w-full">
              {[0, 0.25, 0.5, 0.75, 1].map((t) => (
                <g key={t}>
                  <line x1={pad.l} y1={yScale(t)} x2={W - pad.r} y2={yScale(t)} stroke="rgba(255,255,255,0.08)" />
                  <line x1={xScale(t)} y1={pad.t} x2={xScale(t)} y2={pad.t + ph} stroke="rgba(255,255,255,0.08)" />
                  <text x={pad.l - 7} y={yScale(t) + 3} textAnchor="end" fill="#64748b" fontSize="9.5" fontFamily="JetBrains Mono, monospace">
                    {Math.round(t * 100)}%
                  </text>
                  <text x={xScale(t)} y={H - 13} textAnchor="middle" fill="#64748b" fontSize="9.5" fontFamily="JetBrains Mono, monospace">
                    {Math.round(t * 100)}%
                  </text>
                </g>
              ))}
              <line x1={xScale(0)} y1={yScale(0)} x2={xScale(1)} y2={yScale(1)} stroke="#64748b" strokeDasharray="5 5" strokeWidth="1.3" />
              {rel?.bin_center?.length > 0 && (
                <>
                  {rel.bin_center.map((bx, i) => (
                    <line
                      key={`ci-${bx}`}
                      x1={xScale(bx)}
                      y1={yScale(rel.ci_high[i])}
                      x2={xScale(bx)}
                      y2={yScale(rel.ci_low[i])}
                      stroke="#10b981"
                      strokeWidth="1.6"
                      opacity="0.85"
                    />
                  ))}
                  <path
                    d={rel.bin_center.map((bx, i) => `${i === 0 ? 'M' : 'L'} ${xScale(bx).toFixed(1)} ${yScale(rel.observed[i]).toFixed(1)}`).join(' ')}
                    fill="none"
                    stroke="#38bdf8"
                    strokeWidth="2.2"
                  />
                  {rel.bin_center.map((bx, i) => (
                    <circle
                      key={`dot-${bx}`}
                      cx={xScale(bx)}
                      cy={yScale(rel.observed[i])}
                      r="4.5"
                      fill="#38bdf8"
                      stroke="#020409"
                      strokeWidth="1.5"
                      className="cursor-pointer"
                      onMouseEnter={(e) =>
                        onTooltip(
                          e,
                          `Predicted bin: ${Math.round(bx * 100)}%\nObserved: ${Math.round(rel.observed[i] * 100)}%\n95% CI: ${Math.round(rel.ci_low[i] * 100)}%–${Math.round(rel.ci_high[i] * 100)}%\nForecasts: ${rel.count[i].toLocaleString()}`
                        )
                      }
                      onMouseLeave={onHideTooltip}
                    />
                  ))}
                </>
              )}
            </svg>
          </div>
        </div>
      </div>

      {/* Threshold & Cost-Loss Explorer */}
      {explorer && (
        <div className="glass-panel rounded-2xl p-5 sm:p-6">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
                Interactive Operator Threshold &amp; Cost-Loss Explorer (2024 Held-Out Data)
              </div>
              <p className="mt-1 text-xs text-slate-400">
                Drag the alert cut-off to see why different industries need calibrated probabilities—not one binary alarm.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {[
                ['HF Radio (15%)', 0.15],
                ['Polar Aviation (30%)', 0.30],
                ['Satellites (55%)', 0.55],
                ['Peak TSS (58%)', 0.58]
              ].map(([lbl, val]) => (
                <button
                  key={lbl}
                  type="button"
                  onClick={() => setCut(val)}
                  className={`rounded-lg border px-2.5 py-1 text-xs transition ${
                    Math.abs(cut - val) < 0.005
                      ? 'border-sky-400/45 bg-sky-400/15 text-sky-200'
                      : 'border-white/10 bg-white/5 text-slate-300 hover:text-white'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div className="mb-4 flex items-center gap-4 text-xs">
            <span className="shrink-0 text-slate-300">Alert Cut-Off Threshold:</span>
            <input
              type="range"
              className="space-range"
              min="0.10"
              max="0.85"
              step="0.01"
              value={cut}
              onChange={(e) => setCut(Number(e.target.value))}
            />
            <strong className="font-mono-tech w-11 text-right text-sky-300">{Math.round(cut * 100)}%</strong>
          </div>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-white/5 bg-slate-950/60 p-3">
              <div className="text-[11px] text-slate-400">Storms Caught (Hit Rate)</div>
              <div className="font-display mt-1 text-xl font-semibold text-white">{(explorer.pod * 100).toFixed(1)}%</div>
            </div>
            <div className="rounded-xl border border-white/5 bg-slate-950/60 p-3">
              <div className="text-[11px] text-slate-400">False Alarm Rate</div>
              <div className="font-display mt-1 text-xl font-semibold text-white">{(explorer.pofd * 100).toFixed(1)}%</div>
            </div>
            <div className="rounded-xl border border-white/5 bg-slate-950/60 p-3">
              <div className="text-[11px] text-slate-400">True Skill (TSS)</div>
              <div className="font-display mt-1 text-xl font-semibold text-sky-400">
                {explorer.tss >= 0 ? '+' : ''}{explorer.tss.toFixed(3)}
              </div>
            </div>
            <div className="rounded-xl border border-white/5 bg-slate-950/60 p-3">
              <div className="text-[11px] text-slate-400">Cost-Loss Value (C/L={Math.round(cut * 100)}%)</div>
              <div className="font-display mt-1 text-xl font-semibold text-emerald-400">
                +{(explorer.econVal * 100).toFixed(1)}%
              </div>
            </div>
          </div>

          <p className="mt-3 text-xs text-slate-400">
            During 2024 Solar Maximum ({Math.round(explorer.baseRate * 100)}% M1.0+ base rate), a {Math.round(cut * 100)}% cut-off alerts{' '}
            {explorer.alertPct.toFixed(1)}% of hours, catches {(explorer.pod * 100).toFixed(0)}% of storms, and trims decision loss by{' '}
            {(explorer.econVal * 100).toFixed(0)}% vs. climatology.
          </p>
        </div>
      )}

      {/* 3 Methodology Cards */}
      <div className="grid gap-4 md:grid-cols-3">
        <div className="glass-panel rounded-2xl p-5">
          <h4 className="font-display mb-1.5 text-sm font-medium text-sky-400">1 · Strict Time Order (No Leakage)</h4>
          <p className="text-xs leading-relaxed text-slate-400">
            Split chronologically into Train → Validate → Test with a 24h+ purge gap and Machol et al. (2020) 0.7× GOES-R scaling harmonization.
          </p>
        </div>
        <div className="glass-panel rounded-2xl p-5">
          <h4 className="font-display mb-1.5 text-sm font-medium text-sky-400">2 · Rare Flares Without Fake Data</h4>
          <p className="text-xs leading-relaxed text-slate-400">
            Trained with unweighted log-loss (no SMOTE oversampling) and Platt logit calibration so predicted probabilities reflect real-world odds.
          </p>
        </div>
        <div className="glass-panel rounded-2xl p-5">
          <h4 className="font-display mb-1.5 text-sm font-medium text-sky-400">3 · Live Public Satellite Feeds</h4>
          <p className="text-xs leading-relaxed text-slate-400">
            Streams free public NOAA SWPC GOES-18 1-minute X-ray JSON and official forecasts with transparent per-forecast SHAP explanations.
          </p>
        </div>
      </div>
    </div>
  );
}
