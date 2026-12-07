import {
  Crosshair,
  Play,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { INSTRUMENTS, getInstrumentMeta } from '../../shared/constants/index.ts';
import type {
  InstrumentSymbol,
  SRScreenerResponse,
  SRScreenerSignalItem,
  SRSignalQualityGrade,
  SmartAlertConfig,
  SmartTradeSetupAlert,
  Timeframe,
} from '../../shared/types/index.ts';
import {
  classifySRSetupGrade,
  doesSetupMatchSmartConfig,
} from '../../analysis/sr-signals/history.ts';
import { formatSRSetupKindLabel } from '../../analysis/sr-signals/scoring.ts';
import { evaluateSetupExecutionEligibility } from '../../analysis/sr-signals/eligibility.ts';

const ALL_SCREENER_TIMEFRAMES: readonly Timeframe[] = ['1m', '5m', '15m', '30m', '1H', '4H', '1D'];
const CORE_SCAN_TIMEFRAMES: readonly Timeframe[] = ['5m', '15m', '1H', '4H'];
const ALL_GRADES: readonly SRSignalQualityGrade[] = ['A+', 'A', 'B', 'C'];

type StageFilter = 'ALL_LIVE' | 'READY' | 'WATCH' | 'APPROACH' | 'EXPIRED' | 'ALL';
type DirectionFilter = 'ALL' | 'BUY' | 'SELL';
type SortKey = 'priority' | 'score' | 'rr' | 'newest';

interface SRAllInstrumentsScreenerProps {
  screenerData: SRScreenerResponse | null;
  fallbackAlerts: SmartTradeSetupAlert[];
  smartAlertConfig: SmartAlertConfig;
  quotes: Record<string, { price: number } | undefined>;
  activeSymbol: InstrumentSymbol;
  activeTimeframe: Timeframe;
  focusedSetupId?: string | null;
  scanning: boolean;
  executingSetupId: string | null;
  timezone: string;
  isSimple: boolean;
  onScanMarkets: (timeframes: Timeframe[]) => Promise<void>;
  onFocusSignal: (setup: SmartTradeSetupAlert) => void;
  onExecutePaper: (setup: SmartTradeSetupAlert) => Promise<void>;
}

function gradeTextColor(grade: SRSignalQualityGrade): string {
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

export function SRAllInstrumentsScreener({
  screenerData,
  fallbackAlerts,
  smartAlertConfig,
  quotes,
  activeSymbol,
  activeTimeframe,
  focusedSetupId,
  scanning,
  executingSetupId,
  timezone,
  isSimple,
  onScanMarkets,
  onFocusSignal,
  onExecutePaper,
}: SRAllInstrumentsScreenerProps) {
  const [selectedSymbols, setSelectedSymbols] = useState<InstrumentSymbol[]>([]);
  const [selectedTimeframes, setSelectedTimeframes] = useState<Timeframe[]>([]);
  const [selectedGrades, setSelectedGrades] = useState<SRSignalQualityGrade[]>([]);
  const [onlyEngineRules, setOnlyEngineRules] = useState(false);
  const [directionFilter, setDirectionFilter] = useState<DirectionFilter>('ALL');
  const [stageFilter, setStageFilter] = useState<StageFilter>('ALL_LIVE');
  const [minScore, setMinScore] = useState<number>(0);
  const [sortBy, setSortBy] = useState<SortKey>('priority');
  const [searchText, setSearchText] = useState('');

  const fmtTime = (ms: number | null | undefined) => {
    if (!ms) return '—';
    try {
      return new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(new Date(ms));
    } catch {
      return '—';
    }
  };

  const mergedSignals = useMemo<SRScreenerSignalItem[]>(() => {
    const byKey = new Map<string, SRScreenerSignalItem>();
    for (const item of screenerData?.signals ?? []) {
      byKey.set(item.dedupeKey, item);
    }
    for (const alert of fallbackAlerts) {
      if (!byKey.has(alert.dedupeKey)) {
        const livePrice = quotes[alert.symbol]?.price ?? null;
        byKey.set(alert.dedupeKey, {
          ...alert,
          grade: classifySRSetupGrade(alert),
          matchesEngineRules: doesSetupMatchSmartConfig(alert, smartAlertConfig),
          livePrice: Number.isFinite(livePrice) ? livePrice : null,
        });
      }
    }
    return Array.from(byKey.values());
  }, [screenerData, fallbackAlerts, quotes, smartAlertConfig]);

  const marketCards = useMemo(() => {
    return INSTRUMENTS.map((inst) => {
      const serverCard = screenerData?.marketSummaries?.find((m) => m.symbol === inst.symbol);
      const quotePrice = quotes[inst.symbol]?.price;
      const livePrice =
        typeof quotePrice === 'number' && Number.isFinite(quotePrice) && quotePrice > 0
          ? quotePrice
          : serverCard?.livePrice ?? null;

      const symLive = mergedSignals.filter(
        (s) => s.symbol === inst.symbol && s.status !== 'EXPIRED'
      );
      const gradeCounts: Record<SRSignalQualityGrade, number> = {
        'A+': 0,
        A: 0,
        B: 0,
        C: 0,
      };
      let readyCount = 0;
      let watchCount = 0;
      for (const s of symLive) {
        gradeCounts[s.grade]++;
        if (s.stage === 'RETEST_CONFIRMED' && s.status === 'TRIGGERED') {
          readyCount++;
        } else {
          watchCount++;
        }
      }

      return {
        symbol: inst.symbol,
        name: inst.name,
        precision: inst.pricePrecision,
        livePrice,
        readyCount,
        watchCount,
        gradeCounts,
      };
    });
  }, [screenerData, quotes, mergedSignals]);

  const filteredSignals = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const gradeRank: Record<SRSignalQualityGrade, number> = { 'A+': 4, A: 3, B: 2, C: 1 };
    const stageRank = (s: SRScreenerSignalItem) => {
      if (s.status === 'EXPIRED') return 0;
      if (s.stage === 'RETEST_CONFIRMED' && s.status === 'TRIGGERED') return 4;
      if (s.stage === 'BREAKOUT_CONFIRMED') return 3;
      if (s.stage === 'APPROACH') return 2;
      return 1;
    };

    const list = mergedSignals.filter((s) => {
      if (selectedSymbols.length > 0 && !selectedSymbols.includes(s.symbol)) return false;
      if (selectedTimeframes.length > 0 && !selectedTimeframes.includes(s.timeframe)) return false;
      if (selectedGrades.length > 0 && !selectedGrades.includes(s.grade)) return false;
      if (onlyEngineRules && !s.matchesEngineRules) return false;
      if (directionFilter !== 'ALL' && s.direction !== directionFilter) return false;
      if (minScore > 0 && s.confluenceScore < minScore) return false;

      if (stageFilter === 'ALL_LIVE' && s.status === 'EXPIRED') return false;
      if (
        stageFilter === 'READY' &&
        !(s.stage === 'RETEST_CONFIRMED' && s.status === 'TRIGGERED')
      ) {
        return false;
      }
      if (
        stageFilter === 'WATCH' &&
        !(s.stage === 'BREAKOUT_CONFIRMED' && s.status !== 'EXPIRED')
      ) {
        return false;
      }
      if (stageFilter === 'APPROACH' && !(s.stage === 'APPROACH' && s.status !== 'EXPIRED')) {
        return false;
      }
      if (stageFilter === 'EXPIRED' && s.status !== 'EXPIRED') return false;

      if (q.length > 0) {
        const hay = `${s.symbol} ${s.timeframe} ${s.direction} ${s.grade} ${s.sourceLabel} ${s.paPattern ?? ''} ${formatSRSetupKindLabel(s.setupKind)} ${s.mtfTrend}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortBy === 'score') {
        return b.confluenceScore - a.confluenceScore || b.updatedAt - a.updatedAt;
      }
      if (sortBy === 'rr') {
        const rrA = a.netRiskRewardRatio ?? a.riskRewardRatio;
        const rrB = b.netRiskRewardRatio ?? b.riskRewardRatio;
        return rrB - rrA || b.confluenceScore - a.confluenceScore;
      }
      if (sortBy === 'newest') {
        return (b.triggeredAt ?? b.updatedAt) - (a.triggeredAt ?? a.updatedAt);
      }
      return (
        stageRank(b) - stageRank(a) ||
        gradeRank[b.grade] - gradeRank[a.grade] ||
        b.confluenceScore - a.confluenceScore ||
        b.updatedAt - a.updatedAt
      );
    });
  }, [
    mergedSignals,
    selectedSymbols,
    selectedTimeframes,
    selectedGrades,
    onlyEngineRules,
    directionFilter,
    minScore,
    stageFilter,
    searchText,
    sortBy,
  ]);

  const toggleSymbol = (sym: InstrumentSymbol) => {
    setSelectedSymbols((prev) =>
      prev.includes(sym) ? prev.filter((x) => x !== sym) : [...prev, sym]
    );
  };

  const toggleTimeframe = (tf: Timeframe) => {
    setSelectedTimeframes((prev) =>
      prev.includes(tf) ? prev.filter((x) => x !== tf) : [...prev, tf]
    );
  };

  const toggleGrade = (grade: SRSignalQualityGrade) => {
    setOnlyEngineRules(false);
    setSelectedGrades((prev) =>
      prev.includes(grade) ? prev.filter((x) => x !== grade) : [...prev, grade]
    );
  };

  const resetFilters = () => {
    setSelectedSymbols([]);
    setSelectedTimeframes([]);
    setSelectedGrades([]);
    setOnlyEngineRules(false);
    setDirectionFilter('ALL');
    setStageFilter('ALL_LIVE');
    setMinScore(0);
    setSortBy('priority');
    setSearchText('');
  };

  const scanTargetTfs =
    selectedTimeframes.length > 0 ? selectedTimeframes : [...CORE_SCAN_TIMEFRAMES];

  return (
    <div className="border border-[#222938] bg-[#12161F] p-4 space-y-4">
      {/* Header & Scan Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222938] pb-3">
        <div>
          <h3 className="text-sm font-semibold text-[#E6EDF3]">
            All-Instruments Signal Screener
          </h3>
          <p className="text-[11px] text-[#8B949E]">
            View and filter S&amp;R signals across all instruments, timeframes, and grades (A+ / A / B / C) in one window
            {screenerData?.scannedAt ? ` · Last scanned ${fmtTime(screenerData.scannedAt)}` : ''}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void onScanMarkets(scanTargetTfs)}
            disabled={scanning}
            className="inline-flex items-center gap-1.5 border border-[#0ECB81]/60 bg-[#0ECB81]/10 px-3 py-1.5 text-xs font-semibold text-[#0ECB81] hover:bg-[#0ECB81]/20 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
            <span>
              {scanning
                ? 'Scanning All Instruments...'
                : selectedTimeframes.length > 0
                  ? `Scan Selected TFs (${selectedTimeframes.join('·')})`
                  : 'Scan All Markets (5m·15m·1H·4H)'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => void onScanMarkets([...ALL_SCREENER_TIMEFRAMES])}
            disabled={scanning}
            className="inline-flex items-center gap-1.5 border border-[#38BDF8]/50 bg-[#162032] px-3 py-1.5 text-xs font-medium text-[#38BDF8] hover:bg-[#1E2C45] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <span>Scan All 7 TFs</span>
          </button>
        </div>
      </div>

      {/* 4-Market Pulse Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {marketCards.map((card) => {
          const isSelected = selectedSymbols.includes(card.symbol);
          return (
            <button
              key={card.symbol}
              type="button"
              onClick={() => toggleSymbol(card.symbol)}
              className={`border px-3.5 py-2.5 text-left transition-colors cursor-pointer ${
                isSelected
                  ? 'border-[#38BDF8] bg-[#162032]'
                  : 'border-[#222938] bg-[#0B0E14] hover:border-[#38BDF8]/50'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-[#E6EDF3]">
                  {card.symbol}
                </span>
                <span className="font-mono text-xs text-[#C9D1D9] tabular-nums">
                  {card.livePrice !== null ? card.livePrice.toFixed(card.precision) : '—'}
                </span>
              </div>
              <div className="mt-1.5 flex items-center justify-between font-mono text-[11px] tabular-nums">
                <span className={card.readyCount > 0 ? 'text-[#0ECB81] font-semibold' : 'text-[#8B949E]'}>
                  {card.readyCount} Ready
                </span>
                <span className="text-[#8B949E]">{card.watchCount} Watch</span>
              </div>
              <div className="mt-1 flex items-center gap-2 font-mono text-[10px] text-[#8B949E] tabular-nums">
                <span className="text-[#0ECB81]">A+:{card.gradeCounts['A+']}</span>
                <span aria-hidden="true">·</span>
                <span className="text-[#38BDF8]">A:{card.gradeCounts.A}</span>
                <span aria-hidden="true">·</span>
                <span className="text-[#FBBF24]">B:{card.gradeCounts.B}</span>
                <span aria-hidden="true">·</span>
                <span className="text-[#C084FC]">C:{card.gradeCounts.C}</span>
              </div>
            </button>
          );
        })}
      </div>

      {/* Multi-Dimensional Filter Controls */}
      <div className="border border-[#222938] bg-[#0B0E14] p-3 space-y-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-3">
          {/* Instrument Filter */}
          <div className="flex flex-wrap items-center gap-1">
            <span className="mr-1 text-[11px] font-medium text-[#8B949E]">Markets:</span>
            <button
              type="button"
              onClick={() => setSelectedSymbols([])}
              className={`border px-2 py-1 font-mono text-[11px] whitespace-nowrap cursor-pointer ${
                selectedSymbols.length === 0
                  ? 'border-[#38BDF8]/60 bg-[#162032] text-[#38BDF8]'
                  : 'border-[#222938] bg-[#12161F] text-[#8B949E] hover:text-white'
              }`}
            >
              All
            </button>
            {INSTRUMENTS.map((inst) => (
              <button
                key={inst.symbol}
                type="button"
                onClick={() => toggleSymbol(inst.symbol)}
                className={`border px-2 py-1 font-mono text-[11px] whitespace-nowrap cursor-pointer ${
                  selectedSymbols.includes(inst.symbol)
                    ? 'border-[#38BDF8]/60 bg-[#162032] text-[#38BDF8]'
                    : 'border-[#222938] bg-[#12161F] text-[#8B949E] hover:text-white'
                }`}
              >
                {inst.symbol}
              </button>
            ))}
          </div>

          {/* Timeframe Filter */}
          <div className="flex flex-wrap items-center gap-1">
            <span className="mr-1 text-[11px] font-medium text-[#8B949E]">Timeframe:</span>
            <button
              type="button"
              onClick={() => setSelectedTimeframes([])}
              className={`border px-2 py-1 font-mono text-[11px] whitespace-nowrap cursor-pointer ${
                selectedTimeframes.length === 0
                  ? 'border-[#0ECB81]/60 bg-[#0ECB81]/10 text-[#0ECB81]'
                  : 'border-[#222938] bg-[#12161F] text-[#8B949E] hover:text-white'
              }`}
            >
              All
            </button>
            {ALL_SCREENER_TIMEFRAMES.map((tf) => (
              <button
                key={tf}
                type="button"
                onClick={() => toggleTimeframe(tf)}
                className={`border px-2 py-1 font-mono text-[11px] whitespace-nowrap cursor-pointer ${
                  selectedTimeframes.includes(tf)
                    ? 'border-[#0ECB81]/60 bg-[#0ECB81]/10 text-[#0ECB81]'
                    : 'border-[#222938] bg-[#12161F] text-[#8B949E] hover:text-white'
                }`}
              >
                {tf}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#1D2432] pt-2.5">
          <div className="flex flex-wrap items-center gap-3">
            {/* Grade Filter */}
            <div className="flex flex-wrap items-center gap-1">
              <span className="mr-1 text-[11px] font-medium text-[#8B949E]">Grade:</span>
              <button
                type="button"
                onClick={() => {
                  setSelectedGrades([]);
                  setOnlyEngineRules(false);
                }}
                className={`border px-2 py-1 font-mono text-[11px] whitespace-nowrap cursor-pointer ${
                  selectedGrades.length === 0 && !onlyEngineRules
                    ? 'border-[#38BDF8]/60 bg-[#162032] text-[#38BDF8]'
                    : 'border-[#222938] bg-[#12161F] text-[#8B949E] hover:text-white'
                }`}
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setOnlyEngineRules((v) => !v)}
                className={`border px-2 py-1 font-mono text-[11px] whitespace-nowrap cursor-pointer ${
                  onlyEngineRules
                    ? 'border-[#0ECB81]/60 bg-[#0ECB81]/10 text-[#0ECB81]'
                    : 'border-[#222938] bg-[#12161F] text-[#8B949E] hover:text-white'
                }`}
              >
                Engine Rules
              </button>
              {ALL_GRADES.map((g) => (
                <button
                  key={g}
                  type="button"
                  onClick={() => toggleGrade(g)}
                  className={`border px-2.5 py-1 font-mono text-[11px] font-semibold whitespace-nowrap cursor-pointer ${
                    selectedGrades.includes(g)
                      ? `border-[#38BDF8] bg-[#162032] ${gradeTextColor(g)}`
                      : 'border-[#222938] bg-[#12161F] text-[#8B949E] hover:text-white'
                  }`}
                >
                  {g}
                </button>
              ))}
            </div>

            {/* Direction */}
            <div className="flex items-center gap-1 border border-[#222938] bg-[#12161F] p-0.5 font-mono text-[11px]">
              {(['ALL', 'BUY', 'SELL'] as const).map((dir) => (
                <button
                  key={dir}
                  type="button"
                  onClick={() => setDirectionFilter(dir)}
                  className={`px-2 py-0.5 whitespace-nowrap cursor-pointer ${
                    directionFilter === dir
                      ? dir === 'BUY'
                        ? 'bg-[#0ECB81]/20 text-[#0ECB81]'
                        : dir === 'SELL'
                          ? 'bg-[#F6465D]/20 text-[#F6465D]'
                          : 'bg-[#1C2638] text-[#38BDF8]'
                      : 'text-[#8B949E] hover:text-white'
                  }`}
                >
                  {dir === 'ALL' ? 'Both Sides' : dir}
                </button>
              ))}
            </div>

            {/* Stage */}
            <select
              aria-label="Filter signal stage"
              value={stageFilter}
              onChange={(e) => setStageFilter(e.target.value as StageFilter)}
              className="border border-[#222938] bg-[#12161F] px-2.5 py-1 text-[11px] text-[#E6EDF3]"
            >
              <option value="ALL_LIVE">All Active (Ready + Watch)</option>
              <option value="READY">Ready to Trade Only</option>
              <option value="WATCH">Pullback Watch Only</option>
              <option value="APPROACH">Approaching Level Only</option>
              <option value="EXPIRED">Expired / Missed</option>
              <option value="ALL">Everything</option>
            </select>

            {/* Min Score */}
            <select
              aria-label="Minimum confluence score"
              value={minScore}
              onChange={(e) => setMinScore(Number(e.target.value))}
              className="border border-[#222938] bg-[#12161F] px-2.5 py-1 font-mono text-[11px] text-[#E6EDF3]"
            >
              <option value={0}>Score: Any</option>
              <option value={45}>Score ≥ 45</option>
              <option value={60}>Score ≥ 60</option>
              <option value={75}>Score ≥ 75</option>
            </select>

            {/* Sort */}
            <select
              aria-label="Sort screener signals"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortKey)}
              className="border border-[#222938] bg-[#12161F] px-2.5 py-1 text-[11px] text-[#E6EDF3]"
            >
              <option value="priority">Sort: Stage &amp; Grade</option>
              <option value="score">Sort: Highest Score</option>
              <option value="rr">Sort: Best Net R:R</option>
              <option value="newest">Sort: Latest Time</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[#6E7681]" />
              <input
                type="text"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="Search level, pattern..."
                className="w-44 border border-[#222938] bg-[#12161F] py-1 pl-6 pr-2 text-[11px] text-[#E6EDF3] placeholder:text-[#6E7681]"
              />
            </div>

            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex items-center gap-1 border border-[#222938] bg-[#12161F] px-2.5 py-1 text-[11px] text-[#8B949E] hover:border-[#38BDF8] hover:text-white whitespace-nowrap cursor-pointer"
            >
              <SlidersHorizontal className="h-3 w-3" />
              <span>Reset</span>
            </button>
          </div>
        </div>
      </div>

      {/* Results Count Line */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#8B949E]">
        <span className="font-mono tabular-nums">
          Showing <strong className="text-[#E6EDF3]">{filteredSignals.length}</strong> of{' '}
          {mergedSignals.length} cross-market setups
        </span>
        <span>
          Click any row or Focus Chart to switch the chart above to that instrument &amp; timeframe
        </span>
      </div>

      {/* Screener Table */}
      {filteredSignals.length === 0 ? (
        <div className="border border-[#222938] bg-[#0B0E14] px-4 py-8 text-center text-xs text-[#8B949E] space-y-2.5">
          <div>
            No cross-market signals match the current filter criteria.
          </div>
          <div>
            <button
              type="button"
              onClick={() => void onScanMarkets(scanTargetTfs)}
              disabled={scanning}
              className="border border-[#38BDF8]/50 bg-[#162032] px-3 py-1.5 text-xs font-medium text-[#38BDF8] hover:bg-[#1E2C45] cursor-pointer disabled:opacity-50"
            >
              {scanning ? 'Scanning Markets...' : 'Scan All Instruments Now'}
            </button>
          </div>
        </div>
      ) : (
        <div className="max-h-[520px] overflow-auto border border-[#222938] bg-[#0B0E14]">
          <table className="w-full min-w-[960px] border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 border-b border-[#222938] bg-[#12161F] text-[10px] font-semibold uppercase tracking-wider text-[#8B949E]">
              <tr>
                <th className="px-3 py-2.5">Market · TF</th>
                <th className="px-3 py-2.5">Side · Grade</th>
                <th className="px-3 py-2.5">Setup &amp; Stage</th>
                <th className="px-3 py-2.5">Entry Zone</th>
                <th className="px-3 py-2.5">Stop Loss</th>
                <th className="px-3 py-2.5">TP1 / TP2</th>
                <th className="px-3 py-2.5 text-right">Net R:R</th>
                <th className="px-3 py-2.5 text-right">Score</th>
                <th className="px-3 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#1D2432] font-mono text-[11px] tabular-nums">
              {filteredSignals.map((sig) => {
                const p = getInstrumentMeta(sig.symbol).pricePrecision;
                const pFmt = (v: number) => (Number.isFinite(v) ? v.toFixed(p) : '—');
                const isReady = sig.stage === 'RETEST_CONFIRMED' && sig.status === 'TRIGGERED';
                const stageLabel =
                  sig.status === 'EXPIRED'
                    ? sig.expiryReason?.includes('Missed') ||
                      sig.confirmationStatusLabel.includes('Missed')
                      ? 'Missed'
                      : 'Expired'
                    : isReady
                      ? 'Ready to Trade'
                      : sig.stage === 'BREAKOUT_CONFIRMED'
                        ? 'Pullback Watch'
                        : 'Approaching';
                const eligibility = evaluateSetupExecutionEligibility({
                  setupKind: sig.stage === 'APPROACH' ? 'approach_watch' : sig.setupKind,
                  symbol: sig.symbol,
                  timeframe: sig.timeframe,
                  estimatedCostR: sig.estimatedCostR,
                  setup: sig,
                });
                const isCurrentChart =
                  sig.symbol === activeSymbol &&
                  sig.timeframe === activeTimeframe &&
                  focusedSetupId === sig.id;
                const netRr = sig.netRiskRewardRatio ?? sig.riskRewardRatio;

                return (
                  <tr
                    key={sig.dedupeKey}
                    onClick={() => onFocusSignal(sig)}
                    className={`cursor-pointer transition-colors ${
                      isCurrentChart ? 'bg-[#162032]' : 'hover:bg-[#161B26]'
                    }`}
                  >
                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <div className="font-semibold text-[#E6EDF3]">
                        {sig.symbol} <span className="text-[#38BDF8]">{sig.timeframe}</span>
                      </div>
                      <div className="text-[10px] text-[#8B949E]">
                        {sig.livePrice !== null ? `Live ${pFmt(sig.livePrice)}` : '—'}
                      </div>
                    </td>

                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`font-bold ${
                            sig.direction === 'BUY' ? 'text-[#0ECB81]' : 'text-[#F6465D]'
                          }`}
                        >
                          {sig.direction}
                        </span>
                        <span className="text-[#6E7681]">·</span>
                        <span className={`font-bold ${gradeTextColor(sig.grade)}`}>
                          Grade {sig.grade}
                        </span>
                      </div>
                      <div className="font-sans text-[10px] text-[#8B949E]">
                        {sig.matchesEngineRules ? 'Matches Signal Rules' : 'Screener Only'}
                      </div>
                    </td>

                    <td className="px-3 py-2.5 font-sans">
                      <div className="flex items-center gap-1.5 text-xs font-medium text-[#E6EDF3]">
                        <span>{sig.sourceLabel}</span>
                        <span className="text-[#6E7681]">·</span>
                        <span
                          className={`font-mono text-[10px] font-semibold ${
                            sig.status === 'EXPIRED'
                              ? 'text-[#F6465D]'
                              : isReady
                                ? 'text-[#0ECB81]'
                                : sig.stage === 'BREAKOUT_CONFIRMED'
                                  ? 'text-[#38BDF8]'
                                  : 'text-[#FBBF24]'
                          }`}
                        >
                          {stageLabel}
                        </span>
                      </div>
                      <div className="mt-0.5 text-[10px] text-[#8B949E]">
                        {formatSRSetupKindLabel(sig.setupKind)} · MTF {sig.mtfTrend}
                        {!isSimple && sig.paPattern ? ` · ${sig.paPattern}` : ''}
                      </div>
                    </td>

                    <td className="px-3 py-2.5 whitespace-nowrap text-[#E6EDF3]">
                      <div>
                        {pFmt(sig.entryZone.lower)}–{pFmt(sig.entryZone.upper)}
                      </div>
                      <div className="text-[10px] text-[#8B949E]">
                        Entry {pFmt(sig.entryPrice)}
                      </div>
                    </td>

                    <td className="px-3 py-2.5 whitespace-nowrap text-[#F6465D]">
                      {pFmt(sig.stopLoss)}
                    </td>

                    <td className="px-3 py-2.5 whitespace-nowrap">
                      <div className="text-[#0ECB81]">{pFmt(sig.tp1)}</div>
                      <div className="text-[10px] text-[#38BDF8]">{pFmt(sig.tp2)}</div>
                    </td>

                    <td className="px-3 py-2.5 text-right whitespace-nowrap font-semibold text-[#38BDF8]">
                      1:{netRr.toFixed(2)}
                    </td>

                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      <div className="font-semibold text-[#E6EDF3]">
                        {sig.confluenceScore}/100
                      </div>
                      <div className="text-[10px] text-[#8B949E]">
                        {fmtTime(sig.triggeredAt ?? sig.updatedAt)}
                      </div>
                    </td>

                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onFocusSignal(sig);
                          }}
                          className="inline-flex items-center gap-1 border border-[#222938] bg-[#12161F] px-2 py-1 text-[10px] text-[#38BDF8] hover:border-[#38BDF8] whitespace-nowrap cursor-pointer"
                        >
                          <Crosshair className="h-3 w-3" />
                          <span>Chart</span>
                        </button>
                        {isReady && eligibility.paperAllowed && (
                          <button
                            type="button"
                            disabled={executingSetupId === sig.id}
                            onClick={(e) => {
                              e.stopPropagation();
                              void onExecutePaper(sig);
                            }}
                            className="inline-flex items-center gap-1 border border-[#0ECB81]/50 bg-[#0ECB81]/10 px-2 py-1 text-[10px] font-semibold text-[#0ECB81] hover:bg-[#0ECB81]/20 whitespace-nowrap cursor-pointer disabled:opacity-50"
                          >
                            <Play className="h-3 w-3" />
                            <span>{executingSetupId === sig.id ? '...' : 'Paper'}</span>
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
