/* ═══════════════════════════════════════════════════════════════════
   FLARECAST · DATA PIPELINE, PLAIN-ENGLISH UX & INTERACTIVE CHARTS
   Supports: FastAPI Backend -> Live NOAA SWPC + Static Replays -> Demo
   ═══════════════════════════════════════════════════════════════════ */

(function () {
  const NOAA_BASE = 'https://services.swpc.noaa.gov';
  const STORAGE_API_KEY = 'flarecast_api_url';

  const state = {
    payload: null,
    sourceLabel: 'Demo Data',
    mode: 'auto', // 'auto' | 'noaa' | 'demo'
    apiUrl: new URLSearchParams(window.location.search).get('api') || localStorage.getItem(STORAGE_API_KEY) || '',
    selectedProfile: 'Polar Aviation',
    activeTab: 'live',
    chartHours: 48,
    countdown: 60,
    lastError: '',
    evaluationMetrics: null,
    metricsError: '',
    replayId: '',
    replays: [],
    staticReplaysRaw: null
  };

  // ── 1. MOCK GENERATOR (MIRRORS generate_mock.py) ──
  function createMockPayload() {
    const now = new Date();
    now.setSeconds(0, 0);
    const stepMin = 5;
    const n = (48 * 60) / stepMin;

    let seed = 42;
    const rand = () => {
      seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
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
          { label: 'Short-band heating spike', value: 0.62, rawValue: 0.30, direction: 'increases_risk' },
          { label: 'Recent C-class burst count (24h)', value: 0.41, rawValue: 3, direction: 'increases_risk' },
          { label: 'Active sunspot complexity (βγδ)', value: 0.29, rawValue: 'βγδ', direction: 'increases_risk' },
          { label: 'Hours since last M+ (>48h)', value: -0.24, rawValue: 54, direction: 'decreases_risk' }
        ]
      },
      flux: { time: times, long: longArr, short: shortArr },
      metrics: null
    };
  }

  function adaptEvaluationMetrics(report) {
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

  async function loadEvaluationMetrics(apiBase = '') {
    if (state.evaluationMetrics) {
      state.metricsError = '';
      return state.evaluationMetrics;
    }
    const url = apiBase ? `${apiBase}/metrics` : '../../models/metrics.json';
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Metrics HTTP ${response.status}`);
    state.evaluationMetrics = adaptEvaluationMetrics(await response.json());
    state.metricsError = '';
    return state.evaluationMetrics;
  }

  async function ensureStaticReplays() {
    if (window.location.protocol === 'file:') return null;
    if (state.staticReplaysRaw) {
      if (state.replays.length === 0) {
        state.replays = state.staticReplaysRaw.map(r => ({ id: r.id, name: r.name }));
        updateReplayOptions();
      }
      return state.staticReplaysRaw;
    }
    try {
      const res = await fetch('../../models/storm_replays.json', { cache: 'no-store' });
      if (!res.ok) return null;
      const json = await res.json();
      if (Array.isArray(json?.replays)) {
        state.staticReplaysRaw = json.replays;
        state.replays = json.replays.map(r => ({ id: r.id, name: r.name }));
        updateReplayOptions();
      }
      return state.staticReplaysRaw;
    } catch (_) {
      return null;
    }
  }

  function formatStaticReplayPayload(storm, metrics) {
    const pred = storm.prediction || {};
    const timeline = Array.isArray(storm.timeline) ? storm.timeline : [];
    const snapTs = storm.snapshot_timestamp_utc;
    let currentFlux = 1e-8;
    const snapPt = timeline.find(pt => pt.timestamp_utc === snapTs && pt.xrsb_flux != null);
    if (snapPt) {
      currentFlux = Number(snapPt.xrsb_flux);
    } else if (timeline.length && timeline[timeline.length - 1].xrsb_flux != null) {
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
          value: Number(d.impact_log_odds) || 0,
          rawValue: d.value,
          direction: d.direction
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

  // ── 2. LIVE NOAA SWPC FETCHER ──
  async function fetchLiveNoaaPayload() {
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

    const base = createMockPayload();
    return {
      ...base,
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
        climatology: state.evaluationMetrics?.climatology ?? 0.45
      },
      benchmark: { noaa_swpc: noaaM, persistence },
      shap: { base_rate: null, drivers: [] },
      flux: { time: sampled.map(d => d.time), long: sampled.map(d => d.long), short: sampled.map(d => d.short) }
    };
  }

  async function fetchJson(url) {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
    return response.json();
  }

  function updateReplayOptions() {
    const select = document.getElementById('replaySelect');
    const prev = state.replayId;
    select.replaceChildren(new Option('Live Sun (NOAA)', ''));
    for (const replay of state.replays) {
      select.add(new Option(`${replay.name}`, replay.id));
    }
    select.value = prev;
    const hasReplays = state.replays.length > 0 && (Boolean(state.apiUrl) || Boolean(state.staticReplaysRaw));
    select.classList.toggle('hidden', !hasReplays);
  }

  async function fetchApiPayload(apiBase) {
    const replayQuery = state.replayId ? `?replay_id=${encodeURIComponent(state.replayId)}` : '';
    const historyParams = new URLSearchParams({ hours: '48' });
    if (state.replayId) historyParams.set('replay_id', state.replayId);
    const [prediction, history, health, replayResponse] = await Promise.all([
      fetchJson(`${apiBase}/predict${replayQuery}`),
      fetchJson(`${apiBase}/history?${historyParams}`),
      fetchJson(`${apiBase}/health`),
      fetchJson(`${apiBase}/replays`)
    ]);
    state.replays = Array.isArray(replayResponse.replays) ? replayResponse.replays : [];
    updateReplayOptions();

    let metrics = null;
    try {
      metrics = await loadEvaluationMetrics(apiBase);
    } catch (err) {
      state.metricsError = `Evaluation metrics unavailable: ${err.message}`;
    }

    const probability = Number(prediction.probability_24h);
    const currentFlux = Number(prediction.current_flux_xrsb);
    if (!Number.isFinite(probability) || probability < 0 || probability > 1) {
      throw new Error('API returned an invalid 24-hour probability');
    }
    if (!Number.isFinite(currentFlux) || currentFlux <= 0) {
      throw new Error('API returned an invalid current XRS-B flux');
    }
    const rows = Array.isArray(history) ? history.filter(row =>
      row.timestamp_utc && Number.isFinite(Number(row.xrsb_flux)) && Number(row.xrsb_flux) > 0
    ) : [];
    if (rows.length < 2) throw new Error('API returned fewer than two valid history points');

    const persistence = prediction.benchmarks?.persistence_m_last_24h;
    const replayMeta = prediction.replay_meta || null;
    return {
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
          value: Number(driver.impact_log_odds) || 0,
          rawValue: driver.value,
          direction: driver.direction
        }))
      },
      flux: {
        time: rows.map(row => row.timestamp_utc),
        long: rows.map(row => Number(row.xrsb_flux)),
        short: rows.map(row => row.xrsa_flux == null ? null : Number(row.xrsa_flux))
      },
      metrics
    };
  }

  // ── 3. DATA LOADER ──
  async function loadData() {
    state.lastError = '';

    if (state.mode === 'demo') {
      state.payload = createMockPayload();
      try { state.payload.metrics = await loadEvaluationMetrics(); } catch (_) {}
      state.sourceLabel = 'Demo Preview';
      renderAll();
      return;
    }

    const cleanApi = state.apiUrl.replace(/\/+$/, '');
    if (state.mode === 'auto' && cleanApi) {
      try {
        state.payload = await fetchApiPayload(cleanApi);
        const replayName = state.payload.meta.replay_meta?.name;
        state.sourceLabel = replayName
          ? `Replay: ${replayName}`
          : `Live API (${state.payload.meta.data_source || 'live'})`;
        renderAll();
        return;
      } catch (err) {
        state.lastError = `API offline (${err.message})`;
      }
    }

    // Static website mode (e.g. Vercel): load evaluation metrics & storm replays in parallel
    let metrics = null;
    try { metrics = await loadEvaluationMetrics(); } catch (err) {
      state.metricsError = `Evaluation metrics unavailable: ${err.message}`;
    }
    const staticReplays = await ensureStaticReplays();

    if (state.mode === 'auto' && state.replayId && staticReplays) {
      const storm = staticReplays.find(r => r.id === state.replayId);
      if (storm) {
        state.payload = formatStaticReplayPayload(storm, metrics);
        state.sourceLabel = `Replay: ${storm.name}`;
        renderAll();
        return;
      }
    }

    // In 'noaa' or static website 'auto' mode (no API configured), stream live NOAA SWPC
    try {
      state.payload = await fetchLiveNoaaPayload();
      state.payload.metrics = metrics;
      state.sourceLabel = 'Live NOAA SWPC';
      renderAll();
      return;
    } catch (err) {
      if (!state.lastError) state.lastError = `NOAA offline (${err.message})`;
    }

    state.payload = createMockPayload();
    state.payload.metrics = metrics;
    state.sourceLabel = state.lastError ? 'Demo Fallback' : 'Demo Preview';
    renderAll();
  }

  // ── 4. FORMATTERS & HELPERS ──
  function toSuperscript(num) {
    const map = { '-': '⁻', '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' };
    return String(num).split('').map(c => map[c] || c).join('');
  }

  function formatSci(val) {
    const exp = Math.floor(Math.log10(val));
    const mant = val / Math.pow(10, exp);
    return `${mant.toFixed(1)} × 10${toSuperscript(exp)} W/m²`;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, char => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    })[char]);
  }

  function flareClass(flux) {
    const bands = [
      ['X', 1e-4, 'Major Storm', 'active-crit'],
      ['M', 1e-5, 'Storm', 'active-warn'],
      ['C', 1e-6, 'Minor', 'active-mid'],
      ['B', 1e-7, 'Quiet', 'active-low']
    ];
    for (const [letter, base, word, segCls] of bands) {
      if (flux >= base) return { letter, text: `${letter}${(flux / base).toFixed(1)}`, word, segCls };
    }
    return { letter: 'A', text: `A${(flux / 1e-8).toFixed(1)}`, word: 'Calm', segCls: 'active-low' };
  }

  function riskMeta(p) {
    if (p < 0.15) return { label: 'Low Risk', cls: 'low', rdesc: 'R0 · Nominal', color: '#10b981' };
    if (p < 0.40) return { label: 'Moderate Risk', cls: 'moderate', rdesc: 'R1–R2 Watch', color: '#38bdf8' };
    if (p < 0.70) return { label: 'High Risk', cls: 'high', rdesc: 'R2–R3 Watch', color: '#f59e0b' };
    return { label: 'Severe Risk', cls: 'severe', rdesc: 'R3+ Alert', color: '#f43f5e' };
  }

  function buildVerdictCopy(p, profile, cutoff, replayMeta) {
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

  function getSectorStatuses(p) {
    const pick = (low, high, ok, watch, act) => {
      if (p >= high) return { color: 'var(--crimson)', text: act };
      if (p >= low)  return { color: 'var(--amber)', text: watch };
      return { color: 'var(--green)', text: ok };
    };
    return [
      { name: 'HF Radio', profile: 'HF Radio', cutoff: '15%', ...pick(0.15, 0.50, 'Clear propagation on sunlit paths.', 'Brief high-frequency fades possible.', 'Blackouts likely; use backup frequencies.') },
      { name: 'Polar Aviation', profile: 'Polar Aviation', cutoff: '30%', ...pick(0.30, 0.60, 'Normal polar flight routes.', 'Prepare satellite backup for polar routes.', 'Consider rerouting polar flights.') },
      { name: 'Satellites', profile: 'Satellite Ops', cutoff: '55%', ...pick(0.55, 0.80, 'Normal spacecraft operations.', 'Minor drag & signal noise possible.', 'Consider safe mode for sensitive craft.') },
      { name: 'Power Grids & Everyday', profile: 'General', cutoff: '50%', ...pick(0.60, 0.85, 'No impact on grids or phones.', 'Low risk; watch follow-on CME alerts.', 'Monitor regional grid storm advisories.') }
    ];
  }

  // Smoothly animate numeric counter on hero percentage
  let lastDisplayedPct = null;
  function animateBigOdds(targetPct) {
    const el = document.getElementById('bigOdds');
    if (lastDisplayedPct === null || Math.abs(targetPct - lastDisplayedPct) === 0) {
      el.innerHTML = `${targetPct}<span>%</span>`;
      lastDisplayedPct = targetPct;
      return;
    }
    const start = lastDisplayedPct;
    const t0 = performance.now();
    const dur = 420;
    function step(now) {
      const k = Math.min(1, (now - t0) / dur);
      const eased = 1 - Math.pow(1 - k, 3);
      const val = Math.round(start + (targetPct - start) * eased);
      el.innerHTML = `${val}<span>%</span>`;
      if (k < 1) requestAnimationFrame(step);
      else lastDisplayedPct = targetPct;
    }
    requestAnimationFrame(step);
  }

  // ── 5. RENDER ALL ──
  function renderAll() {
    const d = state.payload;
    if (!d) return;

    const fc = d.forecast;
    const cur = d.current;
    const bm = d.benchmark;
    const profiles = { General: 0.50, ...(d.profiles || { 'HF Radio': 0.15, 'Polar Aviation': 0.30, 'Satellite Ops': 0.55 }) };
    const cutoff = profiles[state.selectedProfile] ?? 0.30;
    const p = fc.probability;
    const risk = riskMeta(p);

    const dot = document.getElementById('statusDot');
    const isLiveSource = state.sourceLabel.includes('Live') || state.sourceLabel.startsWith('Replay:');
    dot.className = 'pulse-dot' + (isLiveSource ? '' : (state.lastError ? ' err' : ' mock'));
    const issuedShort = (d.meta.issued_utc || '').slice(0, 16).replace('T', ' ');
    const statusError = state.lastError && !isLiveSource ? ` · ${state.lastError}` : '';
    document.getElementById('statusText').textContent = `${d.meta.satellite || 'GOES-18'} · ${state.sourceLabel} · ${issuedShort} UTC${statusError}`;
    document.getElementById('forecastSourceLabel').textContent = d.meta.forecast_label || 'FlareCast AI';

    const pctNum = Math.round(p * 100);
    const hasConfidenceInterval = Number.isFinite(fc.ci_low) && Number.isFinite(fc.ci_high);
    const loStr = hasConfidenceInterval ? `${Math.round(fc.ci_low * 100)}%` : '';
    const hiStr = hasConfidenceInterval ? `${Math.round(fc.ci_high * 100)}%` : '';

    const riskPill = document.getElementById('riskPill');
    riskPill.className = `risk-pill ${risk.cls}`;
    riskPill.textContent = `${risk.label} · ${risk.rdesc}`;

    // Orbital Gauge around Hero Percentage (r=46 -> circ=289.03)
    const orbCirc = 289.03;
    const orbFill = document.getElementById('heroOrbitalArc');
    const orbCut = document.getElementById('heroCutoffTick');
    if (orbFill && orbCut) {
      orbFill.style.stroke = risk.color;
      orbFill.style.strokeDashoffset = (orbCirc * (1 - p)).toFixed(2);
      orbCut.style.strokeDashoffset = (-orbCirc * cutoff).toFixed(2);
    }

    animateBigOdds(pctNum);
    const copy = buildVerdictCopy(p, state.selectedProfile, cutoff, d.meta.replay_meta);
    document.getElementById('verdictTitle').textContent = copy.title;
    document.getElementById('verdictDesc').textContent = copy.desc;

    const ciEl = document.getElementById('ciRangeText');
    if (hasConfidenceInterval) {
      ciEl.parentElement.innerHTML = `Uncertainty interval: <strong id="ciRangeText">${loStr} – ${hiStr}</strong>`;
    } else {
      ciEl.parentElement.innerHTML = `2024 test calibration: <strong id="ciRangeText">ECE 3.9% (Platt)</strong>`;
    }
    document.getElementById('climText').textContent = Number.isFinite(fc.climatology)
      ? `${(p / Math.max(0.01, fc.climatology)).toFixed(1)}× higher than usual (${Math.round(fc.climatology * 100)}%)`
      : 'Unavailable';

    // Sun Right Now + Scale
    const fCls = flareClass(cur.flux_wm2);
    document.getElementById('sunNowVal').innerHTML = `${fCls.text} <small>${fCls.word}</small>`;
    document.getElementById('fluxSciVal').textContent = formatSci(cur.flux_wm2);
    document.getElementById('fluxSatLabel').textContent = `${d.meta.satellite || 'GOES-18'} Satellite`;

    document.querySelectorAll('#scaleBar .scale-seg').forEach(seg => {
      seg.className = 'scale-seg';
      if (seg.dataset.band === fCls.letter) seg.classList.add(fCls.segCls);
    });

    const hc = Number.isFinite(cur.hardness_change_pct) ? cur.hardness_change_pct : null;
    const hColor = hc >= 0 ? 'var(--amber)' : 'var(--green)';
    document.getElementById('hardnessText').innerHTML = Number.isFinite(cur.hardness_ratio)
      ? `${cur.hardness_ratio.toFixed(2)} · ${hc === null ? 'change unavailable' : `<span style="color:${hColor}">${hc >= 0 ? '▲ +' : '▼ '}${Number(hc).toFixed(1)}%</span>`}`
      : 'Unavailable';

    if ((fCls.letter === 'M' || fCls.letter === 'X') && window.triggerSolarFlare) {
      window.triggerSolarFlare(fCls.letter === 'X' ? 2.0 : 1.45);
    }

    // Benchmarks
    document.getElementById('benchFcBar').style.width = `${pctNum}%`;
    document.getElementById('benchFcVal').textContent = `${pctNum}%`;
    document.getElementById('benchNoaaBar').style.width = Number.isFinite(bm.noaa_swpc) ? `${Math.round(bm.noaa_swpc * 100)}%` : '0%';
    document.getElementById('benchNoaaVal').textContent = Number.isFinite(bm.noaa_swpc) ? `${Math.round(bm.noaa_swpc * 100)}%` : 'N/A';
    document.getElementById('benchPersBar').style.width = Number.isFinite(bm.persistence) ? `${Math.round(bm.persistence * 100)}%` : '0%';
    document.getElementById('benchPersVal').textContent = Number.isFinite(bm.persistence) ? `${Math.round(bm.persistence * 100)}%` : 'N/A';

    document.getElementById('footerTime').textContent = `Last updated ${new Date().toLocaleTimeString()}`;

    renderFluxChart(d);
    renderShap(d.shap);
    renderSectors(p);
    renderEvaluation(d.metrics);
  }

  // ── 6. FLUX CHART WITH TIME-WINDOW ZOOM & TRACKING DOT ──
  function renderFluxChart(d) {
    const svg = document.getElementById('fluxSvg');
    const allTimes = d.flux.time.map(t => Date.parse(t));
    const allLong = d.flux.long;
    const allShort = d.flux.short;
    if (allTimes.length < 2) return;

    const latestMs = allTimes[allTimes.length - 1];
    const windowStartMs = latestMs - state.chartHours * 3600 * 1000;
    const rawTimes = [], rawLong = [], rawShort = [];
    for (let i = 0; i < allTimes.length; i++) {
      if (allTimes[i] >= windowStartMs) {
        rawTimes.push(allTimes[i]);
        rawLong.push(allLong[i]);
        rawShort.push(allShort[i]);
      }
    }
    if (rawTimes.length < 2) return;

    let times = rawTimes, longVals = rawLong, shortVals = rawShort;
    if (rawTimes.length > 480) {
      const step = Math.ceil(rawTimes.length / 480);
      times = []; longVals = []; shortVals = [];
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
    const n = times.length;
    if (n < 2) return;

    const W = 820, H = 320;
    const pad = { l: 54, r: 16, t: 20, b: 34 };
    const pw = W - pad.l - pad.r;
    const ph = H - pad.t - pad.b;

    const tStart = times[0];
    const tNow = times[n - 1];
    const tEnd = tNow + 24 * 3600 * 1000;
    const xScale = (ms) => pad.l + ((ms - tStart) / (tEnd - tStart)) * pw;

    const minLog = -8.6, maxLog = -3.7;
    const yScale = (flux) => {
      const lg = Math.max(minLog, Math.min(maxLog, Math.log10(Math.max(1e-9, flux))));
      return pad.t + ((maxLog - lg) / (maxLog - minLog)) * ph;
    };

    const xNow = xScale(tNow);
    const xEnd = xScale(tEnd);

    let out = `
      <defs>
        <linearGradient id="winGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.12"/>
          <stop offset="100%" stop-color="#10b981" stop-opacity="0.02"/>
        </linearGradient>
        <linearGradient id="traceFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#38bdf8" stop-opacity="0.22"/>
          <stop offset="100%" stop-color="#38bdf8" stop-opacity="0"/>
        </linearGradient>
      </defs>
      <rect x="${xNow.toFixed(1)}" y="${pad.t}" width="${(xEnd - xNow).toFixed(1)}" height="${ph}" fill="url(#winGrad)"/>
    `;

    const thresholds = [
      { val: 1e-7, label: 'B1.0 · Quiet', color: '#475569', dash: '3 5', w: 1 },
      { val: 1e-6, label: 'C1.0 · Minor', color: '#64748b', dash: '3 5', w: 1 },
      { val: 1e-5, label: 'M1.0 · Radio Blackout Threshold', color: '#f59e0b', dash: '6 4', w: 1.5 },
      { val: 1e-4, label: 'X1.0 · Major Storm', color: '#f43f5e', dash: '4 4', w: 1.1 }
    ];

    for (const th of thresholds) {
      const y = yScale(th.val).toFixed(1);
      out += `<line x1="${pad.l}" y1="${y}" x2="${W - pad.r}" y2="${y}" stroke="${th.color}" stroke-width="${th.w}" stroke-dasharray="${th.dash}" opacity="0.72"/>`;
      out += `<text x="${pad.l + 6}" y="${y - 5}" fill="${th.color}" font-family="Inter, sans-serif" font-size="10.5">${th.label}</text>`;
    }

    for (let exp = -8; exp <= -4; exp++) {
      const y = yScale(Math.pow(10, exp)).toFixed(1);
      out += `<text x="${pad.l - 8}" y="${Number(y) + 3}" text-anchor="end" fill="#64748b" font-family="JetBrains Mono, monospace" font-size="10">10${toSuperscript(exp)}</text>`;
    }

    const hourTicks = state.chartHours === 12
      ? [-12, -9, -6, -3, 0, 12, 24]
      : (state.chartHours === 24 ? [-24, -18, -12, -6, 0, 12, 24] : [-48, -36, -24, -12, 0, 12, 24]);

    for (const h of hourTicks) {
      const ms = tNow + h * 3600 * 1000;
      if (ms < tStart - 1800000) continue;
      const x = xScale(ms).toFixed(1);
      out += `<line x1="${x}" y1="${pad.t}" x2="${x}" y2="${pad.t + ph}" stroke="rgba(255,255,255,0.06)"/>`;
      const lbl = h === 0 ? 'NOW' : (h > 0 ? `+${h}h` : `${h}h`);
      out += `<text x="${x}" y="${H - 11}" text-anchor="middle" fill="${h === 0 ? '#f1f5f9' : '#64748b'}" font-family="JetBrains Mono, monospace" font-size="10">${lbl}</text>`;
    }

    let longD = '', shortD = '', areaD = '';
    let previousShortValid = false;
    for (let i = 0; i < n; i++) {
      const x = xScale(times[i]).toFixed(1);
      const yl = yScale(longVals[i]).toFixed(1);
      longD += (i === 0 ? `M ${x} ${yl}` : ` L ${x} ${yl}`);
      if (Number.isFinite(shortVals[i]) && shortVals[i] > 0) {
        const ys = yScale(shortVals[i]).toFixed(1);
        shortD += `${previousShortValid ? ' L' : 'M'} ${x} ${ys}`;
        previousShortValid = true;
      } else {
        previousShortValid = false;
      }
      areaD += (i === 0 ? `M ${x} ${pad.t + ph} L ${x} ${yl}` : ` L ${x} ${yl}`);
    }
    areaD += ` L ${xNow.toFixed(1)} ${pad.t + ph} Z`;

    out += `<path d="${areaD}" fill="url(#traceFill)"/>`;
    if (shortD) out += `<path d="${shortD}" fill="none" stroke="#10b981" stroke-width="1.4" stroke-linejoin="round" opacity="0.86"/>`;
    out += `<path d="${longD}" fill="none" stroke="#38bdf8" stroke-width="2.1" stroke-linejoin="round"/>`;

    const yLast = yScale(longVals[n - 1]).toFixed(1);
    out += `<line x1="${xNow.toFixed(1)}" y1="${pad.t}" x2="${xNow.toFixed(1)}" y2="${pad.t + ph}" stroke="rgba(241,245,249,0.72)" stroke-width="1.2" stroke-dasharray="3 3"/>`;
    out += `<circle cx="${xNow.toFixed(1)}" cy="${yLast}" r="4.5" fill="#38bdf8" stroke="#f1f5f9" stroke-width="1.5"/>`;

    const boxX = Math.min(xNow + 14, W - pad.r - 168);
    const boxY = pad.t + 16;
    const pct = Math.round(d.forecast.probability * 100);
    const hasInterval = Number.isFinite(d.forecast.ci_low) && Number.isFinite(d.forecast.ci_high);
    const intervalLabel = hasInterval
      ? `± ${Math.round(((d.forecast.ci_high - d.forecast.ci_low) / 2) * 100)}%`
      : '';
    const forecastLabel = d.meta.forecast_label || 'FlareCast';
    const noaaLabel = Number.isFinite(d.benchmark.noaa_swpc) ? `${Math.round(d.benchmark.noaa_swpc * 100)}%` : 'N/A';
    const persistenceLabel = Number.isFinite(d.benchmark.persistence) ? `${Math.round(d.benchmark.persistence * 100)}%` : 'N/A';
    out += `
      <g>
        <rect x="${boxX}" y="${boxY}" width="158" height="84" rx="10" fill="rgba(4,9,18,0.88)" stroke="rgba(255,255,255,0.14)"/>
        <text x="${boxX + 12}" y="${boxY + 19}" fill="#38bdf8" font-family="JetBrains Mono, monospace" font-size="10" font-weight="600">NEXT 24 HOURS</text>
        <text x="${boxX + 12}" y="${boxY + 38}" fill="#f1f5f9" font-family="Inter, sans-serif" font-size="11.5">${escapeHtml(forecastLabel)}: ${pct}% ${intervalLabel}</text>
        <text x="${boxX + 12}" y="${boxY + 54}" fill="#94a3b8" font-family="Inter, sans-serif" font-size="11.5">NOAA: ${noaaLabel}</text>
        <text x="${boxX + 12}" y="${boxY + 70}" fill="#64748b" font-family="Inter, sans-serif" font-size="11.5">Same-as-Today: ${persistenceLabel}</text>
      </g>
      <line id="hoverGuide" x1="-10" y1="${pad.t}" x2="-10" y2="${pad.t + ph}" stroke="#38bdf8" stroke-width="1" stroke-dasharray="2 2" opacity="0"/>
      <circle id="hoverDot" cx="-10" cy="-10" r="5" fill="#f1f5f9" stroke="#38bdf8" stroke-width="2" opacity="0"/>
    `;

    svg.innerHTML = out;

    svg.onmousemove = (e) => {
      const rect = svg.getBoundingClientRect();
      const svgX = ((e.clientX - rect.left) / rect.width) * W;
      if (svgX < pad.l || svgX > xNow) {
        document.getElementById('hoverGuide').setAttribute('opacity', '0');
        document.getElementById('hoverDot').setAttribute('opacity', '0');
        hideTooltip();
        return;
      }
      const targetMs = tStart + ((svgX - pad.l) / pw) * (tEnd - tStart);
      let bestIdx = 0, bestDist = Infinity;
      for (let i = 0; i < n; i++) {
        const dist = Math.abs(times[i] - targetMs);
        if (dist < bestDist) { bestDist = dist; bestIdx = i; }
      }
      const hx = xScale(times[bestIdx]).toFixed(1);
      const hy = yScale(longVals[bestIdx]).toFixed(1);
      const guide = document.getElementById('hoverGuide');
      const dotEl = document.getElementById('hoverDot');
      guide.setAttribute('x1', hx);
      guide.setAttribute('x2', hx);
      guide.setAttribute('opacity', '0.85');
      dotEl.setAttribute('cx', hx);
      dotEl.setAttribute('cy', hy);
      dotEl.setAttribute('opacity', '1');

      const lf = longVals[bestIdx];
      const sf = shortVals[bestIdx];
      const ts = new Date(times[bestIdx]).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
      const shortBand = Number.isFinite(sf) && sf > 0
        ? `\nHeating band (0.5–4 Å): ${sf.toExponential(2)} W/m²`
        : '';
      showTooltip(e, `${ts}\nFlare level: ${flareClass(lf).text} (${flareClass(lf).word})\nMain band (1–8 Å): ${lf.toExponential(2)} W/m²${shortBand}`);
    };
    svg.onmouseleave = () => {
      const g = document.getElementById('hoverGuide');
      const dt = document.getElementById('hoverDot');
      if (g) g.setAttribute('opacity', '0');
      if (dt) dt.setAttribute('opacity', '0');
      hideTooltip();
    };
  }

  // ── 7. SHAP DRIVERS (INTERACTIVE TOOLTIPS) ──
  function renderShap(shap) {
    const drivers = [...(shap?.drivers || [])].sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
    document.getElementById('shapEq').textContent = drivers.length
      ? 'Feature impacts in log-odds space (hover any bar for feature telemetry).'
      : 'Model driver breakdown is shown in FlareCast AI / Replay modes.';

    const maxAbs = Math.max(0.10, ...drivers.map(d => Math.abs(d.value)));
    const zeroPct = 34;
    const list = document.getElementById('shapList');
    list.innerHTML = drivers.map((d, idx) => {
      const impact = d.value;
      const isPos = d.value >= 0;
      const wPct = isPos
        ? Math.min(100 - zeroPct, (Math.abs(d.value) / maxAbs) * (100 - zeroPct - 4))
        : Math.min(zeroPct, (Math.abs(d.value) / maxAbs) * (zeroPct - 4));
      const leftPct = isPos ? zeroPct : (zeroPct - wPct);
      return `
        <div class="shap-row" data-driver-idx="${idx}">
          <span class="shap-name">${escapeHtml(d.label)}</span>
          <div class="shap-track">
            <div class="shap-zero"></div>
            <div class="shap-fill ${isPos ? 'pos' : 'neg'}" style="left:${leftPct.toFixed(1)}%; width:${wPct.toFixed(1)}%"></div>
          </div>
          <span class="shap-num ${isPos ? 'pos' : 'neg'}">${impact >= 0 ? '+' : ''}${impact.toFixed(2)}</span>
        </div>
      `;
    }).join('');

    list.querySelectorAll('.shap-row').forEach(row => {
      const d = drivers[Number(row.dataset.driverIdx)];
      row.addEventListener('mouseenter', (e) => {
        const rawLine = d.rawValue !== undefined && d.rawValue !== null ? `\nObserved value: ${d.rawValue}` : '';
        const effect = d.value >= 0 ? 'Pushes 24h flare odds UP' : 'Pushes 24h flare odds DOWN';
        showTooltip(e, `${d.label}${rawLine}\nSHAP impact: ${d.value >= 0 ? '+' : ''}${d.value.toFixed(3)} log-odds\n${effect}`);
      });
      row.addEventListener('mousemove', moveTooltip);
      row.addEventListener('mouseleave', hideTooltip);
    });
  }

  // ── 8. SECTORS (CLICKABLE TO SWITCH PROFILE) ──
  function renderSectors(p) {
    const sectors = getSectorStatuses(p);
    const list = document.getElementById('sectorList');
    list.innerHTML = sectors.map((s, idx) => `
      <div class="sector-item" data-sector-idx="${idx}">
        <span class="sector-dot" style="background:${s.color}; box-shadow: 0 0 8px ${s.color};"></span>
        <div>
          <div class="sector-name">${s.name}</div>
          <div class="sector-desc">${s.text}</div>
        </div>
      </div>
    `).join('');

    list.querySelectorAll('.sector-item').forEach(item => {
      const s = sectors[Number(item.dataset.sectorIdx)];
      item.addEventListener('mouseenter', (e) => {
        showTooltip(e, `${s.name}\nAlert cut-off: ${s.cutoff}\nClick to view as ${s.profile} profile`);
      });
      item.addEventListener('mousemove', moveTooltip);
      item.addEventListener('mouseleave', hideTooltip);
      item.addEventListener('click', () => {
        const targetBtn = document.querySelector(`.seg-btn[data-profile="${s.profile}"]`);
        if (targetBtn) targetBtn.click();
      });
    });
  }

  // ── 9. EVALUATION VIEW ──
  function renderEvaluation(metrics) {
    const tableBody = document.querySelector('#scoreTable tbody');
    const svg = document.getElementById('reliabilitySvg');
    if (!metrics) {
      document.getElementById('evalNote').textContent = state.metricsError || 'Evaluation metrics are not available.';
      tableBody.replaceChildren();
      svg.replaceChildren();
      return;
    }
    document.getElementById('evalNote').textContent = metrics.note || 'Held-out test period';

    const formatMetric = (value, interval) => {
      if (!Number.isFinite(value)) return '—';
      const score = value.toFixed(3);
      return Array.isArray(interval) && interval.length === 2
        ? `${score} [${interval[0].toFixed(3)}, ${interval[1].toFixed(3)}]`
        : score;
    };
    tableBody.innerHTML = (metrics.table || []).map(row => `
      <tr class="${row.model.includes('FlareCast') ? 'winner' : ''}">
        <td>${escapeHtml(row.model)}</td>
        <td>${formatMetric(row.brier, row.brier_ci)}</td>
        <td>${formatMetric(row.bss, row.bss_ci)}</td>
        <td>${formatMetric(row.tss, row.tss_ci)}</td>
      </tr>
    `).join('');

    const rel = metrics.reliability;
    if (!rel || !Array.isArray(rel.bin_center) || rel.bin_center.length === 0) {
      svg.replaceChildren();
      return;
    }

    const W = 500, H = 280;
    const pad = { l: 48, r: 18, t: 16, b: 36 };
    const pw = W - pad.l - pad.r;
    const ph = H - pad.t - pad.b;
    const x = (v) => pad.l + v * pw;
    const y = (v) => pad.t + (1 - v) * ph;

    let out = '';
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      out += `<line x1="${pad.l}" y1="${y(t)}" x2="${W - pad.r}" y2="${y(t)}" stroke="rgba(255,255,255,0.08)"/>`;
      out += `<line x1="${x(t)}" y1="${pad.t}" x2="${x(t)}" y2="${pad.t + ph}" stroke="rgba(255,255,255,0.08)"/>`;
      out += `<text x="${pad.l - 7}" y="${y(t) + 3}" text-anchor="end" fill="#64748b" font-family="JetBrains Mono, monospace" font-size="9.5">${Math.round(t * 100)}%</text>`;
      out += `<text x="${x(t)}" y="${H - 13}" text-anchor="middle" fill="#64748b" font-family="JetBrains Mono, monospace" font-size="9.5">${Math.round(t * 100)}%</text>`;
    }
    out += `<line x1="${x(0)}" y1="${y(0)}" x2="${x(1)}" y2="${y(1)}" stroke="#64748b" stroke-dasharray="5 5" stroke-width="1.3"/>`;

    let path = '';
    rel.bin_center.forEach((bx, i) => {
      const px = x(bx).toFixed(1);
      const py = y(rel.observed[i]).toFixed(1);
      const pyLo = y(rel.ci_low[i]).toFixed(1);
      const pyHi = y(rel.ci_high[i]).toFixed(1);
      path += (i === 0 ? `M ${px} ${py}` : ` L ${px} ${py}`);
      out += `<line x1="${px}" y1="${pyHi}" x2="${px}" y2="${pyLo}" stroke="#10b981" stroke-width="1.6" opacity="0.85"/>`;
    });
    out += `<path d="${path}" fill="none" stroke="#38bdf8" stroke-width="2.2"/>`;
    rel.bin_center.forEach((bx, i) => {
      const px = x(bx).toFixed(1);
      const py = y(rel.observed[i]).toFixed(1);
      out += `<circle class="rel-dot" data-idx="${i}" cx="${px}" cy="${py}" r="4.5" fill="#38bdf8" stroke="#020409" stroke-width="1.5" style="cursor:pointer"/>`;
    });
    svg.innerHTML = out;

    svg.querySelectorAll('.rel-dot').forEach(dot => {
      const i = Number(dot.dataset.idx);
      dot.addEventListener('mouseenter', (e) => {
        showTooltip(e, `Predicted bin: ${Math.round(rel.bin_center[i] * 100)}%\nObserved: ${Math.round(rel.observed[i] * 100)}%\n95% CI: ${Math.round(rel.ci_low[i] * 100)}%–${Math.round(rel.ci_high[i] * 100)}%\nForecasts: ${rel.count[i].toLocaleString()}`);
      });
      dot.addEventListener('mousemove', moveTooltip);
      dot.addEventListener('mouseleave', hideTooltip);
    });
  }

  // ── 10. TOOLTIP & STATIC HOVER BINDINGS ──
  const tooltip = document.getElementById('tooltip');
  function moveTooltip(e) {
    tooltip.style.left = `${Math.min(window.innerWidth - 290, e.clientX + 14)}px`;
    tooltip.style.top = `${Math.max(12, e.clientY - 24)}px`;
  }
  function showTooltip(e, text) {
    tooltip.textContent = text;
    tooltip.classList.add('visible');
    moveTooltip(e);
  }
  function hideTooltip() { tooltip.classList.remove('visible'); }

  const bandDetails = {
    A: 'A-Class (<10⁻⁷ W/m²)\nSolar background calm. Zero terrestrial impact.',
    B: 'B-Class (10⁻⁷–10⁻⁶ W/m²)\nQuiet Sun. Normal radio & satellite operations.',
    C: 'C-Class (10⁻⁶–10⁻⁵ W/m²)\nMinor flares. Rarely disrupts Earth systems.',
    M: 'M-Class (10⁻⁵–10⁻⁴ W/m²)\nForecast target! Causes R1–R2 sunlit HF radio blackouts.',
    X: 'X-Class (≥10⁻⁴ W/m²)\nMajor flares (R3–R5). Wide radio blackouts & satellite drag.'
  };
  document.querySelectorAll('#scaleBar .scale-seg').forEach(seg => {
    seg.addEventListener('mouseenter', (e) => showTooltip(e, bandDetails[seg.dataset.band] || ''));
    seg.addEventListener('mousemove', moveTooltip);
    seg.addEventListener('mouseleave', hideTooltip);
  });

  const benchDetails = {
    fc: 'FlareCast\nCalibrated LightGBM / Live probability forecast with strict 24h anti-leakage pipeline.',
    noaa: 'NOAA Official\nHuman-issued 24-hour M1.0+ forecast published by NOAA Space Weather Prediction Center.',
    pers: 'Same-as-Today (Persistence)\nNaive baseline: predicts 100% if an M1.0+ flare occurred in the last 24h, otherwise 0%.'
  };
  document.querySelectorAll('.bench-row').forEach(row => {
    row.addEventListener('mouseenter', (e) => showTooltip(e, benchDetails[row.dataset.bench] || ''));
    row.addEventListener('mousemove', moveTooltip);
    row.addEventListener('mouseleave', hideTooltip);
  });

  // ── 11. INTERACTIVE CONTROLS ──
  document.querySelectorAll('.seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.seg-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.selectedProfile = btn.dataset.profile;
      renderAll();
    });
  });

  document.querySelectorAll('.nav-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.nav-tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.activeTab = btn.dataset.tab;
      document.getElementById('viewLive').classList.toggle('hidden', state.activeTab !== 'live');
      document.getElementById('viewEval').classList.toggle('hidden', state.activeTab !== 'eval');
    });
  });

  document.querySelectorAll('.zoom-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.zoom-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.chartHours = Number(btn.dataset.hours) || 48;
      if (state.payload) renderFluxChart(state.payload);
    });
  });

  const guideDrawer = document.getElementById('guideDrawer');
  const btnGuide = document.getElementById('btnToggleGuide');
  btnGuide.addEventListener('click', () => {
    const isHidden = guideDrawer.classList.toggle('hidden');
    btnGuide.textContent = isHidden ? 'How to read this dashboard ▾' : 'Hide guide ▴';
  });

  const btnSource = document.getElementById('btnSourceMenu');
  const popover = document.getElementById('sourcePopover');
  function setActiveSourceBtn(activeId) {
    ['btnModeAuto', 'btnModeNoaa', 'btnModeDemo'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.classList.toggle('active', id === activeId);
    });
  }

  btnSource.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = !popover.classList.toggle('hidden');
    btnSource.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('click', (e) => {
    if (!popover.contains(e.target) && e.target !== btnSource) {
      popover.classList.add('hidden');
      btnSource.setAttribute('aria-expanded', 'false');
    }
  });

  document.getElementById('btnModeAuto').addEventListener('click', () => {
    state.mode = 'auto';
    state.replayId = '';
    document.getElementById('replaySelect').value = '';
    setActiveSourceBtn('btnModeAuto');
    popover.classList.add('hidden');
    state.countdown = 60;
    loadData();
  });

  document.getElementById('btnModeNoaa').addEventListener('click', () => {
    state.mode = 'noaa';
    state.replayId = '';
    document.getElementById('replaySelect').value = '';
    setActiveSourceBtn('btnModeNoaa');
    popover.classList.add('hidden');
    state.countdown = 60;
    loadData();
  });

  document.getElementById('btnModeDemo').addEventListener('click', () => {
    state.mode = 'demo';
    state.replayId = '';
    document.getElementById('replaySelect').value = '';
    setActiveSourceBtn('btnModeDemo');
    popover.classList.add('hidden');
    state.countdown = 60;
    loadData();
  });

  document.getElementById('replaySelect').addEventListener('change', event => {
    state.replayId = event.target.value;
    state.mode = 'auto';
    setActiveSourceBtn('btnModeAuto');
    state.countdown = 60;
    loadData();
  });

  document.getElementById('btnTriggerFlare').addEventListener('click', () => {
    popover.classList.add('hidden');
    if (window.triggerSolarFlare) window.triggerSolarFlare(2.0);
    if (window.triggerShootingStar) window.triggerShootingStar();
  });

  document.getElementById('btnRefresh').addEventListener('click', () => {
    popover.classList.add('hidden');
    state.countdown = 60;
    loadData();
  });

  const modal = document.getElementById('apiModal');
  const apiInput = document.getElementById('apiUrlInput');
  document.getElementById('btnApiConfig').addEventListener('click', () => {
    popover.classList.add('hidden');
    apiInput.value = state.apiUrl;
    modal.classList.remove('hidden');
  });
  document.getElementById('btnApiCancel').addEventListener('click', () => modal.classList.add('hidden'));
  document.getElementById('btnApiClear').addEventListener('click', () => {
    state.apiUrl = '';
    state.replayId = '';
    state.replays = [];
    state.evaluationMetrics = null;
    updateReplayOptions();
    localStorage.removeItem(STORAGE_API_KEY);
    apiInput.value = '';
    modal.classList.add('hidden');
    loadData();
  });
  document.getElementById('btnApiSave').addEventListener('click', () => {
    state.apiUrl = apiInput.value.trim();
    state.replayId = '';
    state.replays = [];
    state.evaluationMetrics = null;
    updateReplayOptions();
    if (state.apiUrl) localStorage.setItem(STORAGE_API_KEY, state.apiUrl);
    else localStorage.removeItem(STORAGE_API_KEY);
    state.mode = 'auto';
    setActiveSourceBtn('btnModeAuto');
    modal.classList.add('hidden');
    state.countdown = 60;
    loadData();
  });

  loadData();
  setInterval(() => {
    state.countdown -= 1;
    if (state.countdown <= 0) {
      state.countdown = 60;
      loadData();
    }
    document.getElementById('refreshCountdown').textContent = `${state.countdown}s`;
  }, 1000);
})();
