import { useMemo, useState } from 'react';
import { flareClass, toSuperscript } from '../utils/flarecastData';

export default function FluxChart({ payload, chartHours, onChangeHours, onTooltip, onHideTooltip }) {
  const [hoverPt, setHoverPt] = useState(null);

  const chart = useMemo(() => {
    const flux = payload?.flux;
    if (!flux?.time?.length) return null;
    const allTimes = flux.time.map(t => Date.parse(t));
    const allLong = flux.long;
    const allShort = flux.short;
    if (allTimes.length < 2) return null;

    const latestMs = allTimes[allTimes.length - 1];
    const windowStartMs = latestMs - chartHours * 3600 * 1000;
    const rawTimes = [];
    const rawLong = [];
    const rawShort = [];
    for (let i = 0; i < allTimes.length; i++) {
      if (allTimes[i] >= windowStartMs) {
        rawTimes.push(allTimes[i]);
        rawLong.push(allLong[i]);
        rawShort.push(allShort[i]);
      }
    }
    if (rawTimes.length < 2) return null;

    let times = rawTimes;
    let longVals = rawLong;
    let shortVals = rawShort;
    if (rawTimes.length > 480) {
      const step = Math.ceil(rawTimes.length / 480);
      times = [];
      longVals = [];
      shortVals = [];
      for (let i = 0; i < rawTimes.length; i += step) {
        let best = i;
        const end = Math.min(rawTimes.length, i + step);
        for (let j = i + 1; j < end; j++) {
          if (rawLong[j] > rawLong[best]) best = j;
        }
        times.push(rawTimes[best]);
        longVals.push(rawLong[best]);
        shortVals.push(rawShort[best]);
      }
      const last = rawTimes.length - 1;
      if (times[times.length - 1] !== rawTimes[last]) {
        times.push(rawTimes[last]);
        longVals.push(rawLong[last]);
        shortVals.push(rawShort[last]);
      }
    }

    const W = 820;
    const H = 320;
    const pad = { l: 54, r: 16, t: 20, b: 34 };
    const pw = W - pad.l - pad.r;
    const ph = H - pad.t - pad.b;
    const tStart = times[0];
    const tNow = times[times.length - 1];
    const tEnd = tNow + 24 * 3600 * 1000;

    const xScale = (ms) => pad.l + ((ms - tStart) / (tEnd - tStart)) * pw;
    const minLog = -8.6;
    const maxLog = -3.7;
    const yScale = (v) => {
      const lg = Math.max(minLog, Math.min(maxLog, Math.log10(Math.max(1e-9, v))));
      return pad.t + ((maxLog - lg) / (maxLog - minLog)) * ph;
    };

    let longD = '';
    let shortD = '';
    let areaD = '';
    let prevShort = false;
    for (let i = 0; i < times.length; i++) {
      const x = xScale(times[i]).toFixed(1);
      const yl = yScale(longVals[i]).toFixed(1);
      longD += i === 0 ? `M ${x} ${yl}` : ` L ${x} ${yl}`;
      if (Number.isFinite(shortVals[i]) && shortVals[i] > 0) {
        const ys = yScale(shortVals[i]).toFixed(1);
        shortD += `${prevShort ? ' L' : 'M'} ${x} ${ys}`;
        prevShort = true;
      } else {
        prevShort = false;
      }
      areaD += i === 0 ? `M ${x} ${pad.t + ph} L ${x} ${yl}` : ` L ${x} ${yl}`;
    }
    const xNow = xScale(tNow);
    const xEnd = xScale(tEnd);
    areaD += ` L ${xNow.toFixed(1)} ${pad.t + ph} Z`;

    const hourTicks = chartHours === 12
      ? [-12, -9, -6, -3, 0, 12, 24]
      : chartHours === 24
        ? [-24, -18, -12, -6, 0, 12, 24]
        : [-48, -36, -24, -12, 0, 12, 24];

    return {
      W,
      H,
      pad,
      pw,
      ph,
      tStart,
      tNow,
      tEnd,
      xNow,
      xEnd,
      times,
      longVals,
      shortVals,
      longD,
      shortD,
      areaD,
      yLast: yScale(longVals[longVals.length - 1]),
      xScale,
      yScale,
      hourTicks
    };
  }, [payload, chartHours]);

  if (!chart) {
    return (
      <div className="glass-panel rounded-2xl p-6 text-sm text-slate-400">
        Loading GOES X-ray flux history…
      </div>
    );
  }

  const pct = Math.round((payload.forecast?.probability ?? 0) * 100);
  const hasInterval = Number.isFinite(payload.forecast?.ci_low) && Number.isFinite(payload.forecast?.ci_high);
  const intervalLabel = hasInterval
    ? `± ${Math.round(((payload.forecast.ci_high - payload.forecast.ci_low) / 2) * 100)}%`
    : '';
  const noaaVal = payload.benchmark?.noaa_swpc;
  const persVal = payload.benchmark?.persistence;
  const isReplay = Boolean(payload.meta?.replay_meta);
  const noaaLabel = Number.isFinite(noaaVal) ? `${Math.round(noaaVal * 100)}%` : isReplay ? 'Archive N/A' : 'Unavailable';
  const persLabel = Number.isFinite(persVal) ? `${Math.round(persVal * 100)}%` : isReplay ? 'Archive N/A' : 'Unavailable';
  const boxX = Math.min(chart.xNow + 14, chart.W - chart.pad.r - 168);

  const thresholds = [
    { val: 1e-7, label: 'B1.0 · Quiet', color: '#475569', dash: '3 5', w: 1 },
    { val: 1e-6, label: 'C1.0 · Minor', color: '#64748b', dash: '3 5', w: 1 },
    { val: 1e-5, label: 'M1.0 · Radio Blackout Threshold', color: '#f59e0b', dash: '6 4', w: 1.5 },
    { val: 1e-4, label: 'X1.0 · Major Storm', color: '#f43f5e', dash: '4 4', w: 1.1 }
  ];

  const handleMouseMove = (e) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const svgX = ((e.clientX - rect.left) / rect.width) * chart.W;
    if (svgX < chart.pad.l || svgX > chart.xNow) {
      setHoverPt(null);
      onHideTooltip();
      return;
    }
    const targetMs = chart.tStart + ((svgX - chart.pad.l) / chart.pw) * (chart.tEnd - chart.tStart);
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < chart.times.length; i++) {
      const dist = Math.abs(chart.times[i] - targetMs);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    const hx = chart.xScale(chart.times[bestIdx]);
    const lf = chart.longVals[bestIdx];
    const sf = chart.shortVals[bestIdx];
    setHoverPt({
      x: hx,
      yLong: chart.yScale(lf),
      yShort: Number.isFinite(sf) && sf > 0 ? chart.yScale(sf) : null
    });

    const ts = new Date(chart.times[bestIdx]).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
    const shortLine = Number.isFinite(sf) && sf > 0
      ? `\nHeating band (0.5–4 Å): ${sf.toExponential(2)} W/m²\nHardness ratio: ${(sf / lf).toFixed(3)}`
      : '';
    const fc = flareClass(lf);
    onTooltip(e, `${ts}\nFlare level: ${fc.text} (${fc.word})\nMain band (1–8 Å): ${lf.toExponential(2)} W/m²${shortLine}`);
  };

  return (
    <div className="glass-panel flex flex-col rounded-2xl p-5 sm:p-6">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <h3 className="font-display text-[15.5px] font-medium text-white">
            Solar X-Rays &amp; Next 24-Hour Window
          </h3>
          <div className="inline-flex rounded-lg border border-white/10 bg-slate-950/75 p-0.5" role="group" aria-label="Chart time range">
            {[12, 24, 48].map((hrs) => (
              <button
                key={hrs}
                type="button"
                onClick={() => onChangeHours(hrs)}
                className={`font-mono-tech rounded-md px-2 py-0.5 text-[10.5px] transition ${
                  chartHours === hrs
                    ? 'bg-sky-400/20 text-sky-300'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {hrs}h
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
          <span className="inline-flex items-center gap-1.5">
            <i className="h-0.5 w-3 rounded bg-sky-400" />
            Main Band (1–8 Å)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <i className="h-0.5 w-3 rounded bg-emerald-400" />
            Heating (0.5–4 Å)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <i className="h-0.5 w-3 rounded bg-amber-400" />
            M1.0 Storm
          </span>
        </div>
      </div>

      <div className="flex-1 rounded-xl border border-white/5 bg-[#02050b]/70 p-2">
        <svg
          viewBox={`0 0 ${chart.W} ${chart.H}`}
          preserveAspectRatio="none"
          className="block h-[315px] w-full cursor-crosshair"
          onMouseMove={handleMouseMove}
          onMouseLeave={() => {
            setHoverPt(null);
            onHideTooltip();
          }}
        >
          <defs>
            <linearGradient id="reactWinGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.12" />
              <stop offset="100%" stopColor="#10b981" stopOpacity="0.02" />
            </linearGradient>
            <linearGradient id="reactTraceFill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#38bdf8" stopOpacity="0" />
            </linearGradient>
          </defs>

          <rect
            x={chart.xNow}
            y={chart.pad.t}
            width={Math.max(0, chart.xEnd - chart.xNow)}
            height={chart.ph}
            fill="url(#reactWinGrad)"
          />

          {thresholds.map((th) => {
            const y = chart.yScale(th.val);
            return (
              <g key={th.label}>
                <line
                  x1={chart.pad.l}
                  y1={y}
                  x2={chart.W - chart.pad.r}
                  y2={y}
                  stroke={th.color}
                  strokeWidth={th.w}
                  strokeDasharray={th.dash}
                  opacity="0.72"
                />
                <rect
                  x={chart.pad.l + 4}
                  y={y - 16}
                  width={th.label.length * 5.8 + 10}
                  height={14}
                  rx={4}
                  fill="rgba(2, 5, 11, 0.78)"
                />
                <text x={chart.pad.l + 9} y={y - 5.5} fill={th.color} fontSize="10.5" fontFamily="Inter, sans-serif">
                  {th.label}
                </text>
              </g>
            );
          })}

          {[-8, -7, -6, -5, -4].map((exp) => {
            const y = chart.yScale(Math.pow(10, exp));
            return (
              <text
                key={exp}
                x={chart.pad.l - 8}
                y={y + 3}
                textAnchor="end"
                fill="#64748b"
                fontSize="10"
                fontFamily="JetBrains Mono, monospace"
              >
                10{toSuperscript(exp)}
              </text>
            );
          })}

          {chart.hourTicks.map((h) => {
            const ms = chart.tNow + h * 3600 * 1000;
            if (ms < chart.tStart - 1800000) return null;
            const x = chart.xScale(ms);
            const lbl = h === 0 ? 'NOW' : h > 0 ? `+${h}h` : `${h}h`;
            return (
              <g key={h}>
                <line x1={x} y1={chart.pad.t} x2={x} y2={chart.pad.t + chart.ph} stroke="rgba(255,255,255,0.06)" />
                <text
                  x={x}
                  y={chart.H - 11}
                  textAnchor="middle"
                  fill={h === 0 ? '#f1f5f9' : '#64748b'}
                  fontSize="10"
                  fontFamily="JetBrains Mono, monospace"
                >
                  {lbl}
                </text>
              </g>
            );
          })}

          <path d={chart.areaD} fill="url(#reactTraceFill)" />
          {chart.shortD && (
            <path d={chart.shortD} fill="none" stroke="#10b981" strokeWidth="1.4" strokeLinejoin="round" opacity="0.86" />
          )}
          <path d={chart.longD} fill="none" stroke="#38bdf8" strokeWidth="2.1" strokeLinejoin="round" />

          <line
            x1={chart.xNow}
            y1={chart.pad.t}
            x2={chart.xNow}
            y2={chart.pad.t + chart.ph}
            stroke="rgba(241,245,249,0.72)"
            strokeWidth="1.2"
            strokeDasharray="3 3"
          />
          <circle cx={chart.xNow} cy={chart.yLast} r="4.5" fill="#38bdf8" stroke="#f1f5f9" strokeWidth="1.5" />

          <g>
            <rect
              x={boxX}
              y={chart.pad.t + 16}
              width="158"
              height="84"
              rx="10"
              fill="rgba(4,9,18,0.88)"
              stroke="rgba(255,255,255,0.14)"
            />
            <text x={boxX + 12} y={chart.pad.t + 35} fill="#38bdf8" fontSize="10" fontWeight="600" fontFamily="JetBrains Mono, monospace">
              NEXT 24 HOURS
            </text>
            <text x={boxX + 12} y={chart.pad.t + 54} fill="#f1f5f9" fontSize="11.5" fontFamily="Inter, sans-serif">
              {payload.meta?.forecast_label || 'FlareCast'}: {pct}% {intervalLabel}
            </text>
            <text x={boxX + 12} y={chart.pad.t + 70} fill="#94a3b8" fontSize="11.5" fontFamily="Inter, sans-serif">
              NOAA: {noaaLabel}
            </text>
            <text x={boxX + 12} y={chart.pad.t + 86} fill="#64748b" fontSize="11.5" fontFamily="Inter, sans-serif">
              Same-as-Today: {persLabel}
            </text>
          </g>

          {hoverPt && (
            <g>
              <line
                x1={hoverPt.x}
                y1={chart.pad.t}
                x2={hoverPt.x}
                y2={chart.pad.t + chart.ph}
                stroke="#38bdf8"
                strokeWidth="1"
                strokeDasharray="2 2"
                opacity="0.85"
              />
              <circle cx={hoverPt.x} cy={hoverPt.yLong} r="4.5" fill="#38bdf8" stroke="#f8fafc" strokeWidth="1.6" />
              {hoverPt.yShort !== null && (
                <circle cx={hoverPt.x} cy={hoverPt.yShort} r="3.5" fill="#10b981" stroke="#f8fafc" strokeWidth="1.2" />
              )}
            </g>
          )}
        </svg>
      </div>
    </div>
  );
}
