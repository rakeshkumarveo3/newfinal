import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Bell,
  BellRing,
  CandlestickChart,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Crosshair,
  Eye,
  FileSpreadsheet,
  Filter,
  HelpCircle,
  Play,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Target,
  Trash2,
  X,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getContractSpec, getInstrumentMeta, INSTRUMENTS } from '../../shared/constants/index.ts';
import type {
  AdvancedSRReport,
  AdvancedSRZone,
  InstrumentSymbol,
  SRAccuracyBreakdownRow,
  SRAccuracyStats,
  SRScreenerResponse,
  SRSignalHistoryRecord,
  SRSignalQualityGrade,
  SRZoneFreshness,
  SRZoneTier,
  SmartAlertStatus,
  SmartTradeSetupAlert,
  Timeframe,
} from '../../shared/types/index.ts';
import {
  classifySRRecordGrade,
  classifySRSetupGrade,
  computeSRAccuracyStats,
  doesRecordMatchGrades,
  doesSetupMatchSmartConfig,
  isStrictAPlusSRRecord,
  resolveEffectiveAllowedGrades,
} from '../../analysis/sr-signals/history.ts';
import {
  formatSRSetupKindLabel,
  isReversalOrRejectionKind,
} from '../../analysis/sr-signals/scoring.ts';
import { evaluateSetupExecutionEligibility } from '../../analysis/sr-signals/eligibility.ts';
import { isSetupMissedByPriceMove } from '../../monitoring/alerts/smart-alerts.ts';
import { apiFetch } from '../state/api-client.ts';
import { useTerminal } from '../state/terminal-context.tsx';
import {
  AdvancedSRChart,
  DEFAULT_SR_LAYERS,
} from './AdvancedSRChart.tsx';
import { GoogleSheetSyncPanel } from './GoogleSheetSyncPanel.tsx';
import { SRAllInstrumentsScreener } from './SRAllInstrumentsScreener.tsx';
import { SRSignalSettingsPanel } from './SRSignalSettingsPanel.tsx';
import type {
  FocusedGuideLine,
  FocusedSRSetup,
  SRLayerVisibility,
} from './sr-overlay-primitive.ts';

const SR_TIMEFRAMES: readonly Timeframe[] = ['1m', '5m', '15m', '30m', '1H', '4H', '1D'];
const SR_DISPLAY_STORAGE_KEY = 'gbt_sr_chart_display_v2';
const SR_VIEW_MODE_STORAGE_KEY = 'gbt_sr_view_mode_v1';
export const SR_UI_QUALITY_DISCLAIMER =
  'Confluence score is a rule-based quality rank, not win probability.';

type SRViewMode = 'simple' | 'pro';
type SRGradeViewFilter = 'engine' | 'ALL' | SRSignalQualityGrade;
type EvidenceTab = 'signals' | 'screener' | 'levels' | 'structure';

function gradeBadgeClass(grade: SRSignalQualityGrade): string {
  switch (grade) {
    case 'A+':
      return 'text-[#0ECB81]';
    case 'A':
      return 'text-[#38BDF8]';
    case 'B':
      return 'text-[#FBBF24]';
    case 'C':
      return 'text-[#C084FC]';
  }
}

function loadStoredViewMode(): SRViewMode {
  if (typeof window === 'undefined') return 'simple';
  try {
    const raw = window.localStorage.getItem(SR_VIEW_MODE_STORAGE_KEY);
    return raw === 'pro' ? 'pro' : 'simple';
  } catch {
    return 'simple';
  }
}

export function loadStoredSrLayers(_initialViewMode: SRViewMode = 'simple'): SRLayerVisibility {
  const fallbackLayers = DEFAULT_SR_LAYERS;
  if (typeof window === 'undefined') return { ...fallbackLayers };
  try {
    const raw = window.localStorage.getItem(SR_DISPLAY_STORAGE_KEY);
    if (!raw) return { ...fallbackLayers };
    const parsed = JSON.parse(raw) as Partial<SRLayerVisibility>;
    const next: SRLayerVisibility = { ...DEFAULT_SR_LAYERS };
    for (const key of Object.keys(DEFAULT_SR_LAYERS) as (keyof SRLayerVisibility)[]) {
      if (typeof parsed[key] === 'boolean') {
        next[key] = parsed[key] as boolean;
      }
    }
    return next;
  } catch {
    return { ...fallbackLayers };
  }
}

type MatrixTab =
  | 'all'
  | 'top_tier'
  | 'support'
  | 'resistance'
  | 'flips'
  | 'htf'
  | 'dynamic_vp'
  | 'fib_sessions'
  | 'pivots_round';

