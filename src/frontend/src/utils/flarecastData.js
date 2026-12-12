export const NOAA_BASE = 'https://services.swpc.noaa.gov';
export const STORAGE_API_KEY = 'flarecast_api_url';

export const PROFILES = {
  General: 0.50,
  'HF Radio': 0.15,
  'Polar Aviation': 0.30,
  'Satellite Ops': 0.55
};

export function toSuperscript(num) {
  const map = { '-': '⁻', '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' };
  return String(num).split('').map(c => map[c] || c).join('');
}

export function formatSci(val) {
  if (!Number.isFinite(val) || val <= 0) return '— W/m²';
  const exp = Math.floor(Math.log10(val));
  const mant = val / Math.pow(10, exp);
  return `${mant.toFixed(1)} × 10${toSuperscript(exp)} W/m²`;
}

export function flareClass(flux) {
  const bands = [
    ['X', 1e-4, 'Major Storm', 'crit'],
    ['M', 1e-5, 'Storm', 'warn'],
    ['C', 1e-6, 'Minor', 'mid'],
    ['B', 1e-7, 'Quiet', 'low']
  ];
  for (const [letter, base, word, tone] of bands) {
    if (flux >= base) return { letter, text: `${letter}${(flux / base).toFixed(1)}`, word, tone };
  }
  return { letter: 'A', text: `A${(flux / 1e-8).toFixed(1)}`, word: 'Calm', tone: 'low' };
}

