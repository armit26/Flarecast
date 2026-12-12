import { useCallback, useEffect, useState } from 'react';
import { AnimatePresence } from 'framer-motion';
import SpaceCursor from './components/SpaceCursor';
import SunCanvas from './components/SunCanvas';
import LandingPage from './components/LandingPage';
import Dashboard from './components/Dashboard';
import {
  STORAGE_API_KEY,
  createMockPayload,
  fetchApiPayload,
  fetchLiveNoaaPayload,
  formatStaticReplayPayload,
  loadEvaluationMetrics,
  loadStaticReplays
} from './utils/flarecastData';

export default function App() {
  const initialParams = typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
  const initialApi = initialParams?.get('api') || localStorage.getItem(STORAGE_API_KEY) || '';
  const initialPage = initialParams?.get('view') === 'dashboard' ? 'dashboard' : 'landing';

  const [page, setPage] = useState(initialPage);
  const [activeTab, setActiveTab] = useState('live');
  const [selectedProfile, setSelectedProfile] = useState('Polar Aviation');
  const [mode, setMode] = useState('auto');
  const [apiUrl, setApiUrl] = useState(initialApi);
  const [replayId, setReplayId] = useState('');
  const [replays, setReplays] = useState([]);
  const [staticReplaysRaw, setStaticReplaysRaw] = useState(null);
  const [payload, setPayload] = useState(() => createMockPayload());
  const [sourceLabel, setSourceLabel] = useState('Initializing…');
  const [health, setHealth] = useState(null);
  const [metricsError, setMetricsError] = useState('');
  const [lastError, setLastError] = useState('');
  const [countdown, setCountdown] = useState(60);

  const loadData = useCallback(async () => {
    setLastError('');

    if (mode === 'demo') {
      let metrics = null;
      try { metrics = await loadEvaluationMetrics(); } catch (_) {}
      setPayload({ ...createMockPayload(), metrics });
      setSourceLabel('Demo Preview');
      return;
    }

    const cleanApi = apiUrl.replace(/\/+$/, '');
    if (mode === 'auto' && cleanApi) {
      try {
        const res = await fetchApiPayload(cleanApi, replayId);
        setHealth(res.health);
        setReplays(res.replays);
        setMetricsError(res.metricsError || '');
        setPayload(res.payload);
        const replayName = res.payload.meta.replay_meta?.name;
        setSourceLabel(replayName ? `Replay: ${replayName}` : `Live API (${res.payload.meta.data_source || 'live'})`);
        return;
      } catch (err) {
        setLastError(`API offline (${err.message})`);
      }
    }

    let metrics = null;
    try {
      metrics = await loadEvaluationMetrics();
      setMetricsError('');
    } catch (err) {
      setMetricsError(`Evaluation metrics unavailable: ${err.message}`);
    }

    let rawReplays = staticReplaysRaw;
    if (!rawReplays) {
      rawReplays = await loadStaticReplays();
      if (rawReplays) setStaticReplaysRaw(rawReplays);
    }
    if (rawReplays && replays.length === 0) {
      setReplays(rawReplays.map(r => ({ id: r.id, name: r.name })));
    }

    if (mode === 'auto' && replayId && rawReplays) {
      const storm = rawReplays.find(r => r.id === replayId);
      if (storm) {
        setPayload(formatStaticReplayPayload(storm, metrics));
        setSourceLabel(`Replay: ${storm.name}`);
        return;
      }
    }

    try {
      const noaa = await fetchLiveNoaaPayload(metrics);
      setPayload(noaa);
      setSourceLabel('Live NOAA SWPC');
      return;
    } catch (err) {
      setLastError(prev => prev || `NOAA offline (${err.message})`);
    }

    setPayload({ ...createMockPayload(), metrics });
    setSourceLabel('Demo Preview');
  }, [mode, apiUrl, replayId, staticReplaysRaw, replays.length]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    const id = setInterval(() => {
      setCountdown((c) => {
        if (c <= 1) {
          loadData();
          return 60;
        }
        return c - 1;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [loadData]);

  const handleSaveApiUrl = (nextUrl) => {
    setReplayId('');
    setReplays([]);
    setApiUrl(nextUrl);
    if (nextUrl) localStorage.setItem(STORAGE_API_KEY, nextUrl);
    else localStorage.removeItem(STORAGE_API_KEY);
    setMode('auto');
    setCountdown(60);
  };

  return (
    <div className="relative min-h-screen">
      <SpaceCursor />
      <SunCanvas
        viewMode={page}
        flareIntensity={payload?.forecast?.probability ?? 0.34}
      />

      <AnimatePresence mode="wait">
        {page === 'landing' ? (
          <LandingPage
            key="landing"
            payload={payload}
            sourceLabel={sourceLabel}
            onEnterDashboard={(tab = 'live') => {
              setActiveTab(tab);
              setPage('dashboard');
            }}
            onLaunchReplay={(id) => {
              setReplayId(id);
              setMode('auto');
              setActiveTab('live');
              setPage('dashboard');
            }}
            onSelectSectorProfile={(prof) => {
              setSelectedProfile(prof);
              setActiveTab('live');
              setPage('dashboard');
            }}
          />
        ) : (
          <Dashboard
            key="dashboard"
            payload={payload}
            sourceLabel={sourceLabel}
            mode={mode}
            setMode={(m) => {
              setMode(m);
              setCountdown(60);
            }}
            apiUrl={apiUrl}
            onSaveApiUrl={handleSaveApiUrl}
            selectedProfile={selectedProfile}
            setSelectedProfile={setSelectedProfile}
            activeTab={activeTab}
            setActiveTab={setActiveTab}
            replayId={replayId}
            setReplayId={(id) => {
              setReplayId(id);
              setCountdown(60);
            }}
            replays={replays}
            health={health}
            metricsError={metricsError}
            countdown={countdown}
            lastError={lastError}
            onRefreshNow={() => {
              setCountdown(60);
              loadData();
            }}
            onBackToLanding={() => setPage('landing')}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