export function SupportResistancePage({
  onSwitchToChart,
}: {
  onSwitchToChart: (sym: InstrumentSymbol, tf: Timeframe) => void;
}) {
  const {
    symbol,
    timeframe,
    selectSymbol,
    selectTimeframe,
    quotes,
    snapshot,
    srReport,
    loadingSrReport,
    srReportError,
    refreshSrReport,
    timezone,
    smartAlerts,
    smartAlertConfig,
    refreshSmartAlerts,
    updateSmartAlertConfig,
    resetSmartAlertConfig,
    evaluateSmartAlerts,
    expireSmartAlert,
    clearSmartAlerts,
    srSignalHistory,
    srSheetStatus,
    refreshSRSignalHistory,
    clearSRSignalHistory,
    zoneAlerts,
    refreshZoneAlerts,
    toggleZoneAlert,
    removeZoneAlert,
    executeSmartSetupPaper,
    riskSnapshot,
    soundEnabled,
    setSoundEnabled,
    browserAlertsEnabled,
    setBrowserAlertsEnabled,
  } = useTerminal();

  const [refreshing, setRefreshing] = useState(false);

  const [viewMode, setViewMode] = useState<SRViewMode>(() => loadStoredViewMode());
  const [layers, setLayers] = useState<SRLayerVisibility>(() =>
    loadStoredSrLayers(loadStoredViewMode())
  );
  const [selectedZoneId, setSelectedZoneId] = useState<string | null>(null);
  const [focusedGuide, setFocusedGuide] = useState<FocusedGuideLine | null>(null);
  const [focusedSetup, setFocusedSetup] = useState<FocusedSRSetup | null>(null);
  const [focusNonce, setFocusNonce] = useState(0);
  const [focusSetupNonce, setFocusSetupNonce] = useState(0);
  const [evidenceTab, setEvidenceTab] = useState<EvidenceTab>('signals');
  const [matrixTab, setMatrixTab] = useState<MatrixTab>('all');
  const [zoneRoleFilter, setZoneRoleFilter] = useState<'all' | 'major' | 'minor'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [togglingAlertId, setTogglingAlertId] = useState<string | null>(null);
  const [alertTab, setAlertTab] = useState<SmartAlertStatus>('TRIGGERED');
  const userPickedAlertTabRef = useRef(false);
  const [alertsScopeAll, setAlertsScopeAll] = useState(false);
  const [gradeViewFilter, setGradeViewFilter] = useState<SRGradeViewFilter>('engine');
  const [showWatchesAndPast, setShowWatchesAndPast] = useState(false);
  const [showRejectedSetups, setShowRejectedSetups] = useState(false);
  const [expandedAlertIds, setExpandedAlertIds] = useState<Record<string, boolean>>({});
  const [accuracyBreakdownTab, setAccuracyBreakdownTab] = useState<
    'overview' | 'regime' | 'session' | 'freshness' | 'markets'
  >('overview');
  const [historySourceTab, setHistorySourceTab] = useState<'chart_replay' | 'live_ledger'>('chart_replay');
  const [historyOutcomeFilter, setHistoryOutcomeFilter] = useState<
    | 'ALL'
    | 'WIN'
    | 'TP2'
    | 'LOSS'
    | 'EXPIRED'
    | 'PENDING_FILL'
    | 'OPEN'
    | 'MISSED'
    | 'CANCELLED_INVALIDATED'
  >('ALL');
  const [historyAllMarkets, setHistoryAllMarkets] = useState(false);
  const [showAlertConfig, setShowAlertConfig] = useState(false);
  const [showSheetPanel, setShowSheetPanel] = useState(false);
  const [showEvidenceSection, setShowEvidenceSection] = useState(true);
  const [showValidationSection, setShowValidationSection] = useState(true);
  const [scanningAlerts, setScanningAlerts] = useState(false);
  const [screenerData, setScreenerData] = useState<SRScreenerResponse | null>(null);
  const [scanningScreener, setScanningScreener] = useState(false);
  const [riskPercentChoice, setRiskPercentChoice] = useState<number>(
    () => riskSnapshot?.settings.riskPerTradePercent ?? 0.5
  );
  const [executingSetupId, setExecutingSetupId] = useState<string | null>(null);
  const [setupFeedback, setSetupFeedback] = useState<{
    id: string;
    ok: boolean;
    message: string;
  } | null>(null);
  const [alertUiNotice, setAlertUiNotice] = useState<string | null>(null);

  const chartSectionRef = useRef<HTMLDivElement | null>(null);
  const evidenceSectionRef = useRef<HTMLElement | null>(null);
  const sheetSectionRef = useRef<HTMLDivElement | null>(null);
  const prevSymbolTfRef = useRef<{ symbol: InstrumentSymbol; timeframe: Timeframe }>({
    symbol,
    timeframe,
  });

  const refreshScreenerSnapshot = useCallback(async () => {
    try {
      const res = await apiFetch('/api/sr/screener');
      if (res.ok) {
        const data = (await res.json()) as SRScreenerResponse;
        setScreenerData(data);
      }
    } catch {
      // ignore background fetch error
    }
  }, []);

  const handleScanAllMarkets = useCallback(async (targetTimeframes?: Timeframe[]) => {
    setScanningScreener(true);
    try {
      const res = await apiFetch('/api/sr/screener/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          timeframes:
            targetTimeframes && targetTimeframes.length > 0
              ? targetTimeframes
              : ['5m', '15m', '1H', '4H'],
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as SRScreenerResponse;
        setScreenerData(data);
        await refreshSmartAlerts();
      }
    } finally {
      setScanningScreener(false);
    }
  }, [refreshSmartAlerts]);

  useEffect(() => {
    void refreshZoneAlerts();
    void refreshSmartAlerts();
    void refreshSRSignalHistory();
    void refreshScreenerSnapshot();
  }, [refreshZoneAlerts, refreshSmartAlerts, refreshSRSignalHistory, refreshScreenerSnapshot]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(SR_DISPLAY_STORAGE_KEY, JSON.stringify(layers));
    } catch {
      // ignore storage quota errors
    }
  }, [layers]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(SR_VIEW_MODE_STORAGE_KEY, viewMode);
    } catch {
      // ignore storage quota errors
    }
  }, [viewMode]);

  const handleRefreshReport = useCallback(
    async (force = true) => {
      setRefreshing(true);
      try {
        await refreshSrReport(force);
      } finally {
        setRefreshing(false);
      }
    },
    [refreshSrReport]
  );

  useEffect(() => {
    const prev = prevSymbolTfRef.current;
    const changedMarket = prev.symbol !== symbol || prev.timeframe !== timeframe;
    prevSymbolTfRef.current = { symbol, timeframe };
    setSelectedZoneId(null);
    setFocusedGuide(null);
    setFocusedSetup((current) => {
      if (!current) return null;
      if (current.symbol && current.symbol === symbol && current.timeframe === timeframe) {
        return current;
      }
      return changedMarket ? null : current;
    });
  }, [symbol, timeframe]);

  const handleToggleLayer = (key: keyof SRLayerVisibility) => {
    setLayers((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleSetLayer = (key: keyof SRLayerVisibility, value: boolean) => {
    setLayers((prev) => ({ ...prev, [key]: value }));
  };

  const handleSetAllLayers = (enabled: boolean) => {
    setLayers(() => {
      const next: SRLayerVisibility = { ...DEFAULT_SR_LAYERS };
      for (const k of Object.keys(DEFAULT_SR_LAYERS) as (keyof SRLayerVisibility)[]) {
        next[k] = enabled;
      }
      return next;
    });
  };

  const handleApplyPreset = (presetLayers: SRLayerVisibility) => {
    setLayers({ ...presetLayers });
  };

  const scrollToChart = useCallback(() => {
    if (typeof window === 'undefined') return;
    window.requestAnimationFrame(() => {
      chartSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }, []);

  const handleFocusZone = (zone: AdvancedSRZone) => {
    setSelectedZoneId(zone.id);
    setFocusNonce((n) => n + 1);
    scrollToChart();
  };

  const handleFocusGuide = (price: number | null | undefined, label: string, color?: string) => {
    if (price === null || price === undefined || !Number.isFinite(price) || price <= 0) return;
    setFocusedGuide((prev) =>
      prev && prev.label === label && Math.abs(prev.price - price) < 1e-8
        ? null
        : { price, label, color }
    );
  };

  const handleFocusSmartSetup = (setup: SmartTradeSetupAlert) => {
    const isTogglingOff = focusedSetup?.id === setup.id;
    if (!isTogglingOff) {
      if (setup.symbol !== symbol) selectSymbol(setup.symbol);
      if (setup.timeframe !== timeframe) selectTimeframe(setup.timeframe);
    }
    const entryMs = setup.retestTime ?? setup.triggeredAt ?? setup.breakoutTime ?? setup.detectedAt;
    const nextSetup: FocusedSRSetup = {
      id: setup.id,
      symbol: setup.symbol,
      timeframe: setup.timeframe,
      label: setup.sourceLabel,
      direction: setup.direction,
      entryTimeSec: Math.floor(entryMs / 1000),
      exitTimeSec: setup.expiredAt ? Math.floor(setup.expiredAt / 1000) : null,
      entryPrice: setup.entryPrice,
      entryZone: setup.entryZone,
      stopLoss: setup.stopLoss,
      tp1: setup.tp1,
      tp2: setup.tp2,
      riskRewardRatio: setup.riskRewardRatio,
      netRiskRewardRatio: setup.netRiskRewardRatio,
      estimatedCostR: setup.estimatedCostR,
      setupKindLabel: formatSRSetupKindLabel(setup.setupKind),
      outcomeLabel: setup.stage.replace(/_/g, ' '),
    };
    setFocusedSetup((prev) => (prev && prev.id === nextSetup.id ? null : nextSetup));
    setFocusSetupNonce((n) => n + 1);
    if (!isTogglingOff) scrollToChart();
  };

  const handleFocusHistoryRecord = (rec: SRSignalHistoryRecord) => {
    const isTogglingOff = focusedSetup?.id === rec.id;
    if (!isTogglingOff) {
      if (rec.symbol !== symbol) selectSymbol(rec.symbol);
      if (rec.timeframe !== timeframe) selectTimeframe(rec.timeframe);
    }
    const nextSetup: FocusedSRSetup = {
      id: rec.id,
      symbol: rec.symbol,
      timeframe: rec.timeframe,
      label: rec.sourceLabel,
      direction: rec.direction,
      entryTimeSec: Math.floor(rec.entryTime / 1000),
      exitTimeSec: rec.exitTime ? Math.floor(rec.exitTime / 1000) : null,
      entryPrice: rec.entryPrice,
      entryZone: rec.entryZone,
      stopLoss: rec.stopLoss,
      tp1: rec.tp1,
      tp2: rec.tp2,
      riskRewardRatio: rec.riskRewardRatio,
      netRiskRewardRatio: rec.netRiskRewardRatio,
      estimatedCostR: rec.estimatedCostR,
      setupKindLabel: formatSRSetupKindLabel(rec.setupKind),
      outcomeLabel: rec.outcome.replace(/_/g, ' '),
    };
    setFocusedSetup((prev) => (prev && prev.id === nextSetup.id ? null : nextSetup));
    setFocusSetupNonce((n) => n + 1);
    if (!isTogglingOff) scrollToChart();
  };

  const handleToggleZoneAlert = async (zone: AdvancedSRZone) => {
    setTogglingAlertId(zone.id);
    try {
      await toggleZoneAlert({
        symbol: zone.symbol,
        timeframe: zone.timeframe,
        zoneId: zone.id,
        label: zone.label,
        kind: zone.kind,
        upper: zone.upper,
        lower: zone.lower,
        midpoint: zone.midpoint,
      });
    } finally {
      setTogglingAlertId(null);
    }
  };

  const handleToggleBrowserAlerts = async () => {
    setAlertUiNotice(null);
    if (typeof Notification === 'undefined') {
      setAlertUiNotice('Browser notifications are unavailable in this browser.');
      return;
    }
    if (Notification.permission === 'granted') {
      setBrowserAlertsEnabled(!browserAlertsEnabled);
      return;
    }
    const perm = await Notification.requestPermission();
    setBrowserAlertsEnabled(perm === 'granted');
    if (perm !== 'granted') {
      setAlertUiNotice('Browser notification permission was denied.');
    }
  };

  const handleExecutePaperSetup = async (setup: SmartTradeSetupAlert) => {
    setExecutingSetupId(setup.id);
    setSetupFeedback(null);
    try {
      const res = await executeSmartSetupPaper(setup);
      setSetupFeedback({
        id: setup.id,
        ok: res.success,
        message: res.success
          ? 'Sent to Paper Trading.'
          : res.error || 'Risk engine rejected setup.',
      });
    } finally {
      setExecutingSetupId(null);
    }
  };

  const activeReport =
    srReport && srReport.symbol === symbol && srReport.timeframe === timeframe ? srReport : null;
  const loading = loadingSrReport && !activeReport;
  const errorMsg = srReportError && !activeReport ? srReportError : null;

  const isSimple = viewMode === 'simple';
  const liveQuote = quotes[symbol];
  const livePrice =
    liveQuote?.price && Number.isFinite(liveQuote.price)
      ? liveQuote.price
      : (activeReport?.currentPrice ?? 0);

  const liveRoom = useMemo(() => {
    if (!activeReport || !Number.isFinite(livePrice) || livePrice <= 0) {
      return {
        supportPct: activeReport?.roomToSupportPercent ?? null,
        resistancePct: activeReport?.roomToResistancePercent ?? null,
        rrRoom: activeReport?.rrRoomRatio ?? null,
      };
    }
    const sup = activeReport.nearestSupport;
    const res = activeReport.nearestResistance;
    const supportPct = sup
      ? Number(((Math.max(0, livePrice - sup.proximal) / livePrice) * 100).toFixed(2))
      : null;
    const resistancePct = res
      ? Number(((Math.max(0, res.proximal - livePrice) / livePrice) * 100).toFixed(2))
      : null;
    const rrRoom =
      sup && res && livePrice > sup.proximal && res.proximal > livePrice
        ? Number(((res.proximal - livePrice) / Math.max(1e-9, livePrice - sup.proximal)).toFixed(2))
        : activeReport.rrRoomRatio;
    return { supportPct, resistancePct, rrRoom };
  }, [activeReport, livePrice]);

  const liveChartCandles = useMemo(() => {
    if (!snapshot || snapshot.symbol !== symbol || snapshot.timeframe !== timeframe) return undefined;
    return snapshot.candles;
  }, [snapshot, symbol, timeframe]);

  const computeSetupSizing = useCallback(
    (setup: SmartTradeSetupAlert) => {
      const equity = riskSnapshot?.currentEquity ?? 10000;
      const riskUsd = equity * (riskPercentChoice / 100);
      const spec = getContractSpec(setup.symbol);
      const stopDist = Math.abs(setup.entryPrice - setup.stopLoss);
      const riskPerLot = stopDist > 0 ? (stopDist / spec.tickSize) * spec.tickValuePerLot : 0;
      const rawLots = riskPerLot > 0 ? riskUsd / riskPerLot : spec.minVolume;
      const clampedLots = Math.max(
        spec.minVolume,
        Math.min(spec.maxVolume, Math.round(rawLots / spec.volumeStep) * spec.volumeStep)
      );
      return {
        equity,
        riskUsd: Number(riskUsd.toFixed(2)),
        lots: Number(clampedLots.toFixed(4)),
        unitLabel: spec.assetClass === 'CRYPTO' ? 'units' : 'lots',
      };
    },
    [riskSnapshot, riskPercentChoice]
  );

  const precision = getInstrumentMeta(symbol).pricePrecision;
  const fmtPrice = (val: number | null | undefined) =>
    val === null || val === undefined || !Number.isFinite(val) ? '—' : val.toFixed(precision);

  const fmtTime = (sec: number | null) => {
    if (!sec) return '—';
    try {
      return new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(sec * 1000));
    } catch {
      return '—';
    }
  };

  const filteredZones = useMemo(() => {
    if (!activeReport) return [];
    const q = searchQuery.trim().toLowerCase();
    return activeReport.zones.filter((z) => {
      const effectiveRole = z.zoneRole ?? (z.tier === 'S' || z.tier === 'A' ? 'major' : 'minor');
      if (zoneRoleFilter !== 'all' && effectiveRole !== zoneRoleFilter) return false;
      if (matrixTab === 'top_tier' && z.tier !== 'S' && z.tier !== 'A') return false;
      if (matrixTab === 'support' && z.kind !== 'support') return false;
      if (matrixTab === 'resistance' && z.kind !== 'resistance') return false;
      if (matrixTab === 'flips' && !z.isFlip) return false;
      if (
        matrixTab === 'htf' &&
        !z.timeframes.some((tf) => tf === '1H' || tf === '4H' || tf === '1D')
      ) {
        return false;
      }
      if (q.length > 0) {
        const hay = `${z.label} ${z.status} ${z.tier} ${effectiveRole} ${z.freshness} ${z.lastReactionType} ${z.confluenceSources.join(' ')} ${z.timeframes.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [activeReport, matrixTab, zoneRoleFilter, searchQuery]);

  const selectedZone = useMemo(
    () => activeReport?.zones.find((z) => z.id === selectedZoneId) ?? null,
    [activeReport, selectedZoneId]
  );

  const flipCount = useMemo(
    () => activeReport?.zones.filter((z) => z.isFlip).length ?? 0,
    [activeReport]
  );

  const topTierCount = useMemo(
    () => activeReport?.zones.filter((z) => z.tier === 'S' || z.tier === 'A').length ?? 0,
    [activeReport]
  );

  const armedAlertIds = useMemo(
    () => new Set(zoneAlerts.filter((z) => z.triggeredAt === null).map((z) => z.zoneId)),
    [zoneAlerts]
  );

  const simpleTierWord = (tier: SRZoneTier | string) =>
    tier === 'S' ? 'Top Level' : tier === 'A' ? 'Strong' : tier === 'B' ? 'Moderate' : tier === 'TL' ? 'Trendline' : 'Light';

  const activeEngineGrades = useMemo(
    () => resolveEffectiveAllowedGrades(smartAlertConfig),
    [smartAlertConfig]
  );

  const setupPassesQualityFilter = useCallback(
    (setup: SmartTradeSetupAlert) => {
      if (gradeViewFilter === 'ALL') return true;
      if (gradeViewFilter !== 'engine') {
        return classifySRSetupGrade(setup) === gradeViewFilter;
      }
      return doesSetupMatchSmartConfig(setup, smartAlertConfig);
    },
    [gradeViewFilter, smartAlertConfig]
  );

  const recordPassesQualityFilter = useCallback(
    (rec: SRSignalHistoryRecord) => {
      if (gradeViewFilter === 'ALL') return true;
      if (gradeViewFilter !== 'engine') {
        return classifySRRecordGrade(rec) === gradeViewFilter;
      }
      if (smartAlertConfig.strictAPlusMode !== false) {
        return isStrictAPlusSRRecord(rec);
      }
      const minScore =
        typeof smartAlertConfig.retestMinConfirmScore === 'number'
          ? smartAlertConfig.retestMinConfirmScore
          : 0;
      return doesRecordMatchGrades(rec, activeEngineGrades, minScore);
    },
    [gradeViewFilter, smartAlertConfig, activeEngineGrades]
  );

  const isStrictAPlusFilterActive =
    (gradeViewFilter === 'engine' && smartAlertConfig.strictAPlusMode !== false) ||
    gradeViewFilter === 'A+';

  const syncedSmartAlerts = useMemo(() => {
    const now = Date.now();
    return smartAlerts.map((alert) => {
      const symPrice = quotes[alert.symbol]?.price;
      if (
        symPrice &&
        Number.isFinite(symPrice) &&
        alert.status === 'TRIGGERED' &&
        alert.stage === 'RETEST_CONFIRMED' &&
        isSetupMissedByPriceMove(alert, symPrice, now)
      ) {
        return {
          ...alert,
          status: 'EXPIRED' as const,
          confirmationStatusLabel: 'Missed (Price Moved)',
          expiryReason: 'Missed (Price Moved): price moved too far from the entry zone.',
        };
      }
      return alert;
    });
  }, [smartAlerts, quotes]);

  const livePriceActionSummary = useMemo(() => {
    if (!activeReport) return null;
    const pFmt = (v: number | null | undefined) =>
      v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(precision);

    const now = Date.now();
    const mergedByDedupe = new Map<string, SmartTradeSetupAlert>();
    for (const s of activeReport.smartSetups ?? []) {
      mergedByDedupe.set(s.dedupeKey, s);
    }
    for (const liveAlert of syncedSmartAlerts) {
      if (liveAlert.symbol === symbol && liveAlert.timeframe === timeframe) {
        mergedByDedupe.set(liveAlert.dedupeKey, liveAlert);
      }
    }

    const candidates = Array.from(mergedByDedupe.values()).map((s) => {
      if (
        s.status === 'TRIGGERED' &&
        s.stage === 'RETEST_CONFIRMED' &&
        Number.isFinite(livePrice) &&
        livePrice > 0 &&
        isSetupMissedByPriceMove(s, livePrice, now)
      ) {
        return {
          ...s,
          status: 'EXPIRED' as const,
          confirmationStatusLabel: 'Missed (Price Moved)',
          expiryReason: 'Missed (Price Moved): price moved too far from the entry zone.',
        };
      }
      return s;
    });

    const activeSetups = candidates.filter(
      (s) => s.status !== 'EXPIRED' && setupPassesQualityFilter(s)
    );
    const retestSetup = activeSetups.find((s) => s.stage === 'RETEST_CONFIRMED');
    const breakoutSetup = activeSetups.find((s) => s.stage === 'BREAKOUT_CONFIRMED');
    const approachSetup = activeSetups.find((s) => s.stage === 'APPROACH');

    if (retestSetup) {
      const isBuy = retestSetup.direction === 'BUY';
      const isBounce = isReversalOrRejectionKind(retestSetup.setupKind);
      const setupLabel = formatSRSetupKindLabel(retestSetup.setupKind);
      const grade = classifySRSetupGrade(retestSetup);
      const netRrText =
        retestSetup.netRiskRewardRatio !== undefined
          ? ` · Net 1:${retestSetup.netRiskRewardRatio.toFixed(2)}`
          : '';
      return {
        badge: isBuy
          ? `BUY · Grade ${grade} · ${isSimple ? 'CONFIRMED' : retestSetup.overextensionReason ?? setupLabel.toUpperCase()}`
          : `SELL · Grade ${grade} · ${isSimple ? 'CONFIRMED' : retestSetup.overextensionReason ?? setupLabel.toUpperCase()}`,
        tone: isBuy ? ('bull' as const) : ('bear' as const),
        setup: retestSetup,
        headline: isBounce
          ? isBuy
            ? `${setupLabel}: Support held near ${pFmt(retestSetup.entryPrice)} — buyers confirmed upward reaction.`
            : `${setupLabel}: Resistance held near ${pFmt(retestSetup.entryPrice)} — sellers confirmed downward rejection.`
          : isBuy
            ? `${setupLabel}: Price confirmed support above ${pFmt(retestSetup.entryZone.upper)} with bullish displacement.`
            : `${setupLabel}: Price confirmed resistance below ${pFmt(retestSetup.entryZone.lower)} with bearish displacement.`,
        detail: `Entry ${pFmt(retestSetup.entryPrice)} · Stop Loss ${pFmt(retestSetup.stopLoss)} · Target 1 ${pFmt(retestSetup.tp1)} (Gross 1:${retestSetup.riskRewardRatio.toFixed(2)}${netRrText})`,
      };
    }

    if (breakoutSetup) {
      const isBuy = breakoutSetup.direction === 'BUY';
      const watchReason = breakoutSetup.overextensionReason ?? 'WAITING FOR PULLBACK';
      const groupedNote =
        breakoutSetup.breachedLevels && breakoutSetup.breachedLevels.length > 1
          ? ` (${breakoutSetup.breachedLevels.length} grouped zones)`
          : '';
      return {
        badge: isBuy
          ? `${watchReason} · BUY WATCH`
          : `${watchReason} · SELL WATCH`,
        tone: 'warn' as const,
        setup: breakoutSetup,
        headline:
          watchReason === 'CONFIRMATION PENDING'
            ? `Price pulled into broken zone${groupedNote} around ${pFmt(breakoutSetup.entryPrice)} — waiting for fresh ${isBuy ? 'bullish' : 'bearish'} confirmation.`
            : isBuy
              ? `Price broke higher above ${pFmt(breakoutSetup.entryPrice)}${groupedNote} — wait for a safe pullback instead of chasing.`
              : `Price broke lower below ${pFmt(breakoutSetup.entryPrice)}${groupedNote} — wait for a safe bounce retest instead of chasing.`,
        detail: `Watch pullback zone ${pFmt(breakoutSetup.entryZone.lower)}–${pFmt(breakoutSetup.entryZone.upper)} before entering.`,
      };
    }

    if (approachSetup) {
      const isBuy = approachSetup.direction === 'BUY';
      return {
        badge: isBuy ? 'GETTING CLOSE · SUPPORT' : 'GETTING CLOSE · RESISTANCE',
        tone: 'info' as const,
        setup: approachSetup,
        headline: isBuy
          ? `Price is close to ${simpleTierWord(approachSetup.levelTier).toLowerCase()} Support around ${pFmt(approachSetup.entryPrice)}.`
          : `Price is close to ${simpleTierWord(approachSetup.levelTier).toLowerCase()} Resistance around ${pFmt(approachSetup.entryPrice)}.`,
        detail: isBuy
          ? 'Wait for a clean green bounce candle before buying.'
          : 'Wait for a clean red rejection candle before selling.',
      };
    }

    const recentMissed = candidates.find(
      (s) =>
        s.status === 'EXPIRED' &&
        s.stage === 'RETEST_CONFIRMED' &&
        (s.expiryReason?.includes('Missed') || s.confirmationStatusLabel.includes('Missed'))
    );

    const sup = activeReport.nearestSupport;
    const res = activeReport.nearestResistance;
    return {
      badge: isSimple ? 'WAIT — NO TRADE' : activeReport.marketPosition.toUpperCase(),
      tone: 'neutral' as const,
      setup: null as SmartTradeSetupAlert | null,
      headline: recentMissed
        ? `Previous ${recentMissed.direction} signal was missed (price already moved away from entry). Wait for the next setup.`
        : sup && res
          ? `Price is in the middle between Support (${pFmt(sup.proximal)}) and Resistance (${pFmt(res.proximal)}).`
          : sup
            ? `Nearest Support floor is at ${pFmt(sup.proximal)}.`
            : res
              ? `Nearest Resistance ceiling is at ${pFmt(res.proximal)}.`
              : 'Monitoring price for the next clear reaction at Support or Resistance.',
      detail: 'Wait until price reaches Support or Resistance — trading in the middle reduces accuracy.',
    };
  }, [activeReport, precision, isSimple, syncedSmartAlerts, symbol, timeframe, livePrice, setupPassesQualityFilter]);

  const scopedSmartAlerts = useMemo(
    () =>
      alertsScopeAll
        ? syncedSmartAlerts
        : syncedSmartAlerts.filter((a) => a.symbol === symbol && a.timeframe === timeframe),
    [alertsScopeAll, syncedSmartAlerts, symbol, timeframe]
  );

  const smartAlertCounts = useMemo(
    () => ({
      ACTIVE: scopedSmartAlerts.filter((a) => a.status === 'ACTIVE' && setupPassesQualityFilter(a)).length,
      TRIGGERED: scopedSmartAlerts.filter((a) => a.status === 'TRIGGERED' && setupPassesQualityFilter(a)).length,
      EXPIRED: scopedSmartAlerts.filter((a) => a.status === 'EXPIRED' && setupPassesQualityFilter(a)).length,
    }),
    [scopedSmartAlerts, setupPassesQualityFilter]
  );

  useEffect(() => {
    if (userPickedAlertTabRef.current) return;
    if (smartAlertCounts.TRIGGERED > 0) {
      setAlertTab('TRIGGERED');
    } else if (smartAlertCounts.ACTIVE > 0) {
      setAlertTab('ACTIVE');
    }
  }, [smartAlertCounts.TRIGGERED, smartAlertCounts.ACTIVE]);

  const effectiveAlertTab: SmartAlertStatus =
    isSimple && !showWatchesAndPast ? 'TRIGGERED' : alertTab;

  const visibleSmartAlerts = useMemo(
    () =>
      scopedSmartAlerts.filter(
        (a) => a.status === effectiveAlertTab && setupPassesQualityFilter(a)
      ),
    [scopedSmartAlerts, effectiveAlertTab, setupPassesQualityFilter]
  );

  const backtestHistoryRecords = useMemo(() => {
    const list = activeReport?.historicalSignals ?? [];
    return [...list].sort((a, b) => b.entryTime - a.entryTime);
  }, [activeReport]);

  const liveLedgerRecords = useMemo(() => {
    const scoped = historyAllMarkets
      ? srSignalHistory
      : srSignalHistory.filter((r) => r.symbol === symbol && r.timeframe === timeframe);
    return [...scoped].sort((a, b) => b.entryTime - a.entryTime);
  }, [historyAllMarkets, srSignalHistory, symbol, timeframe]);

  const rawHistoryList = useMemo(() => {
    return historySourceTab === 'chart_replay' ? backtestHistoryRecords : liveLedgerRecords;
  }, [historySourceTab, backtestHistoryRecords, liveLedgerRecords]);

  const filteredHistoryRecords = useMemo(() => {
    return rawHistoryList.filter((rec) => {
      if (!recordPassesQualityFilter(rec)) return false;
      if (historyOutcomeFilter === 'WIN') {
        return rec.outcome === 'TP1_HIT' || rec.outcome === 'TP2_HIT' || rec.outcome === 'BE_AFTER_TP1';
      }
      if (historyOutcomeFilter === 'TP2') return rec.outcome === 'TP2_HIT';
      if (historyOutcomeFilter === 'LOSS') return rec.outcome === 'SL_HIT';
      if (historyOutcomeFilter === 'EXPIRED') return rec.outcome === 'EXPIRED';
      if (historyOutcomeFilter === 'PENDING_FILL') return rec.outcome === 'PENDING_FILL';
      if (historyOutcomeFilter === 'OPEN') return rec.outcome === 'OPEN' || rec.outcome === 'TP1_HIT';
      if (historyOutcomeFilter === 'MISSED') return rec.outcome === 'MISSED';
      if (historyOutcomeFilter === 'CANCELLED_INVALIDATED') return rec.outcome === 'CANCELLED_INVALIDATED';
      return true;
    });
  }, [rawHistoryList, recordPassesQualityFilter, historyOutcomeFilter]);

  const activeAccuracyStats: SRAccuracyStats = useMemo(() => {
    if (historySourceTab === 'chart_replay') {
      if (isStrictAPlusFilterActive && activeReport?.strictAPlusAccuracy) {
        return activeReport.strictAPlusAccuracy;
      }
      if (gradeViewFilter === 'ALL' && activeReport?.historicalAccuracy) {
        return activeReport.historicalAccuracy;
      }
    }
    const scope = rawHistoryList.filter((r) => recordPassesQualityFilter(r));
    return computeSRAccuracyStats(scope);
  }, [rawHistoryList, isStrictAPlusFilterActive, gradeViewFilter, recordPassesQualityFilter, historySourceTab, activeReport]);

  const chartReport = useMemo(() => {
    if (!activeReport || gradeViewFilter === 'ALL') return activeReport;
    const filteredSetups = (activeReport.smartSetups ?? []).filter((s) =>
      setupPassesQualityFilter(s)
    );
    const filteredWatchlist = (activeReport.pullbackWatchlist ?? []).filter((s) =>
      setupPassesQualityFilter(s)
    );
    const histSignals = activeReport.historicalSignals ?? [];
    const earliestHistTimeSec =
      histSignals.length > 0
        ? Math.min(...histSignals.map((r) => Math.floor(r.entryTime / 1000)))
        : null;
    const allowedTimesSec = new Set(
      histSignals
        .filter((r) => recordPassesQualityFilter(r))
        .map((r) => Math.floor(r.entryTime / 1000))
    );
    for (const s of filteredSetups) {
      if (s.stage === 'RETEST_CONFIRMED') {
        const tSec = Math.floor((s.retestTime ?? s.triggeredAt ?? s.updatedAt) / 1000);
        if (tSec > 0) allowedTimesSec.add(tSec);
      }
    }
    const filteredMarkers = (activeReport.breakoutRetestMarkers ?? []).filter((mk) => {
      if (
        mk.kind === 'retest_confirmed' ||
        mk.kind === 'bounce_confirmed' ||
        mk.kind === 'tl_retest_confirmed'
      ) {
        if (allowedTimesSec.has(mk.time)) return true;
        if (earliestHistTimeSec !== null && mk.time >= earliestHistTimeSec) return false;
      }
      return true;
    });
    return {
      ...activeReport,
      smartSetups: filteredSetups,
      pullbackWatchlist: filteredWatchlist,
      breakoutRetestMarkers: filteredMarkers,
    };
  }, [activeReport, gradeViewFilter, setupPassesQualityFilter, recordPassesQualityFilter]);

  const priceCorridorPos = useMemo(() => {
    const sup = activeReport?.nearestSupport;
    const res = activeReport?.nearestResistance;
    if (!sup || !res || !Number.isFinite(livePrice) || res.proximal <= sup.proximal) {
      return null;
    }
    const span = res.proximal - sup.proximal;
    const pct = ((livePrice - sup.proximal) / span) * 100;
    return {
      pct: Math.max(2, Math.min(98, pct)),
      inMiddleWaitZone: pct >= 28 && pct <= 72,
      nearSupport: pct < 28,
      nearResistance: pct > 72,
    };
  }, [activeReport, livePrice]);

  const overviewSummary = useMemo(() => {
    const setups = activeReport?.smartSetups ?? [];
    const tradableCount = setups.filter(
      (s) => s.stage === 'RETEST_CONFIRMED' && s.status === 'TRIGGERED' && setupPassesQualityFilter(s)
    ).length;
    const watchCount =
      setups.filter(
        (s) =>
          (s.stage === 'BREAKOUT_CONFIRMED' || s.stage === 'APPROACH') &&
          s.status !== 'EXPIRED' &&
          setupPassesQualityFilter(s)
      ).length + (activeReport?.pullbackWatchlist?.length ?? 0);
    const displayOnlyCount = activeReport?.dynamicSummaries?.length ?? 0;

    const alignedLanes = (activeReport?.mtfLanes ?? []).filter((l) => {
      const combined = activeReport?.htfTrendContext?.combined;
      if (combined !== 'bullish' && combined !== 'bearish') return false;
      return l.trend === combined;
    }).length;

    const latestRec = [...(activeReport?.historicalSignals ?? [])]
      .sort((a, b) => b.entryTime - a.entryTime)
      .find((r) => Boolean(r.marketRegime));
    const currentRegime =
      activeReport?.marketRegimeDetail?.regimeClass ?? latestRec?.marketRegime ?? 'Transitional';
    const sessionBucket = activeReport?.marketRegimeDetail?.sessionBucket ?? null;

    return {
      tradableCount,
      watchCount,
      displayOnlyCount,
      alignedLanes,
      totalLanes: activeReport?.mtfLanes?.length ?? 0,
      currentRegime,
      sessionBucket,
    };
  }, [activeReport, setupPassesQualityFilter]);

  const directionalParitySummary = useMemo(() => {
    const scoped = rawHistoryList.filter((r) => recordPassesQualityFilter(r));
    const buyList = scoped.filter((r) => r.direction === 'BUY');
    const sellList = scoped.filter((r) => r.direction === 'SELL');
    return {
      buy: computeSRAccuracyStats(buyList),
      sell: computeSRAccuracyStats(sellList),
    };
  }, [rawHistoryList, recordPassesQualityFilter]);

  const handleScanSmartAlerts = async () => {
    setScanningAlerts(true);
    try {
      await evaluateSmartAlerts(symbol, timeframe);
      await handleRefreshReport(true);
      void refreshScreenerSnapshot();
    } finally {
      setScanningAlerts(false);
    }
  };

  const handleUpdateSmartConfig = async (partial: Partial<typeof smartAlertConfig>) => {
    await updateSmartAlertConfig(partial);
    void handleRefreshReport(true);
    void refreshScreenerSnapshot();
  };

  const handleResetSmartConfig = async () => {
    await resetSmartAlertConfig();
    await evaluateSmartAlerts(symbol, timeframe);
    await handleRefreshReport(true);
    void refreshScreenerSnapshot();
  };

  const handleJumpToSheetSettings = () => {
    setShowValidationSection(true);
    setShowSheetPanel(true);
    setShowAlertConfig(false);
    window.requestAnimationFrame(() => {
      sheetSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const handleJumpToAllInstrumentsScreener = () => {
    setShowEvidenceSection(true);
    setEvidenceTab('screener');
    window.requestAnimationFrame(() => {
      evidenceSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    if (!screenerData?.scannedAt && !scanningScreener) {
      void handleScanAllMarkets(['5m', '15m', '1H', '4H']);
    }
  };

  const fmtAlertMs = (ms: number | null | undefined) => {
    if (!ms) return '—';
    try {
      return new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(new Date(ms));
    } catch {
      return '—';
    }
  };

  const statusColor = (status: AdvancedSRZone['status']) => {
    switch (status) {
      case 'Swept & Reclaimed':
        return 'text-[#38BDF8]';
      case 'Flip Confirmed':
      case 'Retesting':
        return 'text-[#F59E0B]';
      case 'Rejected':
        return 'text-[#0ECB81]';
      case 'Broken':
        return 'text-[#F6465D]';
      case 'Near':
      case 'Touched':
        return 'text-[#38BDF8]';
      default:
        return 'text-[#C9D1D9]';
    }
  };

  const tierColor = (tier: SRZoneTier) => {
    switch (tier) {
      case 'S':
        return 'text-[#F59E0B] border-[#F59E0B]/60 bg-[#F59E0B]/10';
      case 'A':
        return 'text-[#38BDF8] border-[#38BDF8]/60 bg-[#38BDF8]/10';
      case 'B':
        return 'text-[#0ECB81] border-[#0ECB81]/50 bg-[#0ECB81]/10';
      default:
        return 'text-[#8B949E] border-[#222938] bg-[#0B0E14]';
    }
  };

  const freshnessColor = (freshness: SRZoneFreshness) => {
    switch (freshness) {
      case 'Fresh':
        return 'text-[#0ECB81]';
      case 'First Retest':
      case '1st Retest':
        return 'text-[#38BDF8]';
      case 'Retested':
        return 'text-[#7DD3FC]';
      case 'Frequently Tested':
        return 'text-[#F59E0B]';
      case 'Exhausted':
      case 'Invalidated':
        return 'text-[#F6465D]';
      default:
        return 'text-[#C9D1D9]';
    }
  };

  return (
    <div className="flex-1 overflow-y-auto bg-[#0B0E14] px-4 py-4 sm:px-6">
      <div className="mx-auto max-w-[1440px] space-y-4">
        {/* Top Workspace Control Bar */}
        <section className="flex flex-wrap items-center justify-between gap-3 border border-[#222938] bg-[#12161F] px-4 py-3">
          <div className="flex flex-wrap items-center gap-3">
            {/* Instrument Switcher */}
            <div className="flex items-center gap-1 rounded border border-[#222938] bg-[#0B0E14] p-0.5">
              {INSTRUMENTS.map((inst) => (
                <button
                  key={inst.symbol}
                  type="button"
                  onClick={() => selectSymbol(inst.symbol)}
                  className={`rounded px-2.5 py-1.5 font-mono text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    symbol === inst.symbol
                      ? 'bg-[#1C2638] text-[#38BDF8]'
                      : 'text-[#8B949E] hover:text-[#E6EDF3]'
                  }`}
                >
                  {inst.symbol}
                </button>
              ))}
            </div>

            {/* Timeframe Switcher */}
            <div className="flex items-center gap-1 rounded border border-[#222938] bg-[#0B0E14] p-0.5">
              {SR_TIMEFRAMES.map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => selectTimeframe(tf)}
                  className={`rounded px-2 py-1.5 font-mono text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    timeframe === tf
                      ? 'bg-[#1C2638] text-[#0ECB81]'
                      : 'text-[#8B949E] hover:text-[#E6EDF3]'
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>

            {activeReport && (
              <div className="flex items-center gap-2 font-mono text-xs text-[#8B949E] tabular-nums">
                <span className="font-semibold text-[#E6EDF3]">
                  {fmtPrice(livePrice)}
                </span>
                {!isSimple && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span title="Average True Range (14 candles)">
                      ATR {fmtPrice(activeReport.atr)}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span>
                      {activeReport.majorZonesCount ?? topTierCount} Major /{' '}
                      {activeReport.minorZonesCount ?? Math.max(0, activeReport.zones.length - topTierCount)} Minor
                    </span>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (evidenceTab === 'screener' && showEvidenceSection) {
                  setShowEvidenceSection(false);
                } else {
                  handleJumpToAllInstrumentsScreener();
                }
              }}
              className={`inline-flex items-center gap-1.5 border px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                evidenceTab === 'screener' && showEvidenceSection
                  ? 'border-[#38BDF8] bg-[#162032] text-[#38BDF8]'
                  : 'border-[#222938] bg-[#0B0E14] text-[#C9D1D9] hover:border-[#38BDF8] hover:text-white'
              }`}
            >
              <Filter className="h-3.5 w-3.5 text-[#38BDF8]" />
              <span>
                All-Market Screener
                {screenerData
                  ? ` (${screenerData.signals.filter((s) => s.status !== 'EXPIRED').length})`
                  : ''}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setShowAlertConfig((v) => !v)}
              className={`inline-flex items-center gap-1.5 border px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                showAlertConfig
                  ? 'border-[#38BDF8] bg-[#162032] text-[#38BDF8]'
                  : 'border-[#0ECB81]/50 bg-[#0ECB81]/10 text-[#0ECB81] hover:bg-[#0ECB81]/20'
              }`}
            >
              <SlidersHorizontal className="h-3.5 w-3.5" />
              <span>Signal Rules · {activeEngineGrades.join('/')}</span>
            </button>

            <button
              type="button"
              onClick={handleJumpToSheetSettings}
              className="inline-flex items-center gap-1.5 border border-[#222938] bg-[#0B0E14] px-3 py-1.5 text-xs font-medium text-[#C9D1D9] hover:border-[#38BDF8] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-[#0ECB81]" />
              <span>
                Sheet Sync{srSheetStatus?.enabled ? ` (${(srSheetStatus.allowedGrades ?? ['A+']).join('/')})` : ''}
              </span>
            </button>

            <div
              className="flex items-center border border-[#222938] bg-[#0B0E14] p-0.5 text-xs"
              title="Switch between Simple Easy Mode and Quant Researcher view"
            >
              <button
                type="button"
                onClick={() => {
                  setViewMode('simple');
                  setShowWatchesAndPast(false);
                  if (evidenceTab === 'structure') setEvidenceTab('signals');
                  if (
                    matrixTab === 'htf' ||
                    matrixTab === 'dynamic_vp' ||
                    matrixTab === 'fib_sessions' ||
                    matrixTab === 'pivots_round'
                  ) {
                    setMatrixTab('all');
                  }
                }}
                className={`px-3 py-1 font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  isSimple ? 'bg-[#1C2638] text-[#0ECB81]' : 'text-[#8B949E] hover:text-white'
                }`}
              >
                Trader View
              </button>
              <button
                type="button"
                onClick={() => setViewMode('pro')}
                className={`px-3 py-1 font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                  !isSimple ? 'bg-[#1C2638] text-[#38BDF8]' : 'text-[#8B949E] hover:text-white'
                }`}
              >
                Quant Researcher
              </button>
            </div>

            <button
              type="button"
              onClick={() => void handleRefreshReport(true)}
              disabled={refreshing || loading}
              className="flex items-center gap-1.5 border border-[#222938] bg-[#0B0E14] px-3 py-1.5 text-xs font-medium text-[#C9D1D9] hover:border-[#38BDF8] hover:text-white whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
            </button>

            {!isSimple && (
              <button
                type="button"
                onClick={() => onSwitchToChart(symbol, timeframe)}
                className="flex items-center gap-1.5 border border-[#38BDF8]/60 bg-[#162032] px-3 py-1.5 text-xs font-semibold text-[#38BDF8] hover:bg-[#1E2C45] whitespace-nowrap shrink-0 cursor-pointer"
              >
                <CandlestickChart className="h-3.5 w-3.5" />
                <span>Pro Chart</span>
              </button>
            )}
          </div>
        </section>

        {/* Unified Signal Grades & Rules Drawer (Accessible in both Trader & Quant View) */}
        {showAlertConfig && (
          <SRSignalSettingsPanel
            config={smartAlertConfig}
            symbol={symbol}
            timeframe={timeframe}
            scanning={scanningAlerts}
            soundEnabled={soundEnabled}
            browserAlertsEnabled={browserAlertsEnabled}
            onUpdateConfig={handleUpdateSmartConfig}
            onResetConfig={handleResetSmartConfig}
            onApplyAndRescan={handleScanSmartAlerts}
            onToggleSound={() => setSoundEnabled(!soundEnabled)}
            onToggleBrowserAlerts={() => void handleToggleBrowserAlerts()}
            onOpenSheetSettings={handleJumpToSheetSettings}
            onClose={() => setShowAlertConfig(false)}
          />
        )}

        {errorMsg && (
          <div className="border border-[#F6465D]/60 bg-[#F6465D]/10 px-4 py-2.5 text-xs text-[#F6465D]">
            {errorMsg}
          </div>
        )}

        {/* Section 1: Overview (Market, HTF Trend, MTF Alignment, Regime & Tradable vs Watch Summary) */}
        <section
          data-sr-section="overview"
          aria-label="Overview"
          className="space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border border-[#222938] bg-[#12161F] px-4 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-sm font-semibold text-[#E6EDF3]">
                01. Overview · {symbol} {timeframe}
              </h1>
              {activeReport?.htfTrendContext && (
                <span className="font-mono text-[11px] text-[#C9D1D9] tabular-nums">
                  HTF Trend: 1D {activeReport.htfTrendContext.daily.toUpperCase()} / 4H{' '}
                  {activeReport.htfTrendContext.h4.toUpperCase()} ({activeReport.htfTrendContext.combined.toUpperCase()})
                </span>
              )}
              <span className="font-mono text-[11px] text-[#8B949E] tabular-nums">
                · MTF Alignment: {overviewSummary.alignedLanes}/{overviewSummary.totalLanes} lanes
              </span>
              <span className="font-mono text-[11px] text-[#8B949E] tabular-nums">
                · Regime: <strong className="text-[#C9D1D9]">{overviewSummary.currentRegime}</strong>
                {overviewSummary.sessionBucket ? ` · Session: ${overviewSummary.sessionBucket}` : ''}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3 font-mono text-[11px] tabular-nums">
              <span className="text-[#0ECB81]">
                Tradable Ready: {overviewSummary.tradableCount}
              </span>
              <span className="text-[#F59E0B]">
                · Watch / Pending: {overviewSummary.watchCount}
              </span>
              <span className="text-[#8B949E]">
                · Display-Only Overlays: {overviewSummary.displayOnlyCount} (Dynamic EMA/VWAP)
              </span>
            </div>
          </div>

          {activeReport?.signalGenerationBlocked && (
            <div className="flex flex-wrap items-center justify-between gap-2 border border-[#F6465D]/60 bg-[#F6465D]/10 px-4 py-2.5 text-xs text-[#F6465D]">
              <div className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>
                  <strong>Signal Generation Blocked (Data Integrity Guard):</strong>{' '}
                  {activeReport.signalBlockReason ??
                    'Market data quality anomalies detected — confirmed S&R trade signals suspended until clean candles resume.'}
                </span>
              </div>
              {activeReport.dataQuality && (
                <span className="font-mono text-[10px] text-[#FCA5A5] tabular-nums">
                  Status: {activeReport.dataQuality.signalGenerationBlocked ? 'BLOCKED' : activeReport.dataQuality.healthy ? 'HEALTHY' : 'DEGRADED'} · Missing {activeReport.dataQuality.missingIntervalsCount} · Unaligned {activeReport.dataQuality.unalignedTimestampsCount ?? 0}
                </span>
              )}
            </div>
          )}

          {/* 4-Column Key Price Map */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div className="border border-[#222938] bg-[#12161F] px-4 py-3">
              <div className="flex items-center justify-between text-xs text-[#8B949E]">
                <span
                  className="inline-flex items-center gap-1"
                  title="Price floor below market where buyers historically stepped in"
                >
                  {isSimple ? 'Support (Price Floor)' : 'Nearest Support'}
                  <HelpCircle className="h-3 w-3 text-[#6E7681]" />
                </span>
                <ArrowDownRight className="h-3.5 w-3.5 text-[#0ECB81]" />
              </div>
              <div className="mt-1 flex items-baseline gap-2 font-mono text-base font-semibold text-[#0ECB81] tabular-nums">
                <span>
                  {activeReport?.nearestSupport ? fmtPrice(activeReport.nearestSupport.proximal) : '—'}
                </span>
                {activeReport?.nearestSupport && (
                  <span className="text-[11px] font-medium text-[#38BDF8]">
                    {isSimple
                      ? simpleTierWord(activeReport.nearestSupport.tier)
                      : `[${activeReport.nearestSupport.tier}] ${activeReport.nearestSupport.freshness}`}
                  </span>
                )}
              </div>
              <div className="mt-1 font-mono text-[11px] text-[#8B949E] tabular-nums truncate">
                {activeReport?.nearestSupport
                  ? isSimple
                    ? `${liveRoom.supportPct?.toFixed(2) ?? '0.00'}% below · Held ${activeReport.nearestSupport.holdRatePercent}% of tests`
                    : `-${liveRoom.supportPct?.toFixed(2) ?? '0.00'}% · Hold ${activeReport.nearestSupport.holdRatePercent}% · Inv ${fmtPrice(activeReport.nearestSupport.invalidationPrice)}`
                  : activeReport
                    ? 'No active support below price'
                    : 'Analyzing support...'}
              </div>
            </div>

            <div className="border border-[#222938] bg-[#12161F] px-4 py-3">
              <div className="flex items-center justify-between text-xs text-[#8B949E]">
                <span
                  className="inline-flex items-center gap-1"
                  title="Price ceiling above market where sellers historically stepped in"
                >
                  {isSimple ? 'Resistance (Price Ceiling)' : 'Nearest Resistance'}
                  <HelpCircle className="h-3 w-3 text-[#6E7681]" />
                </span>
                <ArrowUpRight className="h-3.5 w-3.5 text-[#F6465D]" />
              </div>
              <div className="mt-1 flex items-baseline gap-2 font-mono text-base font-semibold text-[#F6465D] tabular-nums">
                <span>
                  {activeReport?.nearestResistance
                    ? fmtPrice(activeReport.nearestResistance.proximal)
                    : '—'}
                </span>
                {activeReport?.nearestResistance && (
                  <span className="text-[11px] font-medium text-[#38BDF8]">
                    {isSimple
                      ? simpleTierWord(activeReport.nearestResistance.tier)
                      : `[${activeReport.nearestResistance.tier}] ${activeReport.nearestResistance.freshness}`}
                  </span>
                )}
              </div>
              <div className="mt-1 font-mono text-[11px] text-[#8B949E] tabular-nums truncate">
                {activeReport?.nearestResistance
                  ? isSimple
                    ? `${liveRoom.resistancePct?.toFixed(2) ?? '0.00'}% above · Held ${activeReport.nearestResistance.holdRatePercent}% of tests`
                    : `+${liveRoom.resistancePct?.toFixed(2) ?? '0.00'}% · Hold ${activeReport.nearestResistance.holdRatePercent}% · Inv ${fmtPrice(activeReport.nearestResistance.invalidationPrice)}`
                  : activeReport
                    ? 'No active resistance above price'
                    : 'Analyzing resistance...'}
              </div>
            </div>

            <div className="border border-[#222938] bg-[#12161F] px-4 py-3">
              <div
                className="flex items-center gap-1 text-xs text-[#8B949E]"
                title="Distance ratio from current price to Support vs Resistance; above 1:1.5 favors upside room"
              >
                <span>{isSimple ? 'Where Price Is Now' : 'Structure Position & S&R Corridor'}</span>
                <HelpCircle className="h-3 w-3 text-[#6E7681]" />
              </div>
              <div className="mt-1 text-sm font-semibold text-[#E6EDF3]">
                {activeReport ? activeReport.marketPosition : 'Loading...'}
              </div>
              <div className="mt-1 font-mono text-[11px] text-[#8B949E] tabular-nums truncate">
                {liveRoom.rrRoom !== null && liveRoom.rrRoom !== undefined
                  ? isSimple
                    ? `Upside room ${liveRoom.rrRoom.toFixed(1)}x vs floor risk · ${flipCount} flipped levels`
                    : `Room 1:${liveRoom.rrRoom.toFixed(2)} · ${flipCount} Flips · ${activeReport?.dealingRange ? activeReport.dealingRange.currentPosition.toUpperCase() : 'Range'}`
                  : `${flipCount} Role-Reversal Flips detected`}
              </div>
            </div>

            <div className="border border-[#222938] bg-[#12161F] px-4 py-3">
              <div className="flex items-center justify-between text-xs text-[#8B949E]">
                <span
                  className="inline-flex items-center gap-1"
                  title="POC (Point of Control) is the price where the heaviest trading volume took place"
                >
                  {isSimple ? 'Busiest Price Level' : 'Volume Profile (POC · pPOC · nPOC)'}
                  <HelpCircle className="h-3 w-3 text-[#6E7681]" />
                </span>
                {!isSimple && activeReport?.volumeProfile.volumeSource && (
                  <span className="font-mono text-[10px] text-[#8B949E]">
                    {activeReport.volumeProfile.volumeQuality === 'synthetic_range'
                      ? 'Synthetic Vol'
                      : activeReport.volumeProfile.volumeSource === 'exchange'
                        ? 'Exchange Vol'
                        : 'Est. Vol'}
                  </span>
                )}
              </div>
              <div className="mt-1 font-mono text-base font-semibold text-[#F59E0B] tabular-nums">
                {activeReport?.volumeProfile.poc
                  ? isSimple
                    ? fmtPrice(activeReport.volumeProfile.poc)
                    : `POC ${fmtPrice(activeReport.volumeProfile.poc)}`
                  : '—'}
              </div>
              <div className="mt-1 font-mono text-[11px] text-[#8B949E] tabular-nums truncate">
                {activeReport?.volumeProfile.val && activeReport?.volumeProfile.vah
                  ? isSimple
                    ? `Fair zone ${fmtPrice(activeReport.volumeProfile.val)}–${fmtPrice(activeReport.volumeProfile.vah)}`
                    : `VA ${fmtPrice(activeReport.volumeProfile.val)}–${fmtPrice(activeReport.volumeProfile.vah)}${activeReport.volumeProfile.priorDayPoc ? ` · pPOC ${fmtPrice(activeReport.volumeProfile.priorDayPoc)}` : ''}`
                  : 'Calculating volume distribution'}
              </div>
            </div>
          </div>
        </section>

        {/* Section 2: Active Setup (BUY / SELL / NO TRADE Banner, Safety Status, Chart & Invalidation) */}
        <section
          data-sr-section="active-setup"
          aria-label="Active Setup"
          className="space-y-3"
        >
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-xs">
          <h2 className="text-sm font-semibold text-[#E6EDF3]">
            02. Active Setup &amp; Price Action Chart
          </h2>
          <span className="text-[11px] text-[#8B949E]">
            {SR_UI_QUALITY_DISCLAIMER}
          </span>
        </div>

        {/* Action Card ("Your Trade Decision Right Now") + Visual Price Corridor Gauge */}
        {livePriceActionSummary && (() => {
          const activeSetupItem = livePriceActionSummary.setup;
          const activeEligibility = activeSetupItem
            ? evaluateSetupExecutionEligibility({
                setupKind:
                  activeSetupItem.stage === 'APPROACH'
                    ? 'approach_watch'
                    : activeSetupItem.setupKind,
                symbol: activeSetupItem.symbol,
                timeframe: activeSetupItem.timeframe,
                estimatedCostR: activeSetupItem.estimatedCostR,
                setup: activeSetupItem,
              })
            : null;
          const confirmationMs = activeSetupItem
            ? activeSetupItem.retestTime ??
              activeSetupItem.triggeredAt ??
              activeSetupItem.breakoutTime ??
              activeSetupItem.detectedAt
            : null;

          return (
          <div
            className={`border px-4 py-3 text-xs space-y-2.5 ${
              livePriceActionSummary.tone === 'bull'
                ? 'border-[#0ECB81]/50 bg-[#0ECB81]/8'
                : livePriceActionSummary.tone === 'bear'
                  ? 'border-[#F6465D]/50 bg-[#F6465D]/8'
                  : livePriceActionSummary.tone === 'warn'
                    ? 'border-[#F59E0B]/50 bg-[#F59E0B]/8'
                    : livePriceActionSummary.tone === 'info'
                      ? 'border-[#38BDF8]/50 bg-[#38BDF8]/8'
                      : 'border-[#222938] bg-[#12161F]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2.5">
                <span
                  className={`border px-2 py-0.5 font-mono text-[10px] font-bold whitespace-nowrap ${
                    livePriceActionSummary.tone === 'bull'
                      ? 'border-[#0ECB81]/60 bg-[#0ECB81]/15 text-[#0ECB81]'
                      : livePriceActionSummary.tone === 'bear'
                        ? 'border-[#F6465D]/60 bg-[#F6465D]/15 text-[#F6465D]'
                        : livePriceActionSummary.tone === 'warn'
                          ? 'border-[#F59E0B]/60 bg-[#F59E0B]/15 text-[#FBBF24]'
                          : livePriceActionSummary.tone === 'info'
                            ? 'border-[#38BDF8]/60 bg-[#38BDF8]/15 text-[#38BDF8]'
                            : 'border-[#2B3548] bg-[#0B0E14] text-[#C9D1D9]'
                  }`}
                >
                  {livePriceActionSummary.badge}
                </span>
                {activeEligibility && (
                  <span
                    className={`border px-2 py-0.5 font-mono text-[10px] font-bold whitespace-nowrap ${
                      activeEligibility.status === 'PAPER_ONLY'
                        ? 'border-[#38BDF8]/60 bg-[#162032] text-[#38BDF8]'
                        : activeEligibility.status === 'BLOCKED'
                          ? 'border-[#F6465D]/60 bg-[#F6465D]/15 text-[#F6465D]'
                          : 'border-[#8B949E]/50 bg-[#0B0E14] text-[#8B949E]'
                    }`}
                    title={activeEligibility.reason}
                  >
                    {activeEligibility.status === 'PAPER_ONLY'
                      ? 'PAPER ONLY · LIVE GUARDED'
                      : activeEligibility.status === 'BLOCKED'
                        ? 'BLOCKED · RESEARCH ONLY'
                        : activeEligibility.status.replace(/_/g, ' ')}
                  </span>
                )}
                <span className="font-semibold text-[#E6EDF3]">
                  {livePriceActionSummary.headline}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {activeSetupItem && (
                  <span className="font-mono text-[11px] text-[#C9D1D9] tabular-nums">
                    Quality Rank {activeSetupItem.confluenceScore}/100 · Inv{' '}
                    {fmtPrice(activeSetupItem.stopLoss)} · Confirmed {fmtAlertMs(confirmationMs)}
                  </span>
                )}
                {activeReport?.htfTrendContext && activeReport.htfTrendContext.combined !== 'unavailable' && (
                  <span className="border border-[#2B3548] bg-[#0B0E14] px-2 py-0.5 font-mono text-[10px] text-[#C9D1D9] tabular-nums">
                    HTF Closed · 1D {activeReport.htfTrendContext.daily.toUpperCase()} / 4H{' '}
                    {activeReport.htfTrendContext.h4.toUpperCase()}
                  </span>
                )}
                {(!isSimple || !livePriceActionSummary.setup) && (
                  <div className="font-mono text-[11px] text-[#C9D1D9] tabular-nums">
                    {livePriceActionSummary.detail}
                  </div>
                )}
              </div>
            </div>

            {/* Strict 3-Metric Separation: Zone Quality vs Setup Quality vs Empirical Win Probability */}
            {activeSetupItem && (
              <div className="grid grid-cols-1 gap-2 border-t border-[#222938]/80 pt-2 sm:grid-cols-3 font-mono text-[11px] tabular-nums">
                <div className="border border-[#222938] bg-[#0B0E14]/90 px-2.5 py-1.5">
                  <div className="font-sans text-[10px] text-[#8B949E]">
                    1. Zone Quality (Rule-Based Structure)
                  </div>
                  <div className="mt-0.5 font-semibold text-[#38BDF8]">
                    {activeSetupItem.zoneQualityScore ?? '—'}/100
                    {activeSetupItem.zoneFreshness ? (
                      <span className="ml-1.5 text-[10px] font-normal text-[#C9D1D9]">
                        · {activeSetupItem.zoneFreshness}
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="border border-[#222938] bg-[#0B0E14]/90 px-2.5 py-1.5">
                  <div className="font-sans text-[10px] text-[#8B949E]">
                    2. Setup Quality (Not Win Probability)
                  </div>
                  <div className="mt-0.5 font-semibold text-[#E6EDF3]">
                    {activeSetupItem.setupQualityScore ?? activeSetupItem.confluenceScore}/100
                    {activeSetupItem.setupState ? (
                      <span className="ml-1.5 text-[10px] font-normal text-[#0ECB81]">
                        · {activeSetupItem.setupState}
                      </span>
                    ) : null}
                  </div>
                </div>
                <div className="border border-[#222938] bg-[#0B0E14]/90 px-2.5 py-1.5">
                  <div className="font-sans text-[10px] text-[#8B949E]">
                    3. Empirical Win Probability (Historical OOS)
                  </div>
                  <div
                    className={`mt-0.5 font-semibold ${
                      activeSetupItem.statisticalEvidence?.status === 'VERIFIED'
                        ? 'text-[#0ECB81]'
                        : 'text-[#FBBF24]'
                    }`}
                    title={activeSetupItem.statisticalEvidence?.note}
                  >
                    {activeSetupItem.statisticalEvidence?.status === 'VERIFIED'
                      ? activeSetupItem.statisticalEvidence.label
                      : 'INSUFFICIENT HISTORICAL EVIDENCE'}
                  </div>
                </div>
              </div>
            )}

            {/* Block 1 Trade Plan Strip when an active or ready setup exists */}
            {isSimple && livePriceActionSummary.setup && (() => {
              const s = livePriceActionSummary.setup!;
              const sizing = computeSetupSizing(s);
              const tp1Usd = Number((sizing.riskUsd * s.riskRewardRatio).toFixed(2));
              const tp2Usd = Number((sizing.riskUsd * s.tp2RiskReward).toFixed(2));
              return (
                <div className="space-y-2.5 border-t border-[#222938]/80 pt-2.5">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 font-mono tabular-nums">
                    <div>
                      <div className="font-sans text-[10px] text-[#8B949E]">Entry Price</div>
                      <div className="text-sm font-semibold text-[#E6EDF3]">{fmtPrice(s.entryPrice)}</div>
                      <div className="text-[10px] text-[#8B949E]">
                        Zone {fmtPrice(s.entryZone.lower)}–{fmtPrice(s.entryZone.upper)}
                      </div>
                    </div>
                    <div>
                      <div className="font-sans text-[10px] text-[#8B949E]">Stop Loss</div>
                      <div className="text-sm font-semibold text-[#F6465D]">{fmtPrice(s.stopLoss)}</div>
                      <div className="text-[10px] text-[#F6465D]">
                        Risk -${sizing.riskUsd} ({sizing.lots} {sizing.unitLabel})
                      </div>
                    </div>
                    <div>
                      <div className="font-sans text-[10px] text-[#8B949E]">Target 1</div>
                      <div className="text-sm font-semibold text-[#0ECB81]">{fmtPrice(s.tp1)}</div>
                      <div className="text-[10px] text-[#0ECB81]">
                        +${tp1Usd} (1:{s.riskRewardRatio.toFixed(2)} R:R)
                      </div>
                    </div>
                    <div>
                      <div className="font-sans text-[10px] text-[#8B949E]">Target 2</div>
                      <div className="text-sm font-semibold text-[#38BDF8]">{fmtPrice(s.tp2)}</div>
                      <div className="text-[10px] text-[#38BDF8]">
                        +${tp2Usd} (1:{s.tp2RiskReward.toFixed(2)} R:R)
                      </div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-sans text-[11px] text-[#8B949E]">
                      {simpleTierWord(s.levelTier)} level · {s.mtfTrend === 'consolidation' ? 'Range' : `${s.mtfTrend} HTF trend`}
                    </span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleFocusSmartSetup(s)}
                        className="border border-[#222938] bg-[#0B0E14] px-3 py-1 text-[11px] font-sans text-[#C9D1D9] hover:border-[#38BDF8] hover:text-white cursor-pointer"
                      >
                        {focusedSetup?.id === s.id ? 'Hide on Chart' : 'Show on Chart'}
                      </button>
                      {s.stage === 'RETEST_CONFIRMED' && s.status === 'TRIGGERED' && (
                        activeEligibility?.paperAllowed ? (
                          <button
                            type="button"
                            disabled={executingSetupId === s.id}
                            onClick={() => void handleExecutePaperSetup(s)}
                            className="border border-[#0ECB81]/60 bg-[#0ECB81]/15 px-3 py-1 text-[11px] font-sans font-semibold text-[#0ECB81] hover:bg-[#0ECB81]/25 cursor-pointer disabled:opacity-50"
                          >
                            {executingSetupId === s.id ? 'Sending...' : 'Send to Paper Trade'}
                          </button>
                        ) : (
                          <span
                            title={activeEligibility?.reason}
                            className="border border-[#F6465D]/50 bg-[#F6465D]/10 px-2.5 py-1 text-[11px] font-mono text-[#F6465D]"
                          >
                            Blocked from Execution ({activeEligibility?.status ?? 'BLOCKED'})
                          </span>
                        )
                      )}
                    </div>
                  </div>
                </div>
              );
            })()}

            {priceCorridorPos && activeReport?.nearestSupport && activeReport?.nearestResistance && (
              <div className="border-t border-[#222938]/70 pt-2">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] tabular-nums">
                  <button
                    type="button"
                    onClick={() => handleFocusZone(activeReport.nearestSupport!)}
                    className="text-[#0ECB81] hover:underline cursor-pointer"
                  >
                    {isSimple
                      ? `SUPPORT FLOOR @ ${fmtPrice(activeReport.nearestSupport.proximal)} (-${liveRoom.supportPct?.toFixed(2) ?? '0.00'}%)`
                      : `BUY ZONE · ${activeReport.nearestSupport.tier}-Tier Support @ ${fmtPrice(activeReport.nearestSupport.proximal)} (-${liveRoom.supportPct?.toFixed(2) ?? '0.00'}%)`}
                  </button>
                  <span className="text-[#8B949E]">
                    {priceCorridorPos.inMiddleWaitZone
                      ? isSimple
                        ? 'Middle Zone — Wait Here, Best Trades Start at Top or Bottom'
                        : 'No-Trade Middle Zone — Wait for Price to Reach Support or Resistance'
                      : priceCorridorPos.nearSupport
                        ? 'Inside / Near Support Buy Zone'
                        : 'Inside / Near Resistance Sell Zone'}
                  </span>
                  <button
                    type="button"
                    onClick={() => handleFocusZone(activeReport.nearestResistance!)}
                    className="text-[#F6465D] hover:underline cursor-pointer"
                  >
                    {isSimple
                      ? `RESISTANCE CEILING @ ${fmtPrice(activeReport.nearestResistance.proximal)} (+${liveRoom.resistancePct?.toFixed(2) ?? '0.00'}%)`
                      : `SELL ZONE · ${activeReport.nearestResistance.tier}-Tier Resistance @ ${fmtPrice(activeReport.nearestResistance.proximal)} (+${liveRoom.resistancePct?.toFixed(2) ?? '0.00'}%)`}
                  </button>
                </div>
                <div className="relative h-2 w-full bg-[#0B0E14] border border-[#222938]">
                  <div className="absolute inset-y-0 left-0 w-[26%] bg-[#0ECB81]/25" />
                  <div className="absolute inset-y-0 right-0 w-[26%] bg-[#F6465D]/25" />
                  <div
                    className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 border border-[#0B0E14] bg-[#38BDF8]"
                    style={{ left: `${priceCorridorPos.pct}%` }}
                    title={`Current Price ${fmtPrice(livePrice)}`}
                  />
                </div>
              </div>
            )}
          </div>
          );
        })()}

        {/* Block 2: Dominant Focal Anchor: Clean S&R Chart */}
        <div ref={chartSectionRef}>
          <AdvancedSRChart
            symbol={symbol}
            timeframe={timeframe}
            report={chartReport}
            liveCandles={liveChartCandles}
            liveQuote={liveQuote}
            loading={loading}
            timezone={timezone}
            layers={layers}
            onToggleLayer={handleToggleLayer}
            onSetLayer={handleSetLayer}
            onSetAllLayers={handleSetAllLayers}
            onApplyPreset={handleApplyPreset}
            selectedZoneId={selectedZoneId}
            onSelectZone={(id) => {
              setSelectedZoneId(id);
            }}
            focusedGuide={focusedGuide}
            onClearFocusedGuide={() => setFocusedGuide(null)}
            focusedSetup={focusedSetup}
            onClearFocusedSetup={() => setFocusedSetup(null)}
            focusNonce={focusNonce}
            focusSetupNonce={focusSetupNonce}
            simpleMode={isSimple}
          />
        </div>

        {/* Selected Zone Inspector Bar (Pro View) */}
        {!isSimple && selectedZone && (
          <section className="flex flex-wrap items-center justify-between gap-3 border border-[#38BDF8]/50 bg-[#12161F] px-4 py-3 text-xs">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
                {selectedZone.zoneRole && (
                  <span
                    className={`border px-1.5 py-0.5 text-[10px] font-bold ${
                      selectedZone.zoneRole === 'major'
                        ? 'border-[#F59E0B]/60 bg-[#F59E0B]/10 text-[#F59E0B]'
                        : 'border-[#6E7681]/60 bg-[#0B0E14] text-[#8B949E]'
                    }`}
                  >
                    {selectedZone.zoneRole.toUpperCase()}
                  </span>
                )}
                <span className={`border px-1.5 py-0.5 text-[10px] font-bold ${tierColor(selectedZone.tier)}`}>
                  TIER {selectedZone.tier}
                </span>
                <span
                  className={`font-semibold ${
                    selectedZone.kind === 'support' ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                  }`}
                >
                  {selectedZone.kind === 'support' ? 'SUPPORT' : 'RESISTANCE'}
                </span>
                <span className="font-sans font-semibold text-[#E6EDF3]">
                  {selectedZone.label}
                </span>
                <span className="text-[#8B949E]">·</span>
                <span className="text-[#38BDF8]">
                  {isSimple ? 'Entry Edge' : 'Prox'} {fmtPrice(selectedZone.proximal)} /{' '}
                  {isSimple ? 'Outer Edge' : 'Dist'} {fmtPrice(selectedZone.distal)}
                </span>
                <span className="text-[#8B949E]">·</span>
                <span className="text-[#F6465D]">
                  {isSimple ? 'Fail Level' : 'Inv'} {fmtPrice(selectedZone.invalidationPrice)}
                </span>
                <span className="text-[#8B949E]">·</span>
                <span className={freshnessColor(selectedZone.freshness)}>
                  {selectedZone.freshness}
                </span>
                <span className="text-[#8B949E]">·</span>
                <span className={statusColor(selectedZone.status)}>{selectedZone.status}</span>
                {selectedZone.isFlip && (
                  <>
                    <span className="text-[#8B949E]">·</span>
                    <span className="text-[#F59E0B]">
                      Flipped {fmtTime(selectedZone.flippedAtTime)}
                    </span>
                  </>
                )}
              </div>
              <div className="font-mono text-[11px] text-[#8B949E] tabular-nums">
                Score {selectedZone.strengthScore}/100 · Hold Rate {selectedZone.holdRatePercent}% · Avg Bounce +{selectedZone.avgReactionAtr} ATR · Last: {selectedZone.lastReactionType} · {selectedZone.touches}T / {selectedZone.rejections}R / {selectedZone.sweeps} Sweeps
                {selectedZone.roleState ? ` · Role: ${selectedZone.roleState}` : ''}
                {selectedZone.relativeVolumeRatio ? ` · ${selectedZone.relativeVolumeRatio.toFixed(1)}x Vol` : ''}
                {selectedZone.touchMethodSummary
                  ? ` · ${selectedZone.touchMethodSummary.wickTouches}W/${selectedZone.touchMethodSummary.bodyTouches}B/${selectedZone.touchMethodSummary.gapJumps ?? 0}G/${selectedZone.touchMethodSummary.absorptionCount}Abs`
                  : ''}
                {selectedZone.reactionMetrics
                  ? ` · MFE 3b/5b/10b/20b: ${selectedZone.reactionMetrics.avg3BarMfeAtr}/${selectedZone.reactionMetrics.avg5BarMfeAtr}/${selectedZone.reactionMetrics.avg10BarMfeAtr}/${selectedZone.reactionMetrics.avg20BarMfeAtr} ATR`
                  : ''}
                {' '}· Confluence: {selectedZone.confluenceSources.join(' + ')} ({selectedZone.timeframes.join(', ')})
              </div>
              {selectedZone.scoreComponents && (
                <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-[#C9D1D9] tabular-nums">
                  <span className="text-[#8B949E]">Score Breakdown:</span>
                  <span>Origin {selectedZone.scoreComponents.originAuthority}</span>
                  <span>· HTF {selectedZone.scoreComponents.htfConfluence}</span>
                  <span>· Reaction {selectedZone.scoreComponents.reactionQuality}</span>
                  <span>· Fresh {selectedZone.scoreComponents.freshnessWeight}</span>
                  <span>· Vol/Liq {selectedZone.scoreComponents.volumeLiquidity}</span>
                  {selectedZone.scoreComponents.penalty > 0 && (
                    <span className="text-[#F6465D]">· Penalty -{selectedZone.scoreComponents.penalty}</span>
                  )}
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void handleToggleZoneAlert(selectedZone)}
                disabled={togglingAlertId === selectedZone.id}
                className={`flex items-center gap-1.5 border px-3 py-1 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  armedAlertIds.has(selectedZone.id)
                    ? 'border-[#0ECB81]/60 bg-[#0ECB81]/15 text-[#0ECB81]'
                    : 'border-[#38BDF8]/60 bg-[#162032] text-[#38BDF8] hover:bg-[#1E2C45]'
                }`}
              >
                {armedAlertIds.has(selectedZone.id) ? (
                  <BellRing className="h-3.5 w-3.5" />
                ) : (
                  <Bell className="h-3.5 w-3.5" />
                )}
                <span>{armedAlertIds.has(selectedZone.id) ? 'Zone Alert Armed' : 'Alert on Zone'}</span>
              </button>
              <button
                type="button"
                onClick={() => setSelectedZoneId(null)}
                className="border border-[#222938] bg-[#0B0E14] px-3 py-1 text-xs text-[#8B949E] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                Clear
              </button>
            </div>
          </section>
        )}
        </section>

        {/* Section 3: Evidence (4-Tab Workbench: Signals & Alerts, All-Instruments Screener, S&R Levels & Matrix, MTF & Structure) */}
        <section
          ref={evidenceSectionRef}
          data-sr-section="evidence"
          aria-label="Evidence"
          className="space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-3 border border-[#222938] bg-[#12161F] px-4 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <h2 className="text-sm font-semibold text-[#E6EDF3]">
                03. Evidence Workbench
              </h2>

              <div className="flex flex-wrap items-center gap-1 border border-[#222938] bg-[#0B0E14] p-0.5">
                <button
                  type="button"
                  onClick={() => {
                    setShowEvidenceSection(true);
                    setEvidenceTab('signals');
                  }}
                  className={`px-3 py-1 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    evidenceTab === 'signals'
                      ? 'bg-[#1C2638] text-[#0ECB81]'
                      : 'text-[#8B949E] hover:text-[#E6EDF3]'
                  }`}
                >
                  Signals &amp; Alerts ({smartAlertCounts.TRIGGERED} ready · {smartAlertCounts.ACTIVE} watch)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowEvidenceSection(true);
                    setEvidenceTab('screener');
                    if (!screenerData?.scannedAt && !scanningScreener) {
                      void handleScanAllMarkets(['5m', '15m', '1H', '4H']);
                    }
                  }}
                  className={`px-3 py-1 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    evidenceTab === 'screener'
                      ? 'bg-[#1C2638] text-[#38BDF8]'
                      : 'text-[#8B949E] hover:text-[#E6EDF3]'
                  }`}
                >
                  All Instruments Screener ({screenerData ? screenerData.signals.filter((s) => s.status !== 'EXPIRED').length : syncedSmartAlerts.filter((a) => a.status !== 'EXPIRED').length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowEvidenceSection(true);
                    setEvidenceTab('levels');
                  }}
                  className={`px-3 py-1 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    evidenceTab === 'levels'
                      ? 'bg-[#1C2638] text-[#38BDF8]'
                      : 'text-[#8B949E] hover:text-[#E6EDF3]'
                  }`}
                >
                  Levels &amp; Matrix ({activeReport?.zones.length ?? 0})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowEvidenceSection(true);
                    setEvidenceTab('structure');
                  }}
                  className={`px-3 py-1 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                    evidenceTab === 'structure'
                      ? 'bg-[#1C2638] text-[#C084FC]'
                      : 'text-[#8B949E] hover:text-[#E6EDF3]'
                  }`}
                >
                  MTF &amp; Structure
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowEvidenceSection((v) => !v)}
              className="inline-flex items-center gap-1.5 border border-[#222938] bg-[#0B0E14] px-3 py-1.5 text-xs text-[#C9D1D9] hover:border-[#38BDF8] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
            >
              {showEvidenceSection ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              <span>{showEvidenceSection ? 'Collapse' : 'Expand'}</span>
            </button>
          </div>

        {showEvidenceSection && (
        <>
        {/* Evidence Tab 1: Live Signals & Alerts */}
        {evidenceTab === 'signals' && (
        <div className="border border-[#222938] bg-[#12161F] p-4 space-y-3">
          {/* Toolbar Row 1: Stage Status + Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222938] pb-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-[#38BDF8]" />
                <span className="text-sm font-semibold text-[#E6EDF3]">
                  Live Signals
                </span>
              </div>

              <div className="flex items-center gap-1 border border-[#222938] bg-[#0B0E14] p-0.5">
                {(
                  [
                    ['TRIGGERED', `Ready (${smartAlertCounts.TRIGGERED})`],
                    ['ACTIVE', `Watching (${smartAlertCounts.ACTIVE})`],
                    ['EXPIRED', `Expired (${smartAlertCounts.EXPIRED})`],
                  ] as const
                ).map(([st, label]) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => {
                      userPickedAlertTabRef.current = true;
                      if (isSimple && st !== 'TRIGGERED') setShowWatchesAndPast(true);
                      setAlertTab(st);
                    }}
                    className={`px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      alertTab === st
                        ? st === 'TRIGGERED'
                          ? 'bg-[#0ECB81]/15 text-[#0ECB81]'
                          : st === 'EXPIRED'
                            ? 'bg-[#F6465D]/15 text-[#F6465D]'
                            : 'bg-[#1C2638] text-[#38BDF8]'
                        : 'text-[#8B949E] hover:text-[#E6EDF3]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Grade View Filter Chips */}
              <div className="flex items-center gap-1 border border-[#222938] bg-[#0B0E14] p-0.5 text-[11px]">
                {(
                  [
                    ['engine', `Rules (${activeEngineGrades.join('/')})`],
                    ['ALL', 'All'],
                    ['A+', 'A+'],
                    ['A', 'A'],
                    ['B', 'B'],
                    ['C', 'C'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setGradeViewFilter(key)}
                    className={`px-2 py-1 font-mono font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                      gradeViewFilter === key
                        ? 'bg-[#1C2638] text-[#38BDF8]'
                        : 'text-[#8B949E] hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setAlertsScopeAll((v) => !v)}
                className={`border px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                  alertsScopeAll
                    ? 'border-[#38BDF8]/60 bg-[#162032] text-[#38BDF8]'
                    : 'border-[#222938] bg-[#0B0E14] text-[#8B949E] hover:text-white'
                }`}
              >
                {alertsScopeAll ? 'All Markets' : `${symbol} · ${timeframe}`}
              </button>

              <button
                type="button"
                onClick={() => void handleScanSmartAlerts()}
                disabled={scanningAlerts}
                className="flex items-center gap-1.5 border border-[#38BDF8]/50 bg-[#162032] px-2.5 py-1 text-xs font-medium text-[#38BDF8] hover:bg-[#1E2C45] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${scanningAlerts ? 'animate-spin' : ''}`} />
                <span>{scanningAlerts ? 'Scanning...' : 'Evaluate Now'}</span>
              </button>

              {smartAlertCounts.EXPIRED > 0 && (
                <button
                  type="button"
                  onClick={() => void clearSmartAlerts('expired')}
                  className="flex items-center gap-1 border border-[#222938] bg-[#0B0E14] px-2.5 py-1 text-xs text-[#8B949E] hover:border-[#F6465D] hover:text-[#F6465D] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>Clear Expired</span>
                </button>
              )}
            </div>
          </div>

          {alertUiNotice && (
            <div className="flex items-center justify-between border border-[#F59E0B]/50 bg-[#F59E0B]/10 px-3 py-1.5 text-xs text-[#FBBF24]">
              <span>{alertUiNotice}</span>
              <button
                type="button"
                onClick={() => setAlertUiNotice(null)}
                className="text-[#FBBF24] hover:text-white cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* Armed & Triggered Watchlist Zone Alerts */}
          {zoneAlerts.length > 0 && (
            <div className="border border-[#222938] bg-[#0B0E14] px-3.5 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <span className="font-semibold text-[#E6EDF3]">
                  Watchlist Price Alerts ({zoneAlerts.filter((z) => z.triggeredAt === null).length} armed ·{' '}
                  {zoneAlerts.filter((z) => z.triggeredAt !== null).length} touched)
                </span>
                <span className="text-[#8B949E]">
                  Fires automatically when live quotes touch armed zones
                </span>
              </div>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {zoneAlerts.slice(0, 8).map((za) => {
                  const p = getInstrumentMeta(za.symbol).pricePrecision;
                  const triggered = za.triggeredAt !== null;
                  return (
                    <div
                      key={za.id}
                      className={`inline-flex items-center gap-2 border px-2 py-1 font-mono text-[11px] ${
                        triggered
                          ? 'border-[#0ECB81]/50 bg-[#0ECB81]/10 text-[#0ECB81]'
                          : 'border-[#38BDF8]/40 bg-[#12161F] text-[#E6EDF3]'
                      }`}
                    >
                      <span>
                        {za.symbol} {za.timeframe} · {za.kind === 'support' ? 'SUP' : 'RES'} {za.lower.toFixed(p)}–{za.upper.toFixed(p)}
                      </span>
                      <span className="text-[10px] opacity-80">
                        {triggered ? 'TOUCHED' : 'ARMED'}
                      </span>
                      <button
                        type="button"
                        onClick={() => void removeZoneAlert(za.id)}
                        title="Remove watchlist alert"
                        className="text-[#8B949E] hover:text-[#F6465D] cursor-pointer"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Position Sizing Control (Pro View) */}
          {!isSimple && (
            <div className="flex flex-wrap items-center justify-between gap-2 border border-[#222938] bg-[#0B0E14] px-3.5 py-2 text-xs">
              <div className="flex items-center gap-2 text-[#C9D1D9]">
                <ShieldCheck className="h-3.5 w-3.5 text-[#0ECB81]" />
                <span>Position Size Calculator</span>
                <span className="font-mono text-[11px] text-[#8B949E] tabular-nums">
                  (Paper Equity ${(riskSnapshot?.currentEquity ?? 10000).toLocaleString()})
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] text-[#8B949E]">Risk / Trade:</span>
                {[0.25, 0.5, 1].map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    onClick={() => setRiskPercentChoice(pct)}
                    className={`border px-2 py-0.5 font-mono text-[11px] whitespace-nowrap shrink-0 cursor-pointer ${
                      riskPercentChoice === pct
                        ? 'border-[#38BDF8] bg-[#162032] text-[#38BDF8]'
                        : 'border-[#222938] bg-[#12161F] text-[#8B949E] hover:text-white'
                    }`}
                  >
                    {pct}%
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Clean Signal Cards */}
          {visibleSmartAlerts.length === 0 ? (
            <div className="border border-[#222938] bg-[#0B0E14] px-4 py-8 text-center text-xs text-[#8B949E] space-y-2">
              <div>
                {alertTab === 'ACTIVE'
                  ? `No active watches matching [${gradeViewFilter === 'engine' ? activeEngineGrades.join(', ') : gradeViewFilter}] right now.`
                  : alertTab === 'TRIGGERED'
                    ? `No Ready-to-Trade signals matching [${gradeViewFilter === 'engine' ? activeEngineGrades.join(', ') : gradeViewFilter}] right now.`
                    : 'No missed or expired setups recorded.'}
              </div>
              {activeEngineGrades.length === 1 && activeEngineGrades[0] === 'A+' && (
                <div>
                  <button
                    type="button"
                    onClick={() => setShowAlertConfig(true)}
                    className="border border-[#38BDF8]/50 bg-[#162032] px-3 py-1.5 text-xs font-medium text-[#38BDF8] hover:bg-[#1E2C45] cursor-pointer"
                  >
                    Open Signal Rules to Enable A / B / C Signals
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
              {visibleSmartAlerts.map((alert) => {
                const symPrecision = getInstrumentMeta(alert.symbol).pricePrecision;
                const pFmt = (v: number) =>
                  Number.isFinite(v) ? v.toFixed(symPrecision) : '—';
                const sizing = computeSetupSizing(alert);
                const tp1ProfitUsd = Number((sizing.riskUsd * alert.riskRewardRatio).toFixed(2));
                const tp2ProfitUsd = Number((sizing.riskUsd * alert.tp2RiskReward).toFixed(2));
                const setupGrade = classifySRSetupGrade(alert);
                const isCardExpanded = Boolean(expandedAlertIds[alert.id]);
                const cardEligibility = evaluateSetupExecutionEligibility({
                  setupKind: alert.stage === 'APPROACH' ? 'approach_watch' : alert.setupKind,
                  symbol: alert.symbol,
                  timeframe: alert.timeframe,
                  estimatedCostR: alert.estimatedCostR,
                  setup: alert,
                });

                const stageText =
                  alert.status === 'EXPIRED'
                    ? alert.expiryReason?.includes('Missed') ||
                      alert.confirmationStatusLabel.includes('Missed')
                      ? 'Missed (Price Moved)'
                      : 'Expired'
                    : alert.stage === 'RETEST_CONFIRMED'
                      ? 'Ready to Trade'
                      : alert.stage === 'BREAKOUT_CONFIRMED'
                        ? 'Pullback Watch'
                        : 'Approaching Level';

                return (
                  <div
                    key={alert.id}
                    className="border border-[#222938] bg-[#0B0E14] p-4 space-y-3 text-xs"
                  >
                    {/* Card Header: Unboxed Typographic Metadata */}
                    <div className="flex items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                          <span
                            className={`font-bold ${
                              alert.direction === 'BUY' ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                            }`}
                          >
                            {alert.direction}
                          </span>
                          <span className="text-[#6E7681]">·</span>
                          <span className={`font-bold ${gradeBadgeClass(setupGrade)}`}>
                            Grade {setupGrade}
                          </span>
                          <span className="text-[#6E7681]">·</span>
                          <span
                            className={
                              alert.stage === 'RETEST_CONFIRMED'
                                ? 'text-[#0ECB81]'
                                : alert.stage === 'BREAKOUT_CONFIRMED'
                                  ? 'text-[#38BDF8]'
                                  : 'text-[#FBBF24]'
                            }
                          >
                            {stageText}
                          </span>
                          <span className="text-[#6E7681]">·</span>
                          <span className="text-[#8B949E]">
                            {formatSRSetupKindLabel(alert.setupKind)}
                          </span>
                          <span className="text-[#6E7681]">·</span>
                          <span className="text-[#8B949E]">
                            {isSimple ? simpleTierWord(alert.levelTier) : `Tier ${alert.levelTier}`}
                          </span>
                        </div>

                        <div className="text-sm font-semibold text-[#E6EDF3] truncate">
                          {alert.symbol} {alert.timeframe} · {alert.sourceLabel}
                        </div>
                      </div>

                      <div className="text-right font-mono text-[11px] tabular-nums shrink-0 space-y-0.5">
                        <div className="font-semibold text-[#38BDF8]">
                          Score {alert.confluenceScore}/100
                        </div>
                        <div
                          className={`text-[10px] ${
                            cardEligibility.status === 'PAPER_ONLY'
                              ? 'text-[#38BDF8]'
                              : cardEligibility.status === 'BLOCKED'
                                ? 'text-[#F6465D]'
                                : 'text-[#8B949E]'
                          }`}
                          title={cardEligibility.reason}
                        >
                          {cardEligibility.status.replace(/_/g, ' ')}
                        </div>
                        <div className="text-[10px] text-[#8B949E]">
                          {fmtAlertMs(alert.triggeredAt ?? alert.updatedAt)}
                        </div>
                      </div>
                    </div>

                    {/* Clean Horizontal Metrics Row */}
                    <div className="grid grid-cols-5 gap-2 border-y border-[#1D2432] py-2.5 font-mono text-[11px] tabular-nums">
                      <div>
                        <div className="font-sans text-[10px] text-[#8B949E]">
                          {alert.stage === 'APPROACH' ? 'Level' : 'Entry Zone'}
                        </div>
                        <div className="mt-0.5 text-[#E6EDF3]">
                          {pFmt(alert.entryZone.lower)}–{pFmt(alert.entryZone.upper)}
                        </div>
                      </div>
                      <div>
                        <div className="font-sans text-[10px] text-[#8B949E]">Stop Loss</div>
                        <div className="mt-0.5 text-[#F6465D]">{pFmt(alert.stopLoss)}</div>
                      </div>
                      <div>
                        <div className="font-sans text-[10px] text-[#8B949E]">Target 1</div>
                        <div className="mt-0.5 text-[#0ECB81]">{pFmt(alert.tp1)}</div>
                      </div>
                      <div>
                        <div className="font-sans text-[10px] text-[#8B949E]">Target 2</div>
                        <div className="mt-0.5 text-[#38BDF8]">{pFmt(alert.tp2)}</div>
                      </div>
                      <div className="text-right">
                        <div className="font-sans text-[10px] text-[#8B949E]">Net R:R</div>
                        <div className="mt-0.5 font-semibold text-[#38BDF8]">
                          1:{(alert.netRiskRewardRatio ?? alert.riskRewardRatio).toFixed(2)}
                        </div>
                      </div>
                    </div>

                    {/* Sizing & Quick Confirmation Line */}
                    <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-[#8B949E] tabular-nums">
                      <span>
                        Risk <strong className="text-[#F6465D]">-${sizing.riskUsd}</strong> · TP1{' '}
                        <strong className="text-[#0ECB81]">+${tp1ProfitUsd}</strong> · TP2{' '}
                        <strong className="text-[#0ECB81]">+${tp2ProfitUsd}</strong> ({sizing.lots} {sizing.unitLabel})
                      </span>
                      <span>
                        Entry {pFmt(alert.entryPrice)} · MTF {alert.mtfTrend}
                      </span>
                    </div>

                    {alert.obstructionWarning && (
                      <div className="text-[11px] text-[#FBBF24]">
                        Caution: {alert.obstructionWarning}
                      </div>
                    )}

                    {/* Collapsible Quant Breakdown */}
                    {isCardExpanded && (
                      <div className="space-y-2 border-t border-[#1D2432] pt-2.5 text-[11px]">
                        {alert.scoreBreakdown && (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-[#8B949E] tabular-nums">
                            <span className="text-[#C9D1D9]">Score Breakdown:</span>
                            <span>Zone {alert.scoreBreakdown.zoneQuality}</span>
                            <span>HTF {alert.scoreBreakdown.htfConfluence}</span>
                            <span>Struct {alert.scoreBreakdown.structureAlignment}</span>
                            <span>PA {alert.scoreBreakdown.reactionDisplacement}</span>
                            <span>Vol/Liq {alert.scoreBreakdown.volumeLiquidity}</span>
                            <span>Regime {alert.scoreBreakdown.regimeContext}</span>
                            {alert.scoreBreakdown.costPenalty > 0 && (
                              <span className="text-[#F6465D]">Cost -{alert.scoreBreakdown.costPenalty}</span>
                            )}
                          </div>
                        )}
                        {alert.checklist && alert.checklist.length > 0 && (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                            {alert.checklist.map((item) => (
                              <span
                                key={item.label}
                                title={item.detail}
                                className={item.passed ? 'text-[#0ECB81]' : 'text-[#8B949E]'}
                              >
                                {item.passed ? '✓' : '○'} {item.label}
                              </span>
                            ))}
                          </div>
                        )}
                        <div className="text-[#8B949E]">
                          {alert.confirmationStatusLabel} · {alert.marketStructureContext}
                          {alert.confirmationDetails.length > 0
                            ? ` · ${alert.confirmationDetails.slice(0, 2).join(' · ')}`
                            : ''}
                          {alert.expiryReason ? ` · ${alert.expiryReason}` : ''}
                        </div>
                      </div>
                    )}

                    {setupFeedback && setupFeedback.id === alert.id && (
                      <div
                        className={`text-[11px] ${
                          setupFeedback.ok ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                        }`}
                      >
                        {setupFeedback.message}
                      </div>
                    )}

                    {/* Action Row */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <button
                        type="button"
                        onClick={() =>
                          setExpandedAlertIds((prev) => ({ ...prev, [alert.id]: !prev[alert.id] }))
                        }
                        className="text-[11px] text-[#8B949E] hover:text-[#38BDF8] cursor-pointer"
                      >
                        {isCardExpanded ? 'Hide Breakdown' : 'View Breakdown'}
                      </button>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleFocusSmartSetup(alert)}
                          className={`inline-flex items-center gap-1 border px-2.5 py-1 text-[11px] whitespace-nowrap shrink-0 cursor-pointer ${
                            focusedSetup?.id === alert.id
                              ? 'border-[#38BDF8] bg-[#162032] text-[#38BDF8]'
                              : 'border-[#222938] bg-[#12161F] text-[#C9D1D9] hover:border-[#38BDF8] hover:text-white'
                          }`}
                        >
                          <Eye className="h-3 w-3" />
                          <span>{focusedSetup?.id === alert.id ? 'Hide Box' : 'Show Box'}</span>
                        </button>

                        {alert.stage === 'RETEST_CONFIRMED' && alert.status === 'TRIGGERED' && (
                          cardEligibility.paperAllowed ? (
                            <button
                              type="button"
                              disabled={executingSetupId === alert.id}
                              onClick={() => void handleExecutePaperSetup(alert)}
                              className="inline-flex items-center gap-1 border border-[#0ECB81]/60 bg-[#0ECB81]/15 px-2.5 py-1 text-[11px] font-semibold text-[#0ECB81] hover:bg-[#0ECB81]/25 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                            >
                              <Play className="h-3 w-3" />
                              <span>
                                {executingSetupId === alert.id ? 'Sending...' : 'Send to Paper Trade'}
                              </span>
                            </button>
                          ) : (
                            <span
                              title={cardEligibility.reason}
                              className="border border-[#F6465D]/50 bg-[#F6465D]/10 px-2 py-1 font-mono text-[10px] text-[#F6465D]"
                            >
                              Blocked ({cardEligibility.status})
                            </span>
                          )
                        )}

                        {(alert.symbol !== symbol || alert.timeframe !== timeframe) && (
                          <button
                            type="button"
                            onClick={() => {
                              selectSymbol(alert.symbol);
                              selectTimeframe(alert.timeframe);
                            }}
                            className="border border-[#222938] bg-[#12161F] px-2.5 py-1 text-[11px] text-[#38BDF8] hover:border-[#38BDF8] whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            Switch Chart
                          </button>
                        )}

                        {alert.status !== 'EXPIRED' && (
                          <button
                            type="button"
                            onClick={() => void expireSmartAlert(alert.id)}
                            className="border border-[#222938] bg-[#12161F] px-2.5 py-1 text-[11px] text-[#8B949E] hover:border-[#F6465D] hover:text-[#F6465D] whitespace-nowrap shrink-0 cursor-pointer"
                          >
                            Expire
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}


        </div>
        )}

        {/* Evidence Tab 2: All Instruments Signal Screener */}
        {evidenceTab === 'screener' && (
          <SRAllInstrumentsScreener
            screenerData={screenerData}
            fallbackAlerts={syncedSmartAlerts}
            smartAlertConfig={smartAlertConfig}
            quotes={quotes}
            activeSymbol={symbol}
            activeTimeframe={timeframe}
            focusedSetupId={focusedSetup?.id ?? null}
            scanning={scanningScreener}
            executingSetupId={executingSetupId}
            timezone={timezone}
            isSimple={isSimple}
            onScanMarkets={handleScanAllMarkets}
            onFocusSignal={handleFocusSmartSetup}
            onExecutePaper={handleExecutePaperSetup}
          />
        )}

        {/* Evidence Tab 3: Multi-Timeframe Alignment & Market Structure */}
        {evidenceTab === 'structure' && activeReport && (
          <div className="space-y-3">
            <section className="border border-[#222938] bg-[#12161F] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-[#E6EDF3]">
                  Multi-Timeframe S&amp;R Alignment
                </h3>
                <span className="text-xs text-[#8B949E]">
                  Nearest Support &amp; Resistance across intraday and swing timeframes
                </span>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {activeReport.mtfLanes.map((lane) => (
                  <button
                    key={lane.timeframe}
                    type="button"
                    onClick={() => selectTimeframe(lane.timeframe)}
                    className={`border px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                      timeframe === lane.timeframe
                        ? 'border-[#38BDF8]/60 bg-[#162032]'
                        : 'border-[#222938] bg-[#0B0E14] hover:border-[#38BDF8]/40'
                    }`}
                  >
                    <div className="flex items-center justify-between font-mono text-xs">
                      <span className="font-semibold text-[#E6EDF3]">{lane.timeframe}</span>
                      <span
                        className={
                          lane.trend === 'bullish'
                            ? 'text-[#0ECB81]'
                            : lane.trend === 'bearish'
                              ? 'text-[#F6465D]'
                              : 'text-[#F59E0B]'
                        }
                      >
                        {lane.trend === 'bullish'
                          ? 'Bullish'
                          : lane.trend === 'bearish'
                            ? 'Bearish'
                            : 'Ranging'}
                      </span>
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-2 font-mono text-[11px] tabular-nums">
                      <div>
                        <div className="text-[#8B949E]">Support</div>
                        <div className="text-[#0ECB81] font-semibold">
                          {fmtPrice(lane.nearestSupport)}
                        </div>
                      </div>
                      <div className="text-right">
                        <div className="text-[#8B949E]">Resistance</div>
                        <div className="text-[#F6465D] font-semibold">
                          {fmtPrice(lane.nearestResistance)}
                        </div>
                      </div>
                    </div>
                    <div className="mt-1.5 font-mono text-[10px] text-[#8B949E] tabular-nums">
                      {lane.gapPercent !== null ? `Channel Width ${lane.gapPercent}%` : 'Loading lane'}
                    </div>
                  </button>
                ))}
              </div>
            </section>

            {(activeReport.trendlineConfluences.length > 0 ||
              activeReport.breakoutRetestMarkers.length > 0) && (
              <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                {activeReport.trendlineConfluences.length > 0 && (
                  <div className="border border-[#222938] bg-[#12161F] px-4 py-3 space-y-2">
                    <div className="text-xs font-semibold text-[#C084FC]">
                      Trendline + Horizontal S/R Confluence ({activeReport.trendlineConfluences.length})
                    </div>
                    <div className="divide-y divide-[#1D2432] font-mono text-[11px] tabular-nums">
                      {activeReport.trendlineConfluences.slice(0, 6).map((c) => (
                        <div key={c.id} className="flex items-center justify-between py-1.5 text-[#E6EDF3]">
                          <span>
                            {c.trendlineKind === 'bullish_support' ||
                            c.trendlineKind === 'ascending_channel'
                              ? 'Asc/Bull TL'
                              : c.trendlineKind === 'parallel_channel'
                                ? 'Channel'
                                : 'Desc/Bear TL'}{' '}
                            × {c.srLabel}
                          </span>
                          <span className="text-[#8B949E]">
                            {fmtPrice(c.projectedPrice)} ({c.distanceAtr} ATR)
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {activeReport.breakoutRetestMarkers.length > 0 && (
                  <div className="border border-[#222938] bg-[#12161F] px-4 py-3 space-y-2">
                    <div className="text-xs font-semibold text-[#38BDF8]">
                      Latest Breakout, Retest &amp; Sweep Detections
                    </div>
                    <div className="divide-y divide-[#1D2432] font-mono text-[11px] tabular-nums">
                      {activeReport.breakoutRetestMarkers.slice(-6).reverse().map((m) => {
                        const kindLabel =
                          m.kind === 'bounce_confirmed'
                            ? `${m.direction} Bounce Confirmed`
                            : m.kind === 'retest_confirmed'
                              ? `${m.direction} Retest Confirmed`
                              : m.kind === 'tl_retest_confirmed'
                                ? `${m.direction} Trendline Retest`
                                : m.kind === 'breakout_confirmed'
                                  ? `${m.direction === 'BUY' ? 'Bullish Breakout' : 'Bearish Breakdown'}`
                                  : m.kind === 'tl_breakout'
                                    ? 'Trendline Break'
                                    : m.kind === 'false_breakout_sweep'
                                      ? 'Fakeout Sweep Filtered'
                                      : m.kind === 'approach'
                                        ? m.direction === 'BUY'
                                          ? 'Approaching Support'
                                          : 'Approaching Resistance'
                                        : 'Retest Failed';
                        return (
                          <div
                            key={`${m.id}:${m.direction}`}
                            className="flex items-center justify-between gap-2 py-1.5"
                          >
                            <span
                              className={
                                m.kind === 'false_breakout_sweep' ||
                                m.kind === 'retest_failed' ||
                                m.kind === 'tl_retest_failed'
                                  ? 'text-[#FBBF24]'
                                  : m.direction === 'BUY'
                                    ? 'text-[#0ECB81]'
                                    : 'text-[#F6465D]'
                              }
                            >
                              {kindLabel} · {m.sourceLabel}
                            </span>
                            <span className="text-[#8B949E] shrink-0">{fmtTime(m.time)}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Evidence Tab 2: Confluence Level Matrix & Institutional Breakdown */}
        {evidenceTab === 'levels' && activeReport && (
          <section className="border border-[#222938] bg-[#12161F] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222938] pb-3">
              <div className="flex flex-wrap items-center gap-1 rounded border border-[#222938] bg-[#0B0E14] p-0.5">
                {(isSimple
                  ? ([
                      ['all', `All Levels (${activeReport.zones.length})`],
                      ['top_tier', `Best Levels (${topTierCount})`],
                      ['support', 'Support (Floors)'],
                      ['resistance', 'Resistance (Ceilings)'],
                      ['flips', `Flipped Levels (${flipCount})`],
                    ] as const)
                  : ([
                      ['all', `All Levels (${activeReport.zones.length})`],
                      ['top_tier', `S/A Tier (${topTierCount})`],
                      ['support', 'Support'],
                      ['resistance', 'Resistance'],
                      ['flips', `S&R Flips (${flipCount})`],
                      ['htf', 'HTF Confluence'],
                      ['dynamic_vp', 'Volume Profile & AVWAP'],
                      ['fib_sessions', 'Fib GP & Sessions'],
                      ['pivots_round', 'Pivots & Round Numbers'],
                    ] as const)
                ).map(([tabId, label]) => (
                  <button
                    key={tabId}
                    type="button"
                    onClick={() => setMatrixTab(tabId)}
                    className={`rounded px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      matrixTab === tabId
                        ? 'bg-[#1C2638] text-[#38BDF8]'
                        : 'text-[#8B949E] hover:text-[#E6EDF3]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!isSimple &&
                  matrixTab !== 'dynamic_vp' &&
                  matrixTab !== 'pivots_round' &&
                  matrixTab !== 'fib_sessions' && (
                    <div className="flex items-center gap-1 border border-[#222938] bg-[#0B0E14] p-0.5 text-[11px]">
                      {(
                        [
                          ['all', 'All Roles'],
                          ['major', 'Major'],
                          ['minor', 'Minor'],
                        ] as const
                      ).map(([roleKey, roleLabel]) => (
                        <button
                          key={roleKey}
                          type="button"
                          onClick={() => setZoneRoleFilter(roleKey)}
                          className={`px-2 py-1 font-medium whitespace-nowrap cursor-pointer ${
                            zoneRoleFilter === roleKey
                              ? 'bg-[#1C2638] text-[#F59E0B]'
                              : 'text-[#8B949E] hover:text-white'
                          }`}
                        >
                          {roleLabel}
                        </button>
                      ))}
                    </div>
                  )}

                {matrixTab !== 'dynamic_vp' &&
                  matrixTab !== 'pivots_round' &&
                  matrixTab !== 'fib_sessions' && (
                    <div className="relative w-full sm:w-64">
                      <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#8B949E]" />
                      <input
                        type="text"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder={isSimple ? 'Search level or price...' : 'Filter confluence, tier, reaction...'}
                        className="w-full border border-[#222938] bg-[#0B0E14] pl-8 pr-3 py-1.5 text-xs text-[#E6EDF3] placeholder-[#6E7681] outline-none focus:border-[#38BDF8]"
                      />
                    </div>
                  )}
              </div>
            </div>

            {matrixTab === 'dynamic_vp' ? (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {/* Dynamic VWAP, Anchored VWAPs & Moving Averages */}
                <div className="border border-[#222938] bg-[#0B0E14]">
                  <div className="flex items-center justify-between border-b border-[#222938] px-3.5 py-2.5 text-xs font-semibold text-[#E6EDF3]">
                    <span>Dynamic Support &amp; Resistance (VWAP · Swing AVWAPs · EMAs)</span>
                    <span className="font-normal text-[10px] text-[#8B949E]">Click row to project on chart</span>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#222938] text-[11px] text-[#8B949E]">
                        <tr>
                          <th className="px-3.5 py-2">Indicator</th>
                          <th className="px-3.5 py-2 text-right">Current Level</th>
                          <th className="px-3.5 py-2">Live Role</th>
                          <th className="px-3.5 py-2 text-right">Distance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1D2432] font-mono tabular-nums">
                        {activeReport.dynamicSummaries.map((item) => {
                          const guideColor =
                            item.role === 'support'
                              ? '#0ECB81'
                              : item.role === 'resistance'
                                ? '#F6465D'
                                : '#38BDF8';
                          const activeGuide = focusedGuide?.label === item.label;
                          return (
                            <tr
                              key={item.id}
                              onClick={() => handleFocusGuide(item.value, item.label, guideColor)}
                              className={`cursor-pointer ${
                                activeGuide ? 'bg-[#162032]' : 'hover:bg-[#161B26]'
                              }`}
                            >
                              <td className="px-3.5 py-2.5 font-sans font-medium text-[#E6EDF3]">
                                {item.label}
                              </td>
                              <td className="px-3.5 py-2.5 text-right text-[#E6EDF3]">
                                {fmtPrice(item.value)}
                              </td>
                              <td
                                className={`px-3.5 py-2.5 font-sans font-medium ${
                                  item.role === 'support'
                                    ? 'text-[#0ECB81]'
                                    : item.role === 'resistance'
                                      ? 'text-[#F6465D]'
                                      : 'text-[#F59E0B]'
                                }`}
                              >
                                {item.role === 'support'
                                  ? 'Dynamic Support'
                                  : item.role === 'resistance'
                                    ? 'Dynamic Resistance'
                                    : 'Testing Equilibrium'}
                              </td>
                              <td className="px-3.5 py-2.5 text-right text-[#8B949E]">
                                {item.distancePercent.toFixed(2)}% ({item.distanceAtr} ATR)
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Volume Profile Key Nodes & Naked POCs */}
                <div className="border border-[#222938] bg-[#0B0E14]">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#222938] px-3.5 py-2.5 text-xs font-semibold text-[#E6EDF3]">
                    <span>
                      Volume Profile Nodes (POC ·{' '}
                      {timeframe === '1D' ? 'Prior Week VA' : 'Prior Day VA'} · Naked POCs)
                    </span>
                    <span className="font-mono text-[10px] font-normal text-[#8B949E]">
                      Source:{' '}
                      <strong className="text-[#38BDF8]">
                        {activeReport.volumeProfile.volumeQuality === 'synthetic_range'
                          ? 'Synthetic Range Proxy (No Real Vol)'
                          : activeReport.volumeProfile.volumeSource === 'exchange'
                            ? 'Real Exchange Vol'
                            : 'Est. Tick/Range Vol'}
                      </strong>
                    </span>
                  </div>
                  <div className="p-3.5 space-y-3 text-xs">
                    <div className="grid grid-cols-3 gap-3 font-mono tabular-nums">
                      <button
                        type="button"
                        onClick={() =>
                          handleFocusGuide(activeReport.volumeProfile.vah, 'VP VAH', '#38BDF8')
                        }
                        className={`border px-2.5 py-1.5 text-left cursor-pointer ${
                          focusedGuide?.label === 'VP VAH'
                            ? 'border-[#38BDF8] bg-[#162032]'
                            : 'border-[#222938] hover:border-[#38BDF8]/50'
                        }`}
                      >
                        <div className="text-[11px] text-[#8B949E]">Value Area High</div>
                        <div className="mt-0.5 text-sm font-semibold text-[#38BDF8]">
                          {fmtPrice(activeReport.volumeProfile.vah)}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleFocusGuide(activeReport.volumeProfile.poc, 'VP POC', '#F59E0B')
                        }
                        className={`border px-2.5 py-1.5 text-left cursor-pointer ${
                          focusedGuide?.label === 'VP POC'
                            ? 'border-[#F59E0B] bg-[#162032]'
                            : 'border-[#222938] hover:border-[#F59E0B]/50'
                        }`}
                      >
                        <div className="text-[11px] text-[#8B949E]">Point of Control</div>
                        <div className="mt-0.5 text-sm font-semibold text-[#F59E0B]">
                          {fmtPrice(activeReport.volumeProfile.poc)}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          handleFocusGuide(activeReport.volumeProfile.val, 'VP VAL', '#38BDF8')
                        }
                        className={`border px-2.5 py-1.5 text-left cursor-pointer ${
                          focusedGuide?.label === 'VP VAL'
                            ? 'border-[#38BDF8] bg-[#162032]'
                            : 'border-[#222938] hover:border-[#38BDF8]/50'
                        }`}
                      >
                        <div className="text-[11px] text-[#8B949E]">Value Area Low</div>
                        <div className="mt-0.5 text-sm font-semibold text-[#38BDF8]">
                          {fmtPrice(activeReport.volumeProfile.val)}
                        </div>
                      </button>
                    </div>

                    <div className="border-t border-[#1D2432] pt-2.5">
                      <div className="text-[11px] text-[#8B949E]">
                        {timeframe === '1D'
                          ? 'Prior Week Value Area (pW-POC / pW-VAH / pW-VAL)'
                          : 'Prior Day Value Area (pPOC / pVAH / pVAL)'}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-2 font-mono text-xs text-[#C084FC] tabular-nums">
                        {activeReport.volumeProfile.priorDayPoc ? (
                          <>
                            <button
                              type="button"
                              onClick={() =>
                                handleFocusGuide(
                                  activeReport.volumeProfile.priorDayPoc,
                                  timeframe === '1D' ? 'Prior Week POC' : 'Prior Day POC',
                                  '#C084FC'
                                )
                              }
                              className="border border-[#C084FC]/40 px-2 py-0.5 hover:bg-[#C084FC]/10 cursor-pointer"
                            >
                              {timeframe === '1D' ? 'pW-POC' : 'pPOC'}{' '}
                              {fmtPrice(activeReport.volumeProfile.priorDayPoc)}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleFocusGuide(
                                  activeReport.volumeProfile.priorDayVah,
                                  timeframe === '1D' ? 'Prior Week VAH' : 'Prior Day VAH',
                                  '#C084FC'
                                )
                              }
                              className="border border-[#C084FC]/30 px-2 py-0.5 hover:bg-[#C084FC]/10 cursor-pointer"
                            >
                              {timeframe === '1D' ? 'pW-VAH' : 'pVAH'}{' '}
                              {fmtPrice(activeReport.volumeProfile.priorDayVah)}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                handleFocusGuide(
                                  activeReport.volumeProfile.priorDayVal,
                                  timeframe === '1D' ? 'Prior Week VAL' : 'Prior Day VAL',
                                  '#C084FC'
                                )
                              }
                              className="border border-[#C084FC]/30 px-2 py-0.5 hover:bg-[#C084FC]/10 cursor-pointer"
                            >
                              {timeframe === '1D' ? 'pW-VAL' : 'pVAL'}{' '}
                              {fmtPrice(activeReport.volumeProfile.priorDayVal)}
                            </button>
                          </>
                        ) : (
                          <span className="text-[#8B949E]">
                            Needs 2+ completed sessions or weeks of candle history
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="border-t border-[#1D2432] pt-2.5">
                      <div className="text-[11px] text-[#8B949E]">
                        Naked POCs (Untested Institutional Magnets · click to plot)
                      </div>
                      <div className="mt-1 flex flex-wrap gap-1.5 font-mono text-xs text-[#FBBF24] tabular-nums">
                        {activeReport.volumeProfile.nakedPocs.length > 0 ? (
                          activeReport.volumeProfile.nakedPocs.map((v, i) => (
                            <button
                              key={`${v}-${i}`}
                              type="button"
                              onClick={() =>
                                handleFocusGuide(v, `nPOC ${fmtPrice(v)}`, '#FBBF24')
                              }
                              className="border border-[#FBBF24]/40 px-2 py-0.5 hover:bg-[#FBBF24]/10 cursor-pointer"
                            >
                              {fmtPrice(v)}
                            </button>
                          ))
                        ) : (
                          <span className="text-[#8B949E]">
                            {timeframe === '1D'
                              ? 'All recent weekly POCs have been mitigated'
                              : 'All recent daily POCs have been mitigated'}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="border-t border-[#1D2432] pt-2.5 grid grid-cols-2 gap-3">
                      <div>
                        <div className="text-[11px] text-[#8B949E]">High-Volume Nodes (HVN)</div>
                        <div className="mt-1 font-mono text-xs text-[#0ECB81] tabular-nums">
                          {activeReport.volumeProfile.hvnLevels.length > 0
                            ? activeReport.volumeProfile.hvnLevels.map((v) => fmtPrice(v)).join(' · ')
                            : 'None beyond POC'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-[#8B949E]">Low-Volume Nodes (LVN)</div>
                        <div className="mt-1 font-mono text-xs text-[#F6465D] tabular-nums">
                          {activeReport.volumeProfile.lvnLevels.length > 0
                            ? activeReport.volumeProfile.lvnLevels.map((v) => fmtPrice(v)).join(' · ')
                            : 'Uniform profile'}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            ) : matrixTab === 'fib_sessions' ? (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {/* Dealing Range & Fibonacci Golden Pocket */}
                <div className="border border-[#222938] bg-[#0B0E14]">
                  <div className="border-b border-[#222938] px-3.5 py-2.5 text-xs font-semibold text-[#E6EDF3]">
                    Dealing Range, Golden Pocket (0.618–0.65) &amp; OTE Confluence
                  </div>
                  <div className="max-h-[360px] overflow-y-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 border-b border-[#222938] bg-[#0B0E14] text-[11px] text-[#8B949E]">
                        <tr>
                          <th className="px-3.5 py-2">Fib Level</th>
                          <th className="px-3.5 py-2">Role</th>
                          <th className="px-3.5 py-2 text-right">Price</th>
                          <th className="px-3.5 py-2 text-right">Distance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1D2432] font-mono tabular-nums">
                        {activeReport.fibLevels.map((fib) => {
                          const label = `Fib ${fib.label}`;
                          const color =
                            fib.isGoldenPocket
                              ? '#F59E0B'
                              : fib.role === 'support'
                                ? '#0ECB81'
                                : fib.role === 'resistance'
                                  ? '#F6465D'
                                  : '#38BDF8';
                          return (
                            <tr
                              key={fib.ratio}
                              onClick={() => handleFocusGuide(fib.price, label, color)}
                              className={`cursor-pointer ${
                                focusedGuide?.label === label ? 'bg-[#162032]' : 'hover:bg-[#161B26]'
                              }`}
                            >
                              <td className="px-3.5 py-2 font-sans font-medium text-[#E6EDF3]">
                                {fib.label}
                                {fib.isGoldenPocket && (
                                  <span className="ml-1.5 text-[10px] text-[#F59E0B]">GP</span>
                                )}
                                {fib.isOte && (
                                  <span className="ml-1.5 text-[10px] text-[#38BDF8]">OTE</span>
                                )}
                              </td>
                              <td
                                className={`px-3.5 py-2 font-sans ${
                                  fib.role === 'support'
                                    ? 'text-[#0ECB81]'
                                    : fib.role === 'resistance'
                                      ? 'text-[#F6465D]'
                                      : 'text-[#F59E0B]'
                                }`}
                              >
                                {fib.role === 'support'
                                  ? 'Support'
                                  : fib.role === 'resistance'
                                    ? 'Resistance'
                                    : 'Equilibrium'}
                              </td>
                              <td className="px-3.5 py-2 text-right text-[#E6EDF3]">
                                {fmtPrice(fib.price)}
                              </td>
                              <td className="px-3.5 py-2 text-right text-[#8B949E]">
                                {fib.distancePercent.toFixed(2)}%
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Asian / London / NY Session Highs & Lows */}
                <div className="border border-[#222938] bg-[#0B0E14]">
                  <div className="border-b border-[#222938] px-3.5 py-2.5 text-xs font-semibold text-[#E6EDF3]">
                    Killzone &amp; Session Liquidity Highs / Lows
                  </div>
                  <div className="max-h-[360px] overflow-y-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 border-b border-[#222938] bg-[#0B0E14] text-[11px] text-[#8B949E]">
                        <tr>
                          <th className="px-3.5 py-2">Session Level</th>
                          <th className="px-3.5 py-2">Role</th>
                          <th className="px-3.5 py-2">Liquidity</th>
                          <th className="px-3.5 py-2 text-right">Price</th>
                          <th className="px-3.5 py-2 text-right">Distance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1D2432] font-mono tabular-nums">
                        {activeReport.sessionLevels.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="px-3.5 py-4 text-center font-sans text-[#8B949E]">
                              Session ranges available on intraday timeframes
                            </td>
                          </tr>
                        ) : (
                          activeReport.sessionLevels.map((sl) => (
                            <tr
                              key={sl.id}
                              onClick={() =>
                                handleFocusGuide(
                                  sl.price,
                                  sl.label,
                                  sl.kind === 'support' ? '#0ECB81' : '#F6465D'
                                )
                              }
                              className={`cursor-pointer ${
                                focusedGuide?.label === sl.label ? 'bg-[#162032]' : 'hover:bg-[#161B26]'
                              }`}
                            >
                              <td className="px-3.5 py-2 font-sans font-medium text-[#E6EDF3]">
                                {sl.label}
                              </td>
                              <td
                                className={`px-3.5 py-2 font-sans ${
                                  sl.kind === 'support' ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                                }`}
                              >
                                {sl.kind === 'support' ? 'Support' : 'Resistance'}
                              </td>
                              <td className="px-3.5 py-2 font-sans text-[#8B949E]">
                                {sl.swept ? 'Swept' : 'Resting'}
                              </td>
                              <td className="px-3.5 py-2 text-right text-[#E6EDF3]">
                                {fmtPrice(sl.price)}
                              </td>
                              <td className="px-3.5 py-2 text-right text-[#8B949E]">
                                {sl.distancePercent.toFixed(2)}%
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            ) : matrixTab === 'pivots_round' ? (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {/* Institutional Pivots & Session Anchors */}
                <div className="border border-[#222938] bg-[#0B0E14]">
                  <div className="border-b border-[#222938] px-3.5 py-2.5 text-xs font-semibold text-[#E6EDF3]">
                    Classic, Camarilla &amp; Institutional Anchors
                  </div>
                  <div className="max-h-[360px] overflow-y-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 border-b border-[#222938] bg-[#0B0E14] text-[11px] text-[#8B949E]">
                        <tr>
                          <th className="px-3.5 py-2">Level</th>
                          <th className="px-3.5 py-2">Model</th>
                          <th className="px-3.5 py-2 text-right">Price</th>
                          <th className="px-3.5 py-2 text-right">Distance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1D2432] font-mono tabular-nums">
                        {activeReport.pivots.map((piv) => (
                          <tr
                            key={piv.id}
                            onClick={() =>
                              handleFocusGuide(
                                piv.price,
                                `${piv.label} (${piv.family})`,
                                piv.role === 'support'
                                  ? '#0ECB81'
                                  : piv.role === 'resistance'
                                    ? '#F6465D'
                                    : '#F59E0B'
                              )
                            }
                            className={`cursor-pointer ${
                              focusedGuide?.label === `${piv.label} (${piv.family})`
                                ? 'bg-[#162032]'
                                : 'hover:bg-[#161B26]'
                            }`}
                          >
                            <td
                              className={`px-3.5 py-2 font-sans font-medium ${
                                piv.role === 'support'
                                  ? 'text-[#0ECB81]'
                                  : piv.role === 'resistance'
                                    ? 'text-[#F6465D]'
                                    : 'text-[#F59E0B]'
                              }`}
                            >
                              {piv.label}
                            </td>
                            <td className="px-3.5 py-2 font-sans text-[#8B949E]">{piv.family}</td>
                            <td className="px-3.5 py-2 text-right text-[#E6EDF3]">
                              {fmtPrice(piv.price)}
                            </td>
                            <td className="px-3.5 py-2 text-right text-[#8B949E]">
                              {piv.distancePercent.toFixed(2)}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* Psychological Round Numbers */}
                <div className="border border-[#222938] bg-[#0B0E14]">
                  <div className="border-b border-[#222938] px-3.5 py-2.5 text-xs font-semibold text-[#E6EDF3]">
                    Psychological Round Numbers
                  </div>
                  <div className="max-h-[360px] overflow-y-auto">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 border-b border-[#222938] bg-[#0B0E14] text-[11px] text-[#8B949E]">
                        <tr>
                          <th className="px-3.5 py-2">Round Level</th>
                          <th className="px-3.5 py-2">Role</th>
                          <th className="px-3.5 py-2 text-right">Historical Tests</th>
                          <th className="px-3.5 py-2 text-right">Distance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1D2432] font-mono tabular-nums">
                        {activeReport.roundNumbers.map((rn) => (
                          <tr
                            key={rn.price}
                            onClick={() =>
                              handleFocusGuide(
                                rn.price,
                                `Round ${rn.label}`,
                                rn.kind === 'support' ? '#0ECB81' : '#F6465D'
                              )
                            }
                            className={`cursor-pointer ${
                              focusedGuide?.label === `Round ${rn.label}`
                                ? 'bg-[#162032]'
                                : 'hover:bg-[#161B26]'
                            }`}
                          >
                            <td className="px-3.5 py-2 font-semibold text-[#E6EDF3]">{rn.label}</td>
                            <td
                              className={`px-3.5 py-2 font-sans ${
                                rn.kind === 'support' ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                              }`}
                            >
                              {rn.kind === 'support' ? 'Support' : 'Resistance'}
                            </td>
                            <td className="px-3.5 py-2 text-right text-[#C9D1D9]">{rn.touches}</td>
                            <td className="px-3.5 py-2 text-right text-[#8B949E]">
                              {rn.distancePercent.toFixed(2)}%
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            ) : filteredZones.length === 0 ? (
              <div className="border border-[#222938] bg-[#0B0E14] p-6 text-center text-xs text-[#8B949E]">
                No Support &amp; Resistance zones match the current filter.
              </div>
            ) : (
              <div className="max-h-[430px] overflow-auto border border-[#222938] bg-[#0B0E14]">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 z-10 border-b border-[#222938] bg-[#0B0E14] text-[11px] text-[#8B949E]">
                    <tr>
                      <th className="px-3 py-2.5">{isSimple ? 'Strength & Side' : 'Tier / Type'}</th>
                      <th className="px-3 py-2.5">
                        {isSimple ? 'Price Zone & Fail' : 'Proximal – Distal / Inv'}
                      </th>
                      <th className="px-3 py-2.5">
                        {isSimple ? 'Why This Level Matters' : 'Confluence & Freshness'}
                      </th>
                      <th className="px-3 py-2.5 text-right">
                        {isSimple ? 'Hold Rate' : 'Hold% / Avg Bounce'}
                      </th>
                      <th className="px-3 py-2.5 text-right">
                        {isSimple ? 'Tests / Bounces' : 'Tests / Rej / Swp'}
                      </th>
                      <th className="px-3 py-2.5 text-right">Distance</th>
                      <th className="px-3 py-2.5">
                        {isSimple ? 'Current Status' : 'Status & Last Reaction'}
                      </th>
                      <th className="px-3 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#1D2432] font-mono text-[11px] tabular-nums">
                    {filteredZones.map((zone) => {
                      const selected = zone.id === selectedZoneId;
                      const armed = armedAlertIds.has(zone.id);
                      return (
                        <tr
                          key={zone.id}
                          onClick={() => handleFocusZone(zone)}
                          className={`cursor-pointer transition-colors ${
                            selected ? 'bg-[#162032]' : 'hover:bg-[#161B26]'
                          }`}
                        >
                          <td className="px-3 py-2 whitespace-nowrap font-sans font-semibold">
                            <span className={`mr-1.5 inline-block border px-1 py-0.5 font-mono text-[10px] ${tierColor(zone.tier)}`}>
                              {isSimple ? simpleTierWord(zone.tier) : zone.tier}
                            </span>
                            {!isSimple && zone.zoneRole && (
                              <span
                                className={`mr-1.5 inline-block border px-1 py-0.5 font-mono text-[9px] font-bold ${
                                  zone.zoneRole === 'major'
                                    ? 'border-[#F59E0B]/50 text-[#F59E0B]'
                                    : 'border-[#6E7681]/50 text-[#8B949E]'
                                }`}
                              >
                                {zone.zoneRole.toUpperCase()}
                              </span>
                            )}
                            <span
                              className={
                                zone.kind === 'support' ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                              }
                            >
                              {zone.kind === 'support' ? 'Support' : 'Resistance'}
                            </span>
                            {zone.isFlip && (
                              <span className="ml-1.5 text-[10px] text-[#F59E0B]">
                                · {isSimple
                                  ? zone.flipDirection === 'R_TO_S'
                                    ? 'Ceiling→Floor'
                                    : 'Floor→Ceiling'
                                  : zone.flipDirection === 'R_TO_S'
                                    ? 'R→S'
                                    : 'S→R'}
                              </span>
                            )}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            <div className="font-semibold text-[#E6EDF3]">
                              {fmtPrice(zone.proximal)} – {fmtPrice(zone.distal)}
                            </div>
                            <div className="text-[10px] text-[#8B949E]">
                              {isSimple ? 'Fail' : 'Inv'} {fmtPrice(zone.invalidationPrice)}
                            </div>
                          </td>
                          <td className="px-3 py-2 font-sans">
                            <div className="flex items-center gap-1.5 text-xs font-medium text-[#E6EDF3]">
                              <span>{zone.label}</span>
                              <span className={`font-mono text-[10px] ${freshnessColor(zone.freshness)}`}>
                                · {zone.freshness}
                              </span>
                            </div>
                            <div className="mt-0.5 text-[11px] text-[#8B949E]">
                              {zone.confluenceSources.join(' · ')} ({zone.timeframes.join(', ')})
                              {!isSimple && zone.relativeVolumeRatio
                                ? ` · ${zone.relativeVolumeRatio.toFixed(1)}x vol`
                                : ''}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right whitespace-nowrap">
                            <div className="font-semibold text-[#38BDF8]">
                              {isSimple ? `${zone.holdRatePercent}%` : `${zone.holdRatePercent}% (${zone.strengthScore})`}
                            </div>
                            <div className="text-[10px] text-[#8B949E]">
                              {isSimple
                                ? `+${zone.avgReactionAtr}x avg move`
                                : `+${zone.avgReactionAtr} ATR avg`}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right text-[#C9D1D9] whitespace-nowrap">
                            {isSimple ? (
                              <>
                                {zone.touches} / <span className="text-[#0ECB81]">{zone.rejections}</span>
                              </>
                            ) : (
                              <>
                                {zone.touches} / <span className="text-[#0ECB81]">{zone.rejections}</span> /{' '}
                                <span className="text-[#38BDF8]">{zone.sweeps}</span>
                                {zone.touchMethodSummary && (
                                  <div className="text-[10px] text-[#8B949E]">
                                    {zone.touchMethodSummary.wickTouches}W/{zone.touchMethodSummary.bodyTouches}B/{zone.touchMethodSummary.gapJumps ?? 0}G
                                  </div>
                                )}
                              </>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right text-[#8B949E] whitespace-nowrap">
                            {isSimple
                              ? `${zone.distancePercent.toFixed(2)}% away`
                              : `${zone.distancePercent.toFixed(2)}% (${zone.distanceAtr} ATR)`}
                          </td>
                          <td className="px-3 py-2 font-sans whitespace-nowrap">
                            <div className={`font-medium ${statusColor(zone.status)}`}>
                              {zone.status}
                            </div>
                            <div className="text-[10px] text-[#8B949E]">
                              {zone.lastReactionType}
                            </div>
                          </td>
                          <td className="px-3 py-2 text-right">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleToggleZoneAlert(zone);
                                }}
                                title={armed ? 'Remove zone alert' : 'Alert when price reaches zone'}
                                className={`inline-flex items-center gap-1 border px-2 py-1 text-[10px] whitespace-nowrap shrink-0 cursor-pointer ${
                                  armed
                                    ? 'border-[#0ECB81]/60 bg-[#0ECB81]/15 text-[#0ECB81]'
                                    : 'border-[#222938] bg-[#12161F] text-[#8B949E] hover:border-[#38BDF8] hover:text-[#38BDF8]'
                                }`}
                              >
                                {armed ? <BellRing className="h-3 w-3" /> : <Bell className="h-3 w-3" />}
                                <span>{armed ? 'Armed' : 'Alert'}</span>
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleFocusZone(zone);
                                }}
                                className="inline-flex items-center gap-1 border border-[#222938] bg-[#12161F] px-2 py-1 text-[10px] text-[#38BDF8] hover:border-[#38BDF8] whitespace-nowrap shrink-0 cursor-pointer"
                              >
                                <Crosshair className="h-3 w-3" />
                                <span>Focus</span>
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
        </>
        )}
        </section>

        {/* Section 4: Signal History & Validation (IS/OOS/WF/Holdout Splits, BUY/SELL Parity & Ledger) */}
        <section
          data-sr-section="validation"
          aria-label="Signal History and Validation"
          className="space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border border-[#222938] bg-[#12161F] px-4 py-2.5 text-xs">
            <div>
              <h2 className="text-sm font-semibold text-[#E6EDF3]">
                04. Signal History &amp; Validation · IS / OOS / Walk-Forward &amp; BUY/SELL Parity
              </h2>
              <p className="text-[11px] text-[#8B949E]">
                Causal split validation, directional parity, empirical accuracy breakdowns, live forward ledger, and Google Sheet sync
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowValidationSection((v) => !v)}
              className="inline-flex items-center gap-1.5 border border-[#222938] bg-[#0B0E14] px-3 py-1.5 text-xs text-[#C9D1D9] hover:border-[#38BDF8] hover:text-white cursor-pointer"
            >
              {showValidationSection ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              <span>{showValidationSection ? 'Collapse Validation' : 'Expand Validation'}</span>
            </button>
          </div>

        {showValidationSection && (
        <>
        {/* 24/7 Google Sheet Webhook Sync */}
        <div ref={sheetSectionRef}>
          <GoogleSheetSyncPanel
            liveStatus={srSheetStatus}
            timezone={timezone}
            isSimple={isSimple}
            engineAllowedGrades={activeEngineGrades}
            openExternal={showSheetPanel}
            onOpenExternalChange={setShowSheetPanel}
          />
        </div>

        {/* Cleanly Separated S&R Causal Backtest & Live Forward Ledger */}
        <div className="border border-[#222938] bg-[#12161F] p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222938] pb-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <Target className="h-4 w-4 text-[#0ECB81]" />
                <div>
                  <h3 className="text-sm font-semibold text-[#E6EDF3]">
                    {historySourceTab === 'chart_replay'
                      ? isSimple
                        ? 'S&R Backtest (100% Causal · Zero Look-Ahead)'
                        : 'S&R-Only Walk-Forward Backtest (100% Causal)'
                      : isSimple
                        ? 'Saved Live Signals (Forward Tracker)'
                        : 'Saved Live Forward Ledger (Real-Time Triggers)'}
                  </h3>
                  <p className="text-[11px] text-[#8B949E]">
                    {historySourceTab === 'chart_replay'
                      ? 'Pure Support & Resistance walk-forward test: every bar only sees levels & trend known up to that candle (no future bias).'
                      : 'Real-time live Stage 3 BUY/SELL signals saved as candles close (completely separate from simulated backtest).'}
                  </p>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 border border-[#222938] bg-[#0B0E14] p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setHistorySourceTab('chart_replay')}
                  className={`px-2.5 py-1 font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                    historySourceTab === 'chart_replay'
                      ? 'bg-[#1C2638] text-[#38BDF8]'
                      : 'text-[#8B949E] hover:text-white'
                  }`}
                >
                  {isSimple
                    ? `S&R Backtest (${backtestHistoryRecords.length})`
                    : `S&R Backtest · Causal (${backtestHistoryRecords.length})`}
                </button>
                <button
                  type="button"
                  onClick={() => setHistorySourceTab('live_ledger')}
                  className={`px-2.5 py-1 font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                    historySourceTab === 'live_ledger'
                      ? 'bg-[#1C2638] text-[#0ECB81]'
                      : 'text-[#8B949E] hover:text-white'
                  }`}
                >
                  {isSimple
                    ? `Live Signals (${srSignalHistory.length})`
                    : `Live Forward Ledger (${srSignalHistory.length})`}
                </button>
              </div>

              {historySourceTab === 'live_ledger' && (
                <>
                  <button
                    type="button"
                    onClick={() => setHistoryAllMarkets((v) => !v)}
                    className={`border px-2.5 py-1 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
                      historyAllMarkets
                        ? 'border-[#38BDF8]/60 bg-[#162032] text-[#38BDF8]'
                        : 'border-[#222938] bg-[#0B0E14] text-[#8B949E] hover:text-white'
                    }`}
                  >
                    {historyAllMarkets ? 'All Markets' : `${symbol} · ${timeframe}`}
                  </button>
                  {!isSimple && srSignalHistory.length > 0 && (
                    <button
                      type="button"
                      onClick={() => void clearSRSignalHistory('all')}
                      className="flex items-center gap-1 border border-[#222938] bg-[#0B0E14] px-2.5 py-1 text-xs text-[#8B949E] hover:border-[#F6465D] hover:text-[#F6465D] whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Clear Ledger</span>
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          {isSimple && activeAccuracyStats.totalSignals > 0 && (
            <div className="border border-[#222938] bg-[#0B0E14] px-3.5 py-2.5 text-xs text-[#C9D1D9]">
              <span className="mr-2 inline-block border border-[#222938] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-[#38BDF8]">
                {historySourceTab === 'chart_replay' ? 'Causal S&R Backtest' : 'Live Forward'}
              </span>
              {activeAccuracyStats.closedSignals > 0 ? (() => {
                const netAvg = activeAccuracyStats.netAvgRealizedR ?? activeAccuracyStats.avgRealizedR;
                return (
                  <span>
                    Out of <strong className="text-[#E6EDF3]">{activeAccuracyStats.closedSignals}</strong> finished signals,{' '}
                    <strong className="text-[#0ECB81]">{activeAccuracyStats.tp1Wins}</strong> hit Target 1 (
                    <strong className="text-[#0ECB81]">{activeAccuracyStats.winRate.toFixed(1)}% win rate</strong>) · Net avg after costs{' '}
                    <strong className={netAvg >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'}>
                      {netAvg >= 0 ? '+' : ''}
                      {netAvg.toFixed(2)}x risk
                    </strong>
                    {activeAccuracyStats.expiredCount > 0
                      ? ` (includes ${activeAccuracyStats.expiredCount} timed-out exits)`
                      : ''}.
                  </span>
                );
              })() : (
                <span>
                  Tracking {activeAccuracyStats.openSignals} open confirmed signal(s) right now — results update automatically as candles close.
                </span>
              )}
            </div>
          )}

          {/* Small-Sample Provisional Banner */}
          {activeAccuracyStats.provisionalStats && (
            <div className="flex flex-wrap items-center justify-between gap-2 border border-[#F59E0B]/50 bg-[#F59E0B]/10 px-3.5 py-2 text-xs text-[#FBBF24]">
              <span>
                <strong>Provisional Sample (n = {activeAccuracyStats.resolvedSignals ?? activeAccuracyStats.closedSignals} &lt; 30):</strong>{' '}
                Win rate, profit factor, and tier calibration carry wide statistical uncertainty until at least 30 closed trades resolve.
              </span>
              {activeAccuracyStats.winRateCI95 && (
                <span className="font-mono text-[11px] tabular-nums">
                  95% Wilson CI: {activeAccuracyStats.winRateCI95.lower.toFixed(1)}% – {activeAccuracyStats.winRateCI95.upper.toFixed(1)}%
                </span>
              )}
            </div>
          )}

          {/* Accuracy Scorecard KPI Strip */}
          <div className={`grid grid-cols-2 gap-3 font-mono tabular-nums ${isSimple ? 'sm:grid-cols-4' : 'sm:grid-cols-3 lg:grid-cols-5'}`}>
            <div className="border border-[#222938] bg-[#0B0E14] px-3 py-2.5">
              <div className="font-sans text-[11px] text-[#8B949E]">
                {isSimple ? 'Closed Win Rate' : 'Closed Win Rate (TP1+)'}
              </div>
              <div
                className={`mt-1 text-lg font-semibold ${
                  activeAccuracyStats.winRate >= 55
                    ? 'text-[#0ECB81]'
                    : activeAccuracyStats.winRate >= 45
                      ? 'text-[#38BDF8]'
                      : 'text-[#E6EDF3]'
                }`}
              >
                {activeAccuracyStats.closedSignals > 0
                  ? `${activeAccuracyStats.winRate.toFixed(1)}%`
                  : '—'}
              </div>
              <div className="text-[10px] text-[#8B949E]">
                {activeAccuracyStats.tp1Wins} Won TP1 · {activeAccuracyStats.losses} SL
                {!isSimple && activeAccuracyStats.winRateCI95
                  ? ` · CI ${activeAccuracyStats.winRateCI95.lower.toFixed(0)}–${activeAccuracyStats.winRateCI95.upper.toFixed(0)}%`
                  : ''}
                {!isSimple && activeAccuracyStats.tp1ReachRate !== undefined
                  ? ` · TP1 Reach ${activeAccuracyStats.tp1ReachRate.toFixed(1)}% (${activeAccuracyStats.openAfterTp1Count ?? 0} open TP1)`
                  : ''}
              </div>
            </div>

            <div className="border border-[#222938] bg-[#0B0E14] px-3 py-2.5">
              <div className="font-sans text-[11px] text-[#8B949E]">
                {isSimple ? 'Full Target 2 Rate' : 'Full Target Rate (TP2)'}
              </div>
              <div className="mt-1 text-lg font-semibold text-[#38BDF8]">
                {activeAccuracyStats.closedSignals > 0
                  ? `${activeAccuracyStats.tp2HitRate.toFixed(1)}%`
                  : '—'}
              </div>
              <div className="text-[10px] text-[#8B949E]">
                {activeAccuracyStats.tp2Wins} Hit TP2 · {activeAccuracyStats.beAfterTp1Wins}{' '}
                {isSimple ? 'Protected Break-Even' : 'Safe BE'}
              </div>
            </div>

            {(() => {
              const netAvg = activeAccuracyStats.netAvgRealizedR ?? activeAccuracyStats.avgRealizedR;
              const netTotal = activeAccuracyStats.netTotalR ?? 0;
              const avgCost = activeAccuracyStats.avgEstimatedCostR ?? 0;
              const expCi = activeAccuracyStats.netExpectancyCI95;
              return (
                <div className="border border-[#222938] bg-[#0B0E14] px-3 py-2.5">
                  <div className="font-sans text-[11px] text-[#8B949E]">
                    {isSimple ? 'Net Gain per Trade' : 'Net Expectancy (After Cost)'}
                  </div>
                  <div
                    className={`mt-1 text-lg font-semibold ${
                      netAvg > 0
                        ? 'text-[#0ECB81]'
                        : netAvg < 0
                          ? 'text-[#F6465D]'
                          : 'text-[#E6EDF3]'
                    }`}
                  >
                    {activeAccuracyStats.closedSignals > 0
                      ? `${netAvg >= 0 ? '+' : ''}${netAvg.toFixed(2)}${isSimple ? 'x' : 'R'}`
                      : '—'}
                  </div>
                  <div className="text-[10px] text-[#8B949E]">
                    {isSimple
                      ? `Best +${activeAccuracyStats.avgMfeR.toFixed(1)}x · Dip -${activeAccuracyStats.avgMaeR.toFixed(1)}x`
                      : `Net ${netTotal >= 0 ? '+' : ''}${netTotal.toFixed(1)}R · Cost ~${avgCost.toFixed(2)}R${
                          expCi ? ` · 95% CI [${expCi.lower >= 0 ? '+' : ''}${expCi.lower.toFixed(2)}, ${expCi.upper >= 0 ? '+' : ''}${expCi.upper.toFixed(2)}]R` : ''
                        }`}
                  </div>
                </div>
              );
            })()}

            {!isSimple && (() => {
              const netPf = activeAccuracyStats.netProfitFactor ?? activeAccuracyStats.profitFactor;
              return (
                <div className="border border-[#222938] bg-[#0B0E14] px-3 py-2.5">
                  <div className="font-sans text-[11px] text-[#8B949E]">Net PF &amp; Max DD</div>
                  <div className="mt-1 text-lg font-semibold text-[#E6EDF3]">
                    {netPf !== null ? netPf.toFixed(2) : '—'}
                    {activeAccuracyStats.maxDrawdownR !== undefined && (
                      <span className="ml-2 text-xs text-[#F6465D]">
                        -{activeAccuracyStats.maxDrawdownR.toFixed(1)}R DD
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] text-[#8B949E]">
                    {activeAccuracyStats.profitFactor !== null
                      ? `Gross PF ${activeAccuracyStats.profitFactor.toFixed(2)}`
                      : 'Waiting for trades'}
                    {activeAccuracyStats.falseBreakoutRate !== undefined
                      ? ` · Fakeout ${activeAccuracyStats.falseBreakoutRate.toFixed(0)}%`
                      : ''}
                    {activeAccuracyStats.avgBarsToOutcome !== null
                      ? ` · ${activeAccuracyStats.avgBarsToOutcome}b avg`
                      : ''}
                  </div>
                </div>
              );
            })()}

            <div className="border border-[#222938] bg-[#0B0E14] px-3 py-2.5">
              <div className="font-sans text-[11px] text-[#8B949E]">
                {isSimple ? 'Orders & Trades Checked' : 'Orders & Completed Trades'}
              </div>
              <div className="mt-1 text-lg font-semibold text-[#E6EDF3]">
                {activeAccuracyStats.totalSignals}
                {activeAccuracyStats.provisionalStats && (
                  <span className="ml-1.5 border border-[#F59E0B]/50 px-1 py-0.5 text-[10px] text-[#FBBF24] align-middle">
                    PROVISIONAL
                  </span>
                )}
                {activeAccuracyStats.fillRate !== undefined && (
                  <span className="ml-2 text-xs font-normal text-[#38BDF8]">
                    {activeAccuracyStats.fillRate.toFixed(0)}% fill ({activeAccuracyStats.ordersFilled ?? 0}/{activeAccuracyStats.ordersPlaced ?? activeAccuracyStats.totalSignals})
                  </span>
                )}
              </div>
              <div className="text-[10px] text-[#8B949E]">
                {activeAccuracyStats.closedSignals} Closed · {activeAccuracyStats.openSignals + (activeAccuracyStats.openAfterTp1Count ?? 0)} Open
                {(activeAccuracyStats.pendingOrders ?? 0) > 0
                  ? ` · ${activeAccuracyStats.pendingOrders} Pending`
                  : ''}
                {(activeAccuracyStats.ordersPartiallyFilled ?? 0) > 0
                  ? ` · ${activeAccuracyStats.ordersPartiallyFilled} Partial`
                  : ''}
                {(activeAccuracyStats.ordersMissed ?? 0) > 0
                  ? ` · ${activeAccuracyStats.ordersMissed} Missed`
                  : ''}
                {(activeAccuracyStats.ordersCancelledInvalidated ?? 0) > 0
                  ? ` · ${activeAccuracyStats.ordersCancelledInvalidated} Cancelled`
                  : ''}
              </div>
            </div>
          </div>

          {/* BUY vs SELL Directional Parity Strip */}
          {activeAccuracyStats.totalSignals > 0 && (() => {
            const buyNet = directionalParitySummary.buy.netAvgRealizedR ?? directionalParitySummary.buy.avgRealizedR;
            const sellNet = directionalParitySummary.sell.netAvgRealizedR ?? directionalParitySummary.sell.avgRealizedR;
            return (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 font-mono text-xs tabular-nums">
                <div className="border border-[#222938] bg-[#0B0E14] px-3 py-2 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-sans text-[11px] font-semibold text-[#0ECB81]">BUY Parity</span>
                    <span className="ml-2 text-[11px] text-[#8B949E]">
                      {directionalParitySummary.buy.totalSignals} signals ({directionalParitySummary.buy.closedSignals} closed)
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="text-[#E6EDF3]">
                      {directionalParitySummary.buy.closedSignals > 0 ? `${directionalParitySummary.buy.winRate.toFixed(1)}% WR` : '—'}
                    </span>
                    <span className={`ml-2 ${buyNet >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'}`}>
                      {directionalParitySummary.buy.closedSignals > 0 ? `${buyNet >= 0 ? '+' : ''}${buyNet.toFixed(2)}R` : ''}
                    </span>
                  </div>
                </div>
                <div className="border border-[#222938] bg-[#0B0E14] px-3 py-2 flex items-center justify-between gap-2">
                  <div>
                    <span className="font-sans text-[11px] font-semibold text-[#F6465D]">SELL Parity</span>
                    <span className="ml-2 text-[11px] text-[#8B949E]">
                      {directionalParitySummary.sell.totalSignals} signals ({directionalParitySummary.sell.closedSignals} closed)
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="text-[#E6EDF3]">
                      {directionalParitySummary.sell.closedSignals > 0 ? `${directionalParitySummary.sell.winRate.toFixed(1)}% WR` : '—'}
                    </span>
                    <span className={`ml-2 ${sellNet >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'}`}>
                      {directionalParitySummary.sell.closedSignals > 0 ? `${sellNet >= 0 ? '+' : ''}${sellNet.toFixed(2)}R` : ''}
                    </span>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* Empirical Breakdown Tabs & BH-FDR Diagnostics (Pro View) */}
          {!isSimple && activeAccuracyStats.totalSignals > 0 && (() => {
            const renderBreakdownCard = (title: string, rows: SRAccuracyBreakdownRow[], showFdr = false) => (
              <div key={title} className="border border-[#222938] bg-[#0B0E14] p-3 space-y-2">
                <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[#C9D1D9]">
                  <span>{title}</span>
                  {showFdr && <span className="font-mono text-[10px] font-normal text-[#8B949E]">Net R · p / BH-FDR q</span>}
                </div>
                {rows.length === 0 ? (
                  <div className="text-[11px] text-[#6E7681]">No closed records yet</div>
                ) : (
                  <div className="space-y-1.5 font-mono text-[11px] tabular-nums">
                    {rows.map((row) => {
                      const netR = row.netAvgR ?? row.avgR;
                      const closedCount = row.resolved ?? (row.wins + row.losses);
                      return (
                        <div key={row.key} className="flex items-center justify-between gap-2">
                          <span className="font-sans text-[#C9D1D9] truncate">{row.label}</span>
                          <div className="flex items-center gap-2 shrink-0">
                            <span className="text-[#8B949E]">
                              {row.wins}W/{row.losses}L
                            </span>
                            <span
                              className={
                                row.winRate >= 55
                                  ? 'text-[#0ECB81]'
                                  : row.losses > row.wins
                                    ? 'text-[#F6465D]'
                                    : 'text-[#38BDF8]'
                              }
                            >
                              {closedCount > 0 ? `${row.winRate.toFixed(0)}%` : 'OPEN'}
                            </span>
                            <span
                              className={`w-14 text-right ${
                                netR > 0 ? 'text-[#0ECB81]' : netR < 0 ? 'text-[#F6465D]' : 'text-[#8B949E]'
                              }`}
                            >
                              {netR >= 0 ? '+' : ''}
                              {netR.toFixed(2)}R
                            </span>
                            {showFdr && row.fdrQValue !== undefined && row.fdrQValue !== null && (
                              <span
                                title={`p=${row.pValue?.toFixed(4) ?? '—'} · BH-FDR q=${row.fdrQValue.toFixed(4)}`}
                                className={`text-[10px] w-14 text-right ${
                                  row.fdrQValue < 0.1 ? 'text-[#0ECB81]' : 'text-[#6E7681]'
                                }`}
                              >
                                q={row.fdrQValue.toFixed(2)}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );

            return (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-semibold text-[#C9D1D9]">
                    Empirical Accuracy Breakdowns (Cost-Adjusted + Statistical Significance)
                  </div>
                  <div className="flex flex-wrap items-center gap-1 border border-[#222938] bg-[#0B0E14] p-0.5 text-[11px]">
                    {(
                      [
                        ['overview', 'Type · Tier · MTF'],
                        ['regime', 'Market Regimes'],
                        ['session', 'Sessions'],
                        ['freshness', 'Zone Freshness'],
                        ['markets', 'Symbol & Timeframe'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setAccuracyBreakdownTab(id)}
                        className={`px-2 py-0.5 whitespace-nowrap cursor-pointer ${
                          accuracyBreakdownTab === id
                            ? 'bg-[#1C2638] text-[#38BDF8]'
                            : 'text-[#8B949E] hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {accuracyBreakdownTab === 'overview' && (
                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-2 xl:grid-cols-4">
                    {renderBreakdownCard('By Signal Setup Type', activeAccuracyStats.bySetupKind, true)}
                    {renderBreakdownCard('By Zone Quality Tier', activeAccuracyStats.byTier, true)}
                    {renderBreakdownCard('By HTF Alignment', activeAccuracyStats.byMtfAlignment)}
                    {renderBreakdownCard('By Direction (BUY vs SELL)', activeAccuracyStats.byDirection ?? [])}
                  </div>
                )}

                {accuracyBreakdownTab === 'regime' && (
                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                    {renderBreakdownCard('By Market Regime', activeAccuracyStats.byMarketRegime ?? [])}
                    {renderBreakdownCard('By Signal Setup Type', activeAccuracyStats.bySetupKind, true)}
                  </div>
                )}

                {accuracyBreakdownTab === 'session' && (
                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                    {renderBreakdownCard('By Trading Session (UTC)', activeAccuracyStats.bySession ?? [])}
                    {renderBreakdownCard('By HTF Alignment', activeAccuracyStats.byMtfAlignment)}
                  </div>
                )}

                {accuracyBreakdownTab === 'freshness' && (
                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                    {renderBreakdownCard('By Zone Freshness', activeAccuracyStats.byFreshness ?? [])}
                    {renderBreakdownCard('By Zone Quality Tier', activeAccuracyStats.byTier, true)}
                  </div>
                )}

                {accuracyBreakdownTab === 'markets' && (
                  <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                    {renderBreakdownCard('By Instrument', activeAccuracyStats.bySymbol)}
                    {renderBreakdownCard('By Timeframe', activeAccuracyStats.byTimeframe)}
                  </div>
                )}
              </div>
            );
          })()}



          {/* Filter Strip + Grade Filter + Clickable Signal Ledger Table */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex flex-wrap items-center gap-1 border border-[#222938] bg-[#0B0E14] p-0.5 text-[11px]">
                {(
                  [
                    ['engine', `Rules (${activeEngineGrades.join('/')})`],
                    ['ALL', 'All Grades'],
                    ['A+', 'A+'],
                    ['A', 'A'],
                    ['B', 'B'],
                    ['C', 'C'],
                  ] as const
                ).map(([val, label]) => (
                  <button
                    key={val}
                    type="button"
                    onClick={() => setGradeViewFilter(val)}
                    className={`px-2 py-0.5 font-mono whitespace-nowrap shrink-0 cursor-pointer ${
                      gradeViewFilter === val
                        ? 'bg-[#1C2638] text-[#0ECB81]'
                        : 'text-[#8B949E] hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1 border border-[#222938] bg-[#0B0E14] p-0.5 text-[11px]">
                {(
                  [
                    ['ALL', isSimple ? 'All' : 'All Signals'],
                    ['WIN', isSimple ? 'Winners' : 'Winners (TP1+)'],
                    ['TP2', isSimple ? 'Target 2' : 'Full TP2'],
                    ['LOSS', isSimple ? 'Stopped Out' : 'Stopped (SL)'],
                    ['EXPIRED', isSimple ? 'Timed Out' : 'Expired'],
                    ['PENDING_FILL', isSimple ? 'Pending' : 'Pending Orders'],
                    ['OPEN', isSimple ? 'Running' : 'Open Trades'],
                    ['MISSED', isSimple ? 'Missed' : 'Missed Orders'],
                    ['CANCELLED_INVALIDATED', isSimple ? 'Cancelled' : 'Cancelled Orders'],
                  ] as const
                ).map(([code, label]) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setHistoryOutcomeFilter(code)}
                    className={`px-2 py-0.5 whitespace-nowrap shrink-0 cursor-pointer ${
                      historyOutcomeFilter === code
                        ? 'bg-[#1C2638] text-[#38BDF8]'
                        : 'text-[#8B949E] hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <span className="text-[11px] text-[#8B949E]">
              Click any row to view its Entry, Stop &amp; Targets on the chart
            </span>
          </div>

          {filteredHistoryRecords.length === 0 ? (
            <div className="border border-[#222938] bg-[#0B0E14] px-4 py-6 text-center text-xs text-[#8B949E]">
              No past confirmed signals match the selected filters yet. Every confirmed BUY/SELL signal and its outcome appears here automatically.
            </div>
          ) : (
            <div className="overflow-x-auto border border-[#222938] bg-[#0B0E14]">
              <table className={`w-full border-collapse text-left text-xs ${isSimple ? 'min-w-[640px]' : 'min-w-[820px]'}`}>
                <thead>
                  <tr className="border-b border-[#222938] bg-[#12161F] text-[10px] font-semibold uppercase tracking-wider text-[#8B949E]">
                    <th className="px-3 py-2">{isSimple ? 'Time' : 'Entry Time'}</th>
                    <th className="px-3 py-2">{isSimple ? 'Market & Side' : 'Market · Level'}</th>
                    {!isSimple && <th className="px-3 py-2">Signal Type</th>}
                    <th className="px-3 py-2">{isSimple ? 'Order & Fill · Targets' : 'Order / Fill · SL / TP1 / TP2'}</th>
                    <th className="px-3 py-2">{isSimple ? 'Result' : 'Outcome & Return'}</th>
                    {!isSimple && <th className="px-3 py-2">Peak Excur. (MFE / MAE)</th>}
                    <th className="px-3 py-2 text-right">{isSimple ? 'Chart' : 'Chart Box'}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1D2432] font-mono text-[11px] tabular-nums">
                  {filteredHistoryRecords.slice(0, 30).map((rec) => {
                    const p = getInstrumentMeta(rec.symbol).pricePrecision;
                    const pFmt = (v: number) => (Number.isFinite(v) ? v.toFixed(p) : '—');
                    const isWin =
                      rec.outcome === 'TP1_HIT' ||
                      rec.outcome === 'TP2_HIT' ||
                      rec.outcome === 'BE_AFTER_TP1';
                    const isLoss = rec.outcome === 'SL_HIT';
                    const isMissed = rec.outcome === 'MISSED';
                    const isCancelled = rec.outcome === 'CANCELLED_INVALIDATED';
                    const isPendingOrder = rec.outcome === 'PENDING_FILL';
                    const isFocused = focusedSetup?.id === rec.id;
                    const outcomeText = isSimple
                      ? rec.outcome === 'TP2_HIT'
                        ? '✓ Hit Target 2'
                        : rec.outcome === 'BE_AFTER_TP1'
                          ? '✓ Target 1 + Break-Even'
                          : rec.outcome === 'TP1_HIT'
                            ? '✓ Target 1 · Running'
                            : rec.outcome === 'SL_HIT'
                              ? '× Stop Loss Hit'
                              : rec.outcome === 'EXPIRED'
                                ? '○ Timed Out'
                                : isMissed
                                  ? '○ Order Missed'
                                  : isCancelled
                                    ? '⊘ Order Cancelled'
                                    : isPendingOrder
                                      ? '⏳ Limit Pending'
                                      : '● Open'
                      : rec.outcome === 'TP2_HIT'
                        ? '✓ TP2 HIT'
                        : rec.outcome === 'BE_AFTER_TP1'
                          ? '✓ TP1 + BE'
                          : rec.outcome === 'TP1_HIT'
                            ? '✓ TP1 · RUNNING'
                            : rec.outcome === 'SL_HIT'
                              ? '× SL HIT'
                              : rec.outcome === 'EXPIRED'
                                ? 'EXPIRED'
                                : isMissed
                                  ? 'MISSED (UNFILLED)'
                                  : isCancelled
                                    ? 'CANCELLED (SL BEFORE FILL)'
                                    : isPendingOrder
                                      ? 'LIMIT PENDING'
                                      : '● OPEN';

                    return (
                      <tr
                        key={rec.id}
                        onClick={() => handleFocusHistoryRecord(rec)}
                        className={`cursor-pointer transition-colors ${
                          isFocused ? 'bg-[#162032]' : 'hover:bg-[#12161F]'
                        }`}
                      >
                        <td className="px-3 py-2 text-[#8B949E] whitespace-nowrap">
                          {fmtAlertMs(rec.entryTime)}
                        </td>
                        <td className="px-3 py-2 font-sans text-[#E6EDF3]">
                          <div className="flex items-center gap-1.5 font-medium">
                            {isSimple && (
                              <span
                                className={`font-mono font-bold ${
                                  rec.direction === 'BUY' ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                                }`}
                              >
                                {rec.direction}
                              </span>
                            )}
                            <span>
                              {rec.symbol} {rec.timeframe} · {rec.sourceLabel}
                            </span>
                          </div>
                          <div className="flex items-center gap-2 font-mono text-[10px] text-[#8B949E]">
                            {(() => {
                              const recGrade = classifySRRecordGrade(rec);
                              return (
                                <>
                                  <span className={`font-semibold ${gradeBadgeClass(recGrade)}`}>
                                    Grade {recGrade}
                                  </span>
                                  <span>
                                    {isSimple
                                      ? `· ${simpleTierWord(rec.levelTier)} · Score ${rec.confluenceScore}`
                                      : `· ${rec.levelStrength} [${rec.levelTier}] · ${rec.mtfAligned ? 'With Trend' : 'Counter MTF'} · Score ${rec.confluenceScore}`}
                                  </span>
                                </>
                              );
                            })()}
                          </div>
                        </td>
                        {!isSimple && (
                          <td className="px-3 py-2">
                            <span
                              className={`font-bold ${
                                rec.direction === 'BUY' ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                              }`}
                            >
                              {rec.direction}
                            </span>{' '}
                            <span className="font-sans text-[#C9D1D9]">
                              {formatSRSetupKindLabel(rec.setupKind)}
                            </span>
                          </td>
                        )}
                        <td className="px-3 py-2 text-[#C9D1D9] whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span>Limit {pFmt(rec.limitPrice ?? rec.entryPrice)}</span>
                            {rec.fillStatus === 'PARTIALLY_FILLED' && (
                              <span className="border border-[#F59E0B]/50 bg-[#F59E0B]/10 px-1 py-0.2 text-[9px] font-bold text-[#FBBF24]">
                                {Math.round((rec.fillRateRatio ?? 0.5) * 100)}% FILL
                              </span>
                            )}
                            {rec.fillStatus === 'FILLED' && (
                              <span className="border border-[#0ECB81]/40 bg-[#0ECB81]/10 px-1 py-0.2 text-[9px] font-bold text-[#0ECB81]">FILLED</span>
                            )}
                            {rec.fillStatus === 'MISSED' && (
                              <span className="border border-[#6E7681]/40 bg-[#12161F] px-1 py-0.2 text-[9px] text-[#8B949E]">MISSED</span>
                            )}
                            {rec.fillStatus === 'INVALIDATED' && (
                              <span className="border border-[#F6465D]/40 bg-[#F6465D]/10 px-1 py-0.2 text-[9px] text-[#F6465D]">SL BEFORE FILL</span>
                            )}
                          </div>
                          <div className="text-[10px] text-[#8B949E]">
                            SL <span className="text-[#F6465D]">{pFmt(rec.stopLoss)}</span> · TP1 <span className="text-[#0ECB81]">{pFmt(rec.tp1)}</span> · TP2 <span className="text-[#38BDF8]">{pFmt(rec.tp2)}</span>
                          </div>
                        </td>
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span
                            className={`font-semibold ${
                              isWin
                                ? 'text-[#0ECB81]'
                                : isLoss
                                  ? 'text-[#F6465D]'
                                  : 'text-[#38BDF8]'
                            }`}
                          >
                            {outcomeText}
                          </span>
                          {(() => {
                            const displayR = rec.netRealizedR ?? rec.realizedR;
                            if (displayR === null) return null;
                            return (
                              <span
                                className={`ml-1.5 ${
                                  displayR >= 0 ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                                }`}
                                title={
                                  rec.realizedR !== null && rec.netRealizedR !== undefined && rec.netRealizedR !== null
                                    ? `Gross ${rec.realizedR >= 0 ? '+' : ''}${rec.realizedR.toFixed(2)}R · Est. Cost ${(rec.estimatedCostR ?? 0).toFixed(2)}R`
                                    : undefined
                                }
                              >
                                ({displayR >= 0 ? '+' : ''}
                                {displayR.toFixed(2)}
                                {isSimple ? 'x' : 'R'})
                              </span>
                            );
                          })()}
                        </td>
                        {!isSimple && (
                          <td className="px-3 py-2 text-[#8B949E] whitespace-nowrap">
                            <span className="text-[#0ECB81]">+{rec.maxFavorableR.toFixed(2)}R</span>
                            <span> / </span>
                            <span className="text-[#F6465D]">-{rec.maxAdverseR.toFixed(2)}R</span>
                            {rec.barsToOutcome ? ` · ${rec.barsToOutcome}b` : ''}
                          </td>
                        )}
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleFocusHistoryRecord(rec);
                            }}
                            className={`border px-2 py-0.5 text-[10px] whitespace-nowrap shrink-0 cursor-pointer ${
                              isFocused
                                ? 'border-[#38BDF8] bg-[#162032] text-[#38BDF8]'
                                : 'border-[#222938] bg-[#12161F] text-[#C9D1D9] hover:border-[#38BDF8]'
                            }`}
                          >
                            {isFocused ? 'Active' : isSimple ? 'Show Box' : 'Plot Box'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
        </>
        )}
        </section>
      </div>
    </div>
  );
}