export function riskMeta(p) {
  if (p < 0.15) return { label: 'Low Risk', key: 'low', rdesc: 'R0 · Nominal', color: '#10b981', pillCls: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30' };
  if (p < 0.40) return { label: 'Moderate Risk', key: 'moderate', rdesc: 'R1–R2 Watch', color: '#38bdf8', pillCls: 'bg-sky-500/15 text-sky-400 border-sky-500/30' };
  if (p < 0.70) return { label: 'High Risk', key: 'high', rdesc: 'R2–R3 Watch', color: '#f59e0b', pillCls: 'bg-amber-500/15 text-amber-400 border-amber-500/30' };
  return { label: 'Severe Risk', key: 'severe', rdesc: 'R3+ Alert', color: '#f43f5e', pillCls: 'bg-rose-500/20 text-rose-400 border-rose-500/35' };
}

export function buildVerdictCopy(p, profile, cutoff, replayMeta) {
  const cutPct = `${Math.round(cutoff * 100)}%`;
  if (replayMeta) {
    const outcome = replayMeta.actual_m_flare_next_24h === 1
      ? 'Verified Outcome: M/X flare DID occur within 24h.'
      : 'Verified Outcome: No M/X flare occurred within 24h.';
    return {
      title: replayMeta.name,
      desc: `${replayMeta.description} ${outcome}`
    };
  }
  if (profile === 'General') {
    if (p < 0.25) return { title: 'Calm space weather ahead', desc: 'Everyday GPS, cell networks, and power grids are safe. Minor high-latitude radio fades are unlikely.' };
    if (p < 0.55) return { title: 'Moderate solar activity expected', desc: 'Normal daily technology is safe; shortwave radio users or polar flights may see brief interference.' };
    return { title: 'Elevated solar storm potential', desc: 'Strong flares are likely in the next 24 h. Expect radio blackouts on the sunlit Earth and possible aurora activity.' };
  }
  if (p >= cutoff) {
    return {
      title: `Action advised for ${profile}`,
      desc: `Forecast exceeds your ${cutPct} alert threshold. Prepare backup communications or protective operational procedures.`
    };
  }
  return {
    title: `Routine watch for ${profile}`,
    desc: `Current probability is below your ${cutPct} alert cut-off. No operational action needed right now—keep monitoring.`
  };
}

export function getSectorStatuses(p) {
  const pick = (low, high, ok, watch, act) => {
    if (p >= high) return { color: '#f43f5e', level: 'alert', text: act };
    if (p >= low) return { color: '#f59e0b', level: 'watch', text: watch };
    return { color: '#10b981', level: 'ok', text: ok };
  };
  return [
    { name: 'HF Radio', profile: 'HF Radio', cutoff: '15%', ...pick(0.15, 0.50, 'Clear propagation on sunlit paths.', 'Brief high-frequency fades possible.', 'Blackouts likely; use backup frequencies.') },
    { name: 'Polar Aviation', profile: 'Polar Aviation', cutoff: '30%', ...pick(0.30, 0.60, 'Normal polar flight routes.', 'Prepare satellite backup for polar routes.', 'Consider rerouting polar flights.') },
    { name: 'Satellites', profile: 'Satellite Ops', cutoff: '55%', ...pick(0.55, 0.80, 'Normal spacecraft operations.', 'Minor drag & signal noise possible.', 'Consider safe mode for sensitive craft.') },
    { name: 'Power Grids & Everyday', profile: 'General', cutoff: '50%', ...pick(0.60, 0.85, 'No impact on grids or phones.', 'Low risk; watch follow-on CME alerts.', 'Monitor regional grid storm advisories.') }
  ];
}

export function getSopItems(p, profile, cutoff) {
  const triggered = p >= cutoff;
  const map = {
    General: triggered
      ? ['Expect sunlit HF radio fades (3–30 MHz)', 'Monitor NOAA SWPC R-scale advisories', 'High-latitude aurora possible in 24–48h']
      : ['Normal GPS, mobile & power-grid operation', 'Routine automated 60s GOES-18 monitoring', '8-min light-speed arrival covered by 24h lead'],
    'HF Radio': triggered
      ? ['Pre-stage backup NVIS / SATCOM fallback', 'Expect sunlit D-layer absorption (3–15 MHz)', 'Brief operators on R1–R3 blackout windows']
      : ['Nominal sunlit HF skywave propagation', 'Keep ≥15% alert threshold armed', 'Check 6h plasma heating trend for early shifts'],
    'Polar Aviation': triggered
      ? ['Review polar HF/SATCOM comm redundancy', 'Evaluate sub-polar reroute fuel margins', 'Brief dispatch on high-latitude R2–R3 watch']
      : ['Normal trans-polar flight dispatch', 'Standard SATCOM + HF watch above 82°N', 'Auto-alert triggers if odds cross 30%'],
    'Satellite Ops': triggered
      ? ['Defer non-critical LEO orbit maneuvers', 'Check star-tracker & SEU recovery scripts', 'Prep payload safe-mode contingency']
      : ['Nominal attitude & drag-model ops', 'No safe-mode staging required (<55%)', 'Track active sunspot area & 24h X-ray floor']
  };
  return { triggered, items: map[profile] || map.General };
}

export function createMockPayload() {
  const now = new Date();
  now.setSeconds(0, 0);
  const stepMin = 5;
  const n = (48 * 60) / stepMin;

  let seed = 42;
  const rand = () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const randNorm = (sd) => {
    const u1 = Math.max(1e-7, rand());
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * rand()) * sd;
  };
  const burst = (hAgo, centerH, peakLog, widthH) => {
    const d = hAgo - centerH;
    const rise = d > 0 ? Math.exp(-Math.pow(d / (widthH * 0.25), 2)) : 0;
    const decay = d <= 0 ? Math.exp(-Math.abs(d) / widthH) : 0;
    return peakLog * (rise + decay);
  };

  const times = [];
  const longArr = [];
  const shortArr = [];
  const ratioArr = [];

  for (let i = 0; i < n; i++) {
    const hAgo = ((n - 1 - i) * stepMin) / 60;
    const t = new Date(now.getTime() - (n - 1 - i) * stepMin * 60000);
    times.push(t.toISOString());

    let logLong = -6.35 + randNorm(0.015);
    for (const [c, h, w] of [[24, 0.55, 0.6], [11.5, 1.0, 0.9], [5.5, 0.6, 0.5], [0, 0.2, 2.0]]) {
      logLong += burst(hAgo, c, h, w);
    }
    logLong = Math.min(logLong, -4.2);
    if (i === n - 1) logLong = Math.log10(3.0e-6);

    const ratio = 0.22 + 0.05 * Math.min(1, Math.max(0, burst(hAgo, 11.5, 1, 0.5))) + randNorm(0.004);
    ratioArr.push(ratio);
    longArr.push(logLong);
  }

  const tailStart = ratioArr[n - 12];
  for (let k = 0; k < 12; k++) {
    ratioArr[n - 12 + k] = tailStart + (0.30 - tailStart) * (k / 11);
  }

  for (let i = 0; i < n; i++) {
    shortArr.push(Math.pow(10, longArr[i] + Math.log10(Math.max(0.05, ratioArr[i]))));
    longArr[i] = Math.pow(10, longArr[i]);
  }

  return {
    meta: { mock: true, issued_utc: now.toISOString(), satellite: 'GOES-18', forecast_label: 'Demo forecast' },
    current: {
      flux_wm2: longArr[n - 1],
      hardness_ratio: ratioArr[n - 1],
      hardness_change_pct: 42
    },
    forecast: {
      probability: 0.34,
      ci_low: 0.29,
      ci_high: 0.39,
      climatology: 0.12
    },
    benchmark: { noaa_swpc: 0.30, persistence: 0.0 },
    profiles: { 'HF Radio': 0.15, 'Polar Aviation': 0.30, 'Satellite Ops': 0.55 },
    shap: {
      base_rate: null,
      drivers: [
        { label: 'Short-band heating spike', feature: 'hardness_1h', value: 0.62, rawValue: 0.30 },
        { label: 'Recent C-class burst count (24h)', feature: 'n_c_24h', value: 0.41, rawValue: 3 },
        { label: 'Active sunspot complexity (βγδ)', feature: 'region_area_total', value: 0.29, rawValue: 1120 },
        { label: 'Hours since last M+ (>48h)', feature: 'hrs_since_m', value: -0.24, rawValue: 54 }
      ]
    },
    flux: { time: times, long: longArr, short: shortArr },
    metrics: null
  };
}

