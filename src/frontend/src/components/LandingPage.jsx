import { motion } from 'framer-motion';
import {
  ArrowRight,
  Flame,
  Plane,
  Radio,
  Satellite,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  Zap
} from 'lucide-react';
import { flareClass, formatSci, riskMeta } from '../utils/flarecastData';

const container = {
  hidden: { opacity: 0 },
  show: {
    opacity: 1,
    transition: { staggerChildren: 0.08 }
  }
};

const fadeUp = {
  hidden: { opacity: 0, y: 18 },
  show: { opacity: 1, y: 0, transition: { duration: 0.45, ease: [0.22, 1, 0.36, 1] } }
};

export default function LandingPage({
  payload,
  sourceLabel,
  onEnterDashboard,
  onLaunchReplay,
  onSelectSectorProfile
}) {
  const prob = payload?.forecast?.probability ?? 0.34;
  const pct = Math.round(prob * 100);
  const flux = payload?.current?.flux_wm2 ?? 3.0e-6;
  const cls = flareClass(flux);
  const risk = riskMeta(prob);
  const circ = 276.46; // 2 * PI * 44

  const sectors = [
    {
      icon: Radio,
      name: 'HF Radio',
      cutoff: '≥15%',
      profile: 'HF Radio',
      desc: 'Early sunlit D-layer blackout alerts before high-frequency bands fade.',
      color: 'text-sky-400'
    },
    {
      icon: Plane,
      name: 'Polar Aviation',
      cutoff: '≥30%',
      profile: 'Polar Aviation',
      desc: '24-hour lead time to prepare SATCOM fallback or reroute polar tracks.',
      color: 'text-emerald-400'
    },
    {
      icon: Satellite,
      name: 'LEO Satellites',
      cutoff: '≥55%',
      profile: 'Satellite Ops',
      desc: 'Protects star-trackers and defers delicate maneuvers during high X-ray storms.',
      color: 'text-amber-400'
    },
    {
      icon: Zap,
      name: 'Power & GNSS',
      cutoff: '≥50%',
      profile: 'General',
      desc: 'Tracks extreme flare precursors that precede Earth-directed CMEs.',
      color: 'text-rose-400'
    }
  ];

  return (
    <motion.div
      variants={container}
      initial="hidden"
      animate="show"
      exit={{ opacity: 0, y: -12, transition: { duration: 0.25 } }}
      className="relative z-10 mx-auto max-w-6xl px-5 pb-16 pt-6 sm:px-8"
    >
      {/* ── TOP NAV BAR ── */}
      <motion.header
        variants={fadeUp}
        className="mb-10 flex flex-wrap items-center justify-between gap-4"
      >
        <div className="flex items-center gap-3">
          <div className="grid h-9 w-9 place-items-center rounded-xl border border-sky-400/35 bg-sky-400/10 shadow-[0_0_20px_rgba(56,189,248,0.2)]">
            <Sparkles className="h-4 w-4 text-sky-400" />
          </div>
          <div>
            <div className="font-display text-lg font-semibold tracking-wider text-slate-100">
              FLARE<span className="font-normal text-sky-400">CAST</span>
            </div>
            <div className="font-mono-tech text-[10px] uppercase tracking-widest text-slate-400">
              StarForge SW-2 · Team Flare Play
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="glass-panel flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs text-slate-300">
            <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400 shadow-[0_0_8px_#10b981]" />
            <span className="font-mono-tech text-[11px]">
              {payload?.meta?.satellite || 'GOES-18'} · {cls.text} · {sourceLabel}
            </span>
          </div>

          <button
            type="button"
            onClick={() => onEnterDashboard('eval')}
            className="rounded-xl border border-white/10 bg-slate-950/60 px-3.5 py-2 text-xs font-medium text-slate-300 transition hover:border-sky-400/40 hover:text-white"
          >
            2024 Benchmarks
          </button>

          <button
            type="button"
            onClick={() => onEnterDashboard('live')}
            className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/45 bg-sky-400/15 px-4 py-2 text-xs font-semibold text-sky-100 shadow-[0_0_24px_rgba(56,189,248,0.2)] transition hover:bg-sky-400/25"
          >
            Open Live Console
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </motion.header>

      {/* ── HERO STAGE (SOLAR LIMB GLOWING BEHIND LEFT + GLASS LIVE PREVIEW ON RIGHT) ── */}
      <div className="mb-14 grid items-center gap-8 lg:grid-cols-[1.25fr_0.95fr]">
        <motion.div variants={fadeUp} className="space-y-6">
          <div className="inline-flex items-center gap-2 rounded-full border border-emerald-400/25 bg-emerald-500/10 px-3.5 py-1 text-xs font-medium text-emerald-300">
            <span>24-Hour Lead Time vs. 8-Minute Light-Speed Impact</span>
          </div>

          <h1 className="font-display text-4xl font-semibold leading-[1.08] tracking-tight text-white sm:text-5xl lg:text-[54px]">
            Predict Solar Flares{' '}
            <span className="bg-gradient-to-r from-sky-300 via-sky-400 to-emerald-300 bg-clip-text text-transparent">
              Before They Hit Earth.
            </span>
          </h1>

          <p className="max-w-xl text-base leading-relaxed text-slate-200/95 drop-shadow-[0_2px_14px_rgba(2,4,9,0.98)]">
            Forecasters don&apos;t need a yes/no guess—they need calibrated probabilities they can trust.
            FlareCast fuses live NASA/NOAA GOES-18 dual-band X-rays with leak-free LightGBM and
            TreeSHAP explanations to forecast <strong className="text-white">M1.0+ storms 24 hours ahead</strong>.
          </p>

          <div className="flex flex-wrap items-center gap-3.5 pt-1">
            <button
              type="button"
              onClick={() => onEnterDashboard('live')}
              className="group inline-flex items-center gap-2.5 rounded-2xl border border-sky-400/50 bg-gradient-to-r from-sky-500/25 to-blue-600/25 px-6 py-3.5 text-sm font-semibold text-white shadow-[0_14px_34px_-10px_rgba(56,189,248,0.45)] transition hover:border-sky-300 hover:from-sky-500/35 hover:to-blue-600/35"
            >
              <span>Launch Live Dashboard</span>
              <ArrowRight className="h-4 w-4 transition-transform group-hover:translate-x-1" />
            </button>

            <button
              type="button"
              onClick={() => onLaunchReplay('oct_2024_x9_superflare')}
              className="inline-flex items-center gap-2 rounded-2xl border border-white/15 bg-slate-900/65 px-5 py-3.5 text-sm font-medium text-slate-200 backdrop-blur-md transition hover:border-amber-400/45 hover:text-amber-200"
            >
              <Flame className="h-4 w-4 text-amber-400" />
              <span>Replay Oct 2024 X9.0 Storm</span>
            </button>

            <button
              type="button"
              onClick={() => {
                window.triggerSolarFlare?.(2.1);
                window.triggerShootingStar?.();
              }}
              className="inline-flex items-center gap-2 rounded-2xl border border-white/15 bg-slate-950/75 px-4 py-3.5 text-xs font-medium text-slate-200 backdrop-blur-md transition hover:border-amber-400/45 hover:text-white"
            >
              <Sparkles className="h-3.5 w-3.5 text-amber-300" />
              <span>Ignite Solar Flare</span>
            </button>
          </div>

          <p className="font-mono-tech inline-block rounded-lg bg-slate-950/65 px-2.5 py-1 text-[11px] text-slate-300 backdrop-blur-sm">
            Interactive cosmos: click anywhere on the Sun limb to erupt magnetic plasma arcs, or click empty sky for shooting stars.
          </p>
        </motion.div>

        {/* RIGHT: LIVE TELEMETRY SNAPSHOT CARD */}
        <motion.div
          variants={fadeUp}
          onClick={() => onEnterDashboard('live')}
          data-cursor="interactive"
          className="glass-panel-interactive cursor-pointer rounded-3xl p-6 sm:p-7"
        >
          <div className="mb-5 flex items-center justify-between">
            <span className="font-mono-tech text-[11px] uppercase tracking-widest text-slate-400">
              Live Sun Snapshot
            </span>
            <span className={`rounded-full border px-3 py-1 font-mono-tech text-[11px] font-medium ${risk.pillCls}`}>
              {risk.label} · {risk.rdesc}
            </span>
          </div>

          <div className="mb-6 flex items-center gap-6">
            <div className="relative grid h-28 w-28 shrink-0 place-items-center">
              <svg className="absolute inset-0 h-28 w-28 -rotate-90" viewBox="0 0 104 104">
                <circle cx="52" cy="52" r="44" fill="none" stroke="rgba(255,255,255,0.08)" strokeWidth="7" />
                <circle
                  cx="52"
                  cy="52"
                  r="44"
                  fill="none"
                  stroke={risk.color}
                  strokeWidth="7"
                  strokeLinecap="round"
                  strokeDasharray={circ}
                  strokeDashoffset={circ * (1 - prob)}
                  className="transition-all duration-700"
                />
              </svg>
              <div className="relative z-10 text-center">
                <div className="font-display text-3xl font-semibold text-white">
                  {pct}
                  <span className="text-base text-sky-400">%</span>
                </div>
                <div className="font-mono-tech text-[9px] uppercase tracking-wider text-slate-400">
                  24h M1.0+
                </div>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs text-slate-400">Current GOES X-Ray Flux</div>
              <div className="font-display text-3xl font-medium text-white">
                {cls.text}{' '}
                <span className="text-sm font-normal text-slate-400">({cls.word})</span>
              </div>
              <div className="font-mono-tech text-xs text-sky-300/90">{formatSci(flux)}</div>
            </div>
          </div>

          {/* Held-out 2024 Validation Badges */}
          <div className="grid grid-cols-3 gap-2.5 border-t border-white/10 pt-4 text-center">
            <div className="rounded-xl bg-slate-950/55 px-2.5 py-2.5">
              <div className="font-display text-lg font-semibold text-sky-300">+21.6%</div>
              <div className="text-[11px] text-slate-400">BSS vs Baseline</div>
            </div>
            <div className="rounded-xl bg-slate-950/55 px-2.5 py-2.5">
              <div className="font-display text-lg font-semibold text-emerald-300">0.039</div>
              <div className="text-[11px] text-slate-400">Calibration ECE</div>
            </div>
            <div className="rounded-xl bg-slate-950/55 px-2.5 py-2.5">
              <div className="font-display text-lg font-semibold text-white">0.789</div>
              <div className="text-[11px] text-slate-400">Test ROC-AUC</div>
            </div>
          </div>
        </motion.div>
      </div>

      {/* ── 3 HACKATHON OUTCOME PILLARS ── */}
      <motion.div variants={fadeUp} className="mb-10 grid gap-4 md:grid-cols-3">
        <div className="glass-panel-interactive rounded-2xl p-5">
          <div className="mb-3 flex items-center gap-2.5 text-sky-300">
            <ShieldCheck className="h-4 w-4" />
            <span className="font-mono-tech text-xs uppercase tracking-wider">1 · Leak-Free Data</span>
          </div>
          <h3 className="font-display mb-1.5 text-base font-medium text-white">
            Strict Chronological Split
          </h3>
          <p className="text-xs leading-relaxed text-slate-400">
            52,355 training hours (2018–2023) separated by a 24h embargo from 8,737 unseen 2024 hours,
            with Machol et al. (2020) 0.7× GOES-R scaling harmonized.
          </p>
        </div>

        <div className="glass-panel-interactive rounded-2xl p-5">
          <div className="mb-3 flex items-center gap-2.5 text-emerald-300">
            <TrendingUp className="h-4 w-4" />
            <span className="font-mono-tech text-xs uppercase tracking-wider">2 · Proven Calibration</span>
          </div>
          <h3 className="font-display mb-1.5 text-base font-medium text-white">
            Beats Persistence &amp; Climatology
          </h3>
          <p className="text-xs leading-relaxed text-slate-400">
            Unweighted log-loss + Platt calibration avoids SMOTE odds distortion, reaching Brier{' '}
            <strong className="text-slate-200">0.162</strong> vs <strong className="text-slate-200">0.207</strong> persistence.
          </p>
        </div>

        <div className="glass-panel-interactive rounded-2xl p-5">
          <div className="mb-3 flex items-center gap-2.5 text-amber-300">
            <Sparkles className="h-4 w-4" />
            <span className="font-mono-tech text-xs uppercase tracking-wider">3 · Live Explainable AI</span>
          </div>
          <h3 className="font-display mb-1.5 text-base font-medium text-white">
            TreeSHAP + What-If Physics Lab
          </h3>
          <p className="text-xs leading-relaxed text-slate-400">
            Every forecast explains which X-ray bursts, sunspot areas, or plasma heating spikes
            moved the odds—plus an interactive slider lab &amp; SQLite offline cache.
          </p>
        </div>
      </motion.div>

      {/* ── INTERACTIVE SECTOR ENTRY CARDS ── */}
      <motion.div variants={fadeUp}>
        <div className="mb-3 flex items-center justify-between">
          <span className="font-mono-tech text-[11px] uppercase tracking-widest text-slate-400">
            Choose Your Operations Profile
          </span>
          <span className="text-xs text-slate-500">Click any sector to open tailored alert thresholds</span>
        </div>
        <div className="grid gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
          {sectors.map((s) => {
            const Icon = s.icon;
            return (
              <button
                key={s.name}
                type="button"
                onClick={() => onSelectSectorProfile(s.profile)}
                className="glass-panel-interactive rounded-2xl p-4 text-left"
              >
                <div className="mb-2 flex items-center justify-between">
                  <Icon className={`h-4 w-4 ${s.color}`} />
                  <span className="font-mono-tech rounded-md bg-white/5 px-2 py-0.5 text-[10.5px] text-slate-300">
                    Alert {s.cutoff}
                  </span>
                </div>
                <div className="font-display text-sm font-medium text-white">{s.name}</div>
                <div className="mt-1 text-xs leading-relaxed text-slate-400">{s.desc}</div>
              </button>
            );
          })}
        </div>
      </motion.div>
    </motion.div>
  );
}