export function adaptEvaluationMetrics(report) {
  const evaluation = report?.test_2024_evaluation;
  const calibrated = evaluation?.flarecast_calibrated;
  const persistence = evaluation?.persistence_probabilistic;
  if (!calibrated || !persistence || !Array.isArray(calibrated.reliability_bins)) {
    throw new Error('Metrics response is missing test_2024_evaluation data');
  }

  const intervals = evaluation.confidence_intervals_95 || {};
  const calibratedIntervals = intervals.flarecast_calibrated || {};
  const persistenceIntervals = intervals.persistence || {};
  const reliability = calibrated.reliability_bins;

  return {
    note: `2024 held-out evaluation · ${report.dataset?.test_2024?.rows?.toLocaleString() || 'unknown'} hourly samples · 95% block-bootstrap intervals`,
    climatology: report.dataset?.train_pre2024?.pos_rate ?? null,
    table: [
      {
        model: 'FlareCast (Calibrated)',
        brier: calibrated.brier_score,
        brier_ci: calibratedIntervals.brier_score_ci,
        bss: evaluation.brier_skill_vs_persistence,
        bss_ci: calibratedIntervals.brier_skill_vs_persistence_ci,
        tss: calibrated.at_warning_threshold?.tss,
        tss_ci: calibratedIntervals.tss_ci
      },
      {
        model: 'Persistence (Probabilistic)',
        brier: persistence.brier_score,
        brier_ci: persistenceIntervals.brier_score_ci,
        bss: 0,
        tss: evaluation.persistence_binary_tss?.tss,
        tss_ci: persistenceIntervals.tss_binary_ci
      },
      {
        model: 'Climatology (2023)',
        brier: evaluation.climatology_2023_brier,
        bss: null,
        tss: null
      }
    ],
    reliability: {
      bin_center: reliability.map(bin => bin.mean_predicted),
      observed: reliability.map(bin => bin.observed_frequency),
      ci_low: reliability.map(bin => bin.ci_low ?? bin.observed_frequency),
      ci_high: reliability.map(bin => bin.ci_high ?? bin.observed_frequency),
      count: reliability.map(bin => bin.count)
    }
  };
}

export async function fetchJson(url) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return response.json();
}

function resolveModelsUrl(filename) {
  // Works both in Vite dev (/models/...) and when built into /src/dashboard/ (../../models/...)
  if (typeof window !== 'undefined' && window.location.pathname.includes('/src/dashboard')) {
    return `../../models/${filename}`;
  }
  return `/models/${filename}`;
}

export async function loadEvaluationMetrics(apiBase = '') {
  const candidates = apiBase ? [`${apiBase}/metrics`] : [resolveModelsUrl('metrics.json'), '../../models/metrics.json'];
  let lastErr = null;
  for (const url of candidates) {
    try {
      const json = await fetchJson(url);
      return adaptEvaluationMetrics(json);
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr || new Error('Metrics unavailable');
}

export async function loadStaticReplays() {
  if (typeof window !== 'undefined' && window.location.protocol === 'file:') return null;
  for (const url of [resolveModelsUrl('storm_replays.json'), '../../models/storm_replays.json']) {
    try {
      const json = await fetchJson(url);
      if (Array.isArray(json?.replays)) return json.replays;
    } catch (_) { /* try next */ }
  }
  return null;
}

export function formatStaticReplayPayload(storm, metrics) {
  const pred = storm.prediction || {};
  const timeline = Array.isArray(storm.timeline) ? storm.timeline : [];
  const snapTs = storm.snapshot_timestamp_utc;
  let currentFlux = 1e-8;
  const snapPt = timeline.find(pt => pt.timestamp_utc === snapTs && pt.xrsb_flux != null);
  if (snapPt) currentFlux = Number(snapPt.xrsb_flux);
  else if (timeline.length && timeline[timeline.length - 1].xrsb_flux != null) {
    currentFlux = Number(timeline[timeline.length - 1].xrsb_flux);
  }

  const rows = timeline.filter(r => r.timestamp_utc && Number.isFinite(Number(r.xrsb_flux)) && Number(r.xrsb_flux) > 0);
  const snapIdx = rows.findIndex(r => r.timestamp_utc === snapTs);
  const visibleRows = snapIdx >= 0 ? rows.slice(0, snapIdx + 1) : rows;
  const tailRows = visibleRows.length >= 2 ? visibleRows : rows;
  const hasM24 = tailRows.slice(-24).some(r => Number(r.xrsb_flux) >= 1e-5);

  return {
    meta: {
      mock: false,
      issued_utc: storm.snapshot_timestamp_utc,
      satellite: 'GOES-18',
      forecast_label: 'FlareCast Replay',
      data_source: 'replay',
      replay_meta: {
        id: storm.id,
        name: storm.name,
        description: storm.description || '',
        actual_m_flare_next_24h: storm.actual_m_flare_next_24h
      }
    },
    current: {
      flux_wm2: currentFlux,
      hardness_ratio: null,
      hardness_change_pct: null
    },
    forecast: {
      probability: Number(pred.probability_24h),
      ci_low: null,
      ci_high: null,
      climatology: metrics?.climatology ?? 0.45
    },
    benchmark: {
      noaa_swpc: null,
      persistence: hasM24 ? 1.0 : 0.0
    },
    shap: {
      base_rate: null,
      drivers: (pred.top_drivers || []).map(d => ({
        label: d.label || d.feature || 'Unknown',
        feature: d.feature || '',
        rawValue: d.value ?? null,
        value: Number(d.impact_log_odds) || 0
      }))
    },
    flux: {
      time: tailRows.map(r => r.timestamp_utc),
      long: tailRows.map(r => Number(r.xrsb_flux)),
      short: tailRows.map(() => null)
    },
    metrics
  };
}

export async function fetchLiveNoaaPayload(metrics = null) {
  const [xrayRes, probRes] = await Promise.all([
    fetch(`${NOAA_BASE}/json/goes/primary/xrays-3-day.json`),
    fetch(`${NOAA_BASE}/json/solar_probabilities.json`)
  ]);
  if (!xrayRes.ok) throw new Error(`NOAA HTTP ${xrayRes.status}`);
  if (!probRes.ok) throw new Error(`NOAA probabilities HTTP ${probRes.status}`);
  const rawXray = await xrayRes.json();
  const probArr = await probRes.json();

  const byTime = new Map();
  for (const row of rawXray) {
    if (!row.time_tag || !row.energy) continue;
    let entry = byTime.get(row.time_tag);
    if (!entry) {
      entry = { time: row.time_tag };
      byTime.set(row.time_tag, entry);
    }
    if (row.energy.includes('0.1-0.8')) entry.long = Number(row.flux);
    else if (row.energy.includes('0.05-0.4')) entry.short = Number(row.flux);
  }

  const cutoffMs = Date.now() - 48 * 3600 * 1000;
  const paired = [];
  for (const v of byTime.values()) {
    const ms = Date.parse(v.time);
    if (ms >= cutoffMs && v.long > 0 && v.short > 0) paired.push({ ...v, ms });
  }
  paired.sort((a, b) => a.ms - b.ms);
  const stride = Math.max(1, Math.floor(paired.length / 576));
  const sampled = paired.filter((_, idx) => idx % stride === 0 || idx === paired.length - 1);
  if (sampled.length < 10) throw new Error('Insufficient NOAA GOES points');

  const latest = sampled[sampled.length - 1];
  const sixHoursAgo = sampled.find(d => d.ms >= latest.ms - 6 * 3600 * 1000) || sampled[0];
  const hrNow = latest.short / latest.long;
  const hrPrev = sixHoursAgo.short / sixHoursAgo.long;
  const hrChangePct = Math.round(((hrNow - hrPrev) / Math.max(1e-6, hrPrev)) * 100);

  const latestProb = Array.isArray(probArr) && probArr.length ? probArr[0] : null;
  const noaaProbability = Number(latestProb?.m_class_1_day ?? latestProb?.M_class_1_day);
  if (!Number.isFinite(noaaProbability) || noaaProbability < 0 || noaaProbability > 100) {
    throw new Error('NOAA M-class probability is missing or invalid');
  }
  const noaaM = noaaProbability / 100;
  const max24hLong = Math.max(...sampled.filter(d => d.ms >= latest.ms - 24 * 3600 * 1000).map(d => d.long));
  const persistence = max24hLong >= 1e-5 ? 1.0 : 0.0;

  return {
    ...createMockPayload(),
    meta: {
      mock: false,
      issued_utc: latest.time,
      satellite: `GOES-${rawXray[rawXray.length - 1]?.satellite || '18'}`,
      forecast_label: 'NOAA SWPC'
    },
    current: { flux_wm2: latest.long, hardness_ratio: hrNow, hardness_change_pct: hrChangePct },
    forecast: {
      probability: noaaM,
      ci_low: null,
      ci_high: null,
      climatology: metrics?.climatology ?? 0.45
    },
    benchmark: { noaa_swpc: noaaM, persistence },
    shap: { base_rate: null, drivers: [] },
    flux: { time: sampled.map(d => d.time), long: sampled.map(d => d.long), short: sampled.map(d => d.short) },
    metrics
  };
}

export async function fetchApiPayload(apiBase, replayId = '') {
  const replayQuery = replayId ? `?replay_id=${encodeURIComponent(replayId)}` : '';
  const historyParams = new URLSearchParams({ hours: '48' });
  if (replayId) historyParams.set('replay_id', replayId);
  const [prediction, history, health, replayResponse] = await Promise.all([
    fetchJson(`${apiBase}/predict${replayQuery}`),
    fetchJson(`${apiBase}/history?${historyParams}`),
    fetchJson(`${apiBase}/health`),
    fetchJson(`${apiBase}/replays`)
  ]);

  let metrics = null;
  let metricsError = '';
  try {
    metrics = await loadEvaluationMetrics(apiBase);
  } catch (err) {
    metricsError = `Evaluation metrics unavailable: ${err.message}`;
  }

  const probability = Number(prediction.probability_24h);
  const currentFlux = Number(prediction.current_flux_xrsb);
  if (!Number.isFinite(probability) || probability < 0 || probability > 1) {
    throw new Error('API returned an invalid 24-hour probability');
  }
  if (!Number.isFinite(currentFlux) || currentFlux <= 0) {
    throw new Error('API returned an invalid current XRS-B flux');
  }
  const rows = Array.isArray(history)
    ? history.filter(row => row.timestamp_utc && Number.isFinite(Number(row.xrsb_flux)) && Number(row.xrsb_flux) > 0)
    : [];
  if (rows.length < 2) throw new Error('API returned fewer than two valid history points');

  const persistence = prediction.benchmarks?.persistence_m_last_24h;
  const replayMeta = prediction.replay_meta || null;

  return {
    health,
    replays: Array.isArray(replayResponse.replays) ? replayResponse.replays : [],
    metricsError,
    payload: {
      meta: {
        mock: false,
        issued_utc: prediction.timestamp_utc,
        satellite: 'GOES',
        forecast_label: 'FlareCast AI',
        data_source: prediction.data_source || health.data_source,
        replay_meta: replayMeta
      },
      current: {
        flux_wm2: currentFlux,
        hardness_ratio: prediction.current_hardness_ratio,
        hardness_change_pct: prediction.hardness_change_6h_pct
      },
      forecast: {
        probability,
        ci_low: null,
        ci_high: null,
        climatology: metrics?.climatology ?? null
      },
      benchmark: {
        noaa_swpc: prediction.benchmarks?.swpc_official?.m_class_1_day_prob ?? null,
        persistence: typeof persistence === 'boolean' ? Number(persistence) : null
      },
      shap: {
        base_rate: null,
        drivers: (prediction.top_drivers || []).map(driver => ({
          label: driver.label || driver.feature || 'Unknown feature',
          feature: driver.feature || '',
          rawValue: driver.value ?? null,
          value: Number(driver.impact_log_odds) || 0
        }))
      },
      flux: {
        time: rows.map(row => row.timestamp_utc),
        long: rows.map(row => Number(row.xrsb_flux)),
        short: rows.map(row => (row.xrsa_flux == null ? null : Number(row.xrsa_flux)))
      },
      metrics
    }
  };
}
