import {
  BellRing,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Volume2,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { DEFAULT_SMART_ALERT_CONFIG } from '../../shared/constants/index.ts';
import type {
  SRSignalProfilePreset,
  SRSignalQualityGrade,
  SmartAlertConfig,
  Timeframe,
} from '../../shared/types/index.ts';
import { resolveEffectiveAllowedGrades } from '../../analysis/sr-signals/history.ts';

const ALL_GRADES: readonly SRSignalQualityGrade[] = ['A+', 'A', 'B', 'C'];
const SR_TIMEFRAMES: readonly Timeframe[] = ['1m', '5m', '15m', '30m', '1H', '4H', '1D'];

interface ProfileOption {
  id: Exclude<SRSignalProfilePreset, 'custom'>;
  title: string;
  subtitle: string;
  grades: SRSignalQualityGrade[];
  patch: Partial<SmartAlertConfig>;
}

const SIGNAL_PROFILES: readonly ProfileOption[] = [
  {
    id: 'strict_aplus',
    title: 'Strict A+',
    subtitle: 'Highest selectivity · S/A/TL levels, MTF + candle PA + >=1.5 R:R',
    grades: ['A+'],
    patch: {
      signalProfile: 'strict_aplus',
      strictAPlusMode: true,
      allowedGrades: ['A+'],
      includeWeakLevels: false,
      retestMinConfirmScore: 74,
      minRiskReward: 1.5,
      minNetRiskReward: 1.25,
      requireMtfAlignment: true,
      requirePaConfirmationOnRetest: true,
    },
  },
  {
    id: 'balanced_a',
    title: 'Balanced (A+ · A)',
    subtitle: 'Strong levels · Allows Grade A setups with solid R:R & score >= 65',
    grades: ['A+', 'A'],
    patch: {
      signalProfile: 'balanced_a',
      strictAPlusMode: false,
      allowedGrades: ['A+', 'A'],
      includeWeakLevels: false,
      retestMinConfirmScore: 65,
      minRiskReward: 1.3,
      minNetRiskReward: 1.1,
      requireMtfAlignment: true,
      requirePaConfirmationOnRetest: true,
    },
  },
  {
    id: 'active_b',
    title: 'Active Flow (A+ · A · B)',
    subtitle: 'Unlocks B-tier levels, counter-trend bounces & higher trade frequency',
    grades: ['A+', 'A', 'B'],
    patch: {
      signalProfile: 'active_b',
      strictAPlusMode: false,
      allowedGrades: ['A+', 'A', 'B'],
      includeWeakLevels: true,
      retestMinConfirmScore: 55,
      minRiskReward: 1.15,
      minNetRiskReward: 1.0,
      requireMtfAlignment: false,
      requirePaConfirmationOnRetest: true,
    },
  },
  {
    id: 'all_signals',
    title: 'All Signals (A+ · A · B · C)',
    subtitle: 'Full signal stream across S/A/B/C tiers with minimal filtering',
    grades: ['A+', 'A', 'B', 'C'],
    patch: {
      signalProfile: 'all_signals',
      strictAPlusMode: false,
      allowedGrades: ['A+', 'A', 'B', 'C'],
      includeWeakLevels: true,
      retestMinConfirmScore: 40,
      minRiskReward: 1.0,
      minNetRiskReward: 0.9,
      requireMtfAlignment: false,
      requirePaConfirmationOnRetest: false,
    },
  },
];

const GRADE_DESCRIPTIONS: Record<SRSignalQualityGrade, { name: string; rule: string }> = {
  'A+': {
    name: 'Grade A+',
    rule: 'Strong S/A/TL · MTF + PA · Net RR >= 1.25 · Score >= 75',
  },
  A: {
    name: 'Grade A',
    rule: 'Strong S/A/TL · Score >= 65 (allows slightly lower RR / neutral MTF)',
  },
  B: {
    name: 'Grade B',
    rule: 'Moderate Tier B zones or Score >= 52 · More swing & bounce setups',
  },
  C: {
    name: 'Grade C',
    rule: 'Early / Tier C zones or Score < 52 · Maximum signal volume',
  },
};

export function SRSignalSettingsPanel({
  config,
  symbol,
  timeframe,
  scanning,
  soundEnabled,
  browserAlertsEnabled,
  onUpdateConfig,
  onResetConfig,
  onApplyAndRescan,
  onToggleSound,
  onToggleBrowserAlerts,
  onOpenSheetSettings,
  onClose,
}: {
  config: SmartAlertConfig;
  symbol: string;
  timeframe: Timeframe;
  scanning: boolean;
  soundEnabled: boolean;
  browserAlertsEnabled: boolean;
  onUpdateConfig: (partial: Partial<SmartAlertConfig>) => Promise<void>;
  onResetConfig: () => Promise<void>;
  onApplyAndRescan: () => Promise<void>;
  onToggleSound: () => void;
  onToggleBrowserAlerts: () => void;
  onOpenSheetSettings: () => void;
  onClose: () => void;
}) {
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const activeGrades = useMemo(() => resolveEffectiveAllowedGrades(config), [config]);

  const activeProfileId = useMemo<SRSignalProfilePreset>(() => {
    const sortedActive = [...activeGrades].sort().join(',');
    for (const p of SIGNAL_PROFILES) {
      const sortedPreset = [...p.grades].sort().join(',');
      if (sortedActive === sortedPreset) {
        if (p.id === 'strict_aplus' && config.strictAPlusMode !== false) return 'strict_aplus';
        if (p.id !== 'strict_aplus' && config.strictAPlusMode === false) return p.id;
      }
    }
    return 'custom';
  }, [activeGrades, config.strictAPlusMode]);

  const handleSelectProfile = async (profile: ProfileOption) => {
    await onUpdateConfig(profile.patch);
    setStatusNote(`Profile set to ${profile.title}. Click "Rescan ${symbol} ${timeframe}" to refresh chart & signals.`);
  };

  const handleToggleGrade = async (grade: SRSignalQualityGrade) => {
    const exists = activeGrades.includes(grade);
    let nextGrades: SRSignalQualityGrade[];
    if (exists) {
      if (activeGrades.length === 1) return;
      nextGrades = activeGrades.filter((g) => g !== grade);
    } else {
      nextGrades = ALL_GRADES.filter((g) => activeGrades.includes(g) || g === grade);
    }

    const onlyAPlus = nextGrades.length === 1 && nextGrades[0] === 'A+';
    const needsWeak = nextGrades.includes('B') || nextGrades.includes('C');
    const recommendedFloor = nextGrades.includes('C')
      ? 40
      : nextGrades.includes('B')
        ? 55
        : nextGrades.includes('A')
          ? 65
          : 74;

    const patch: Partial<SmartAlertConfig> = {
      signalProfile: 'custom',
      strictAPlusMode: onlyAPlus ? config.strictAPlusMode : false,
      allowedGrades: nextGrades,
      includeWeakLevels: needsWeak ? true : config.includeWeakLevels,
    };

    if (!exists && config.retestMinConfirmScore > recommendedFloor) {
      patch.retestMinConfirmScore = recommendedFloor;
    }
    if (!exists && (grade === 'B' || grade === 'C')) {
      if (config.minRiskReward > 1.2) patch.minRiskReward = 1.1;
      if ((config.minNetRiskReward ?? 1.1) > 1.0) patch.minNetRiskReward = 0.95;
      if (grade === 'C') {
        patch.requireMtfAlignment = false;
        patch.requirePaConfirmationOnRetest = false;
      }
    }

    await onUpdateConfig(patch);
    setStatusNote(`Active grades updated to ${nextGrades.join(', ')}.`);
  };

  const handleStrictModeToggle = async (strict: boolean) => {
    if (strict) {
      await onUpdateConfig({
        signalProfile: 'strict_aplus',
        strictAPlusMode: true,
        allowedGrades: ['A+'],
        includeWeakLevels: false,
      });
      setStatusNote('Strict A+ lock enabled.');
    } else {
      const fallbackGrades =
        activeGrades.length === 1 && activeGrades[0] === 'A+'
          ? (['A+', 'A'] as SRSignalQualityGrade[])
          : activeGrades;
      await onUpdateConfig({
        signalProfile: 'custom',
        strictAPlusMode: false,
        allowedGrades: fallbackGrades,
      });
      setStatusNote('Custom grade rules unlocked.');
    }
  };

  const handleRescan = async () => {
    await onApplyAndRescan();
    setStatusNote(`Rescanned ${symbol} ${timeframe} with grades: ${activeGrades.join(', ')}.`);
  };

  return (
    <section
      aria-label="Signal & Alert Rules"
      className="border border-[#2B3548] bg-[#12161F] p-4 space-y-4 text-xs"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#222938] pb-3">
        <div>
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="h-4 w-4 text-[#38BDF8]" />
            <h2 className="text-sm font-semibold text-[#E6EDF3]">
              Signal Grades &amp; Alert Rules
            </h2>
            <span className="font-mono text-[11px] text-[#38BDF8] tabular-nums">
              Active: {activeGrades.join(' · ')}
            </span>
          </div>
          <p className="mt-0.5 text-[11px] text-[#8B949E]">
            Choose a preset or pick exact grades (A+, A, B, C). Controls live setups, chart signals, and what feeds your Google Sheet sync.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onOpenSheetSettings}
            className="inline-flex items-center gap-1.5 border border-[#222938] bg-[#0B0E14] px-3 py-1.5 text-xs font-medium text-[#C9D1D9] hover:border-[#38BDF8] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            <FileSpreadsheet className="h-3.5 w-3.5 text-[#0ECB81]" />
            <span>Sheet Sync Filters</span>
          </button>

          <button
            type="button"
            onClick={() => void onResetConfig()}
            className="inline-flex items-center gap-1.5 border border-[#222938] bg-[#0B0E14] px-3 py-1.5 text-xs font-medium text-[#8B949E] hover:border-[#38BDF8] hover:text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>Reset Strict A+</span>
          </button>

          <button
            type="button"
            onClick={() => void handleRescan()}
            disabled={scanning}
            className="inline-flex items-center gap-1.5 border border-[#0ECB81]/60 bg-[#0ECB81]/15 px-3 py-1.5 text-xs font-semibold text-[#0ECB81] hover:bg-[#0ECB81]/25 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
            <span>{scanning ? 'Scanning...' : `Rescan ${symbol} ${timeframe}`}</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close signal settings"
            className="border border-[#222938] bg-[#0B0E14] p-1.5 text-[#8B949E] hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Step 1: One-Click Signal Profiles */}
      <div className="space-y-2">
        <div className="text-[11px] font-semibold text-[#C9D1D9]">
          1. Quick Signal Profiles
        </div>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {SIGNAL_PROFILES.map((profile) => {
            const selected = activeProfileId === profile.id;
            return (
              <button
                key={profile.id}
                type="button"
                onClick={() => void handleSelectProfile(profile)}
                className={`border p-3 text-left transition-colors cursor-pointer ${
                  selected
                    ? 'border-[#38BDF8] bg-[#162032]'
                    : 'border-[#222938] bg-[#0B0E14] hover:border-[#38BDF8]/50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className={`font-semibold ${selected ? 'text-[#38BDF8]' : 'text-[#E6EDF3]'}`}>
                    {profile.title}
                  </span>
                  <span className="font-mono text-[10px] text-[#0ECB81]">
                    {selected ? 'Active' : profile.grades.join('/')}
                  </span>
                </div>
                <p className="mt-1 text-[11px] leading-snug text-[#8B949E]">
                  {profile.subtitle}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* Step 2: Custom Grade Picker (A+ / A / B / C) & Core Filters */}
      <div className="grid grid-cols-1 gap-4 border-t border-[#222938] pt-3 lg:grid-cols-12">
        {/* Left: Grade Toggles */}
        <div className="space-y-2 lg:col-span-6">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-[#C9D1D9]">
              2. Signal Grades Allowed (Click to Toggle A+, A, B, C)
            </span>
            <label className="flex items-center gap-1.5 text-[11px] text-[#8B949E] cursor-pointer">
              <input
                type="checkbox"
                checked={config.strictAPlusMode !== false}
                onChange={(e) => void handleStrictModeToggle(e.target.checked)}
                className="accent-[#38BDF8]"
              />
              <span>Strict A+ Only Lock</span>
            </label>
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {ALL_GRADES.map((grade) => {
              const enabled = activeGrades.includes(grade);
              const meta = GRADE_DESCRIPTIONS[grade];
              return (
                <button
                  key={grade}
                  type="button"
                  onClick={() => void handleToggleGrade(grade)}
                  title={meta.rule}
                  className={`border px-3 py-2 text-left transition-colors cursor-pointer ${
                    enabled
                      ? grade === 'A+'
                        ? 'border-[#0ECB81]/70 bg-[#0ECB81]/15 text-[#0ECB81]'
                        : grade === 'A'
                          ? 'border-[#38BDF8]/70 bg-[#162032] text-[#38BDF8]'
                          : grade === 'B'
                            ? 'border-[#F59E0B]/70 bg-[#F59E0B]/15 text-[#FBBF24]'
                            : 'border-[#C084FC]/70 bg-[#C084FC]/15 text-[#C084FC]'
                      : 'border-[#222938] bg-[#0B0E14] text-[#8B949E] hover:text-[#E6EDF3]'
                  }`}
                >
                  <div className="flex items-center justify-between font-mono text-xs font-bold">
                    <span>{grade}</span>
                    <span className="text-[10px] font-normal">
                      {enabled ? 'ON' : 'OFF'}
                    </span>
                  </div>
                  <div className="mt-1 font-sans text-[10px] leading-tight text-[#8B949E]">
                    {grade === 'A+'
                      ? 'Top S/A · All Gates'
                      : grade === 'A'
                        ? 'Strong S/A · Score 65+'
                        : grade === 'B'
                          ? 'Tier B · Score 52+'
                          : 'Tier C · Early / High Vol'}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Numeric Floors & Core Toggles */}
        <div className="space-y-3 lg:col-span-6">
          <div className="text-[11px] font-semibold text-[#C9D1D9]">
            3. Quality &amp; Risk Thresholds
          </div>
          <div className="grid grid-cols-3 gap-2.5 font-mono tabular-nums">
            <label className="space-y-1">
              <span className="block font-sans text-[11px] text-[#8B949E]">Min Score (30–90)</span>
              <input
                type="number"
                step={2}
                min={30}
                max={90}
                value={config.retestMinConfirmScore}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 30 && v <= 90) {
                    void onUpdateConfig({
                      signalProfile: 'custom',
                      retestMinConfirmScore: Math.round(v),
                    });
                  }
                }}
                className="w-full border border-[#222938] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#E6EDF3] focus:border-[#38BDF8] focus:outline-none"
              />
            </label>

            <label className="space-y-1">
              <span className="block font-sans text-[11px] text-[#8B949E]">Min Gross R:R</span>
              <input
                type="number"
                step={0.1}
                min={0.8}
                max={5}
                value={config.minRiskReward}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 0.8 && v <= 5) {
                    void onUpdateConfig({
                      signalProfile: 'custom',
                      minRiskReward: v,
                    });
                  }
                }}
                className="w-full border border-[#222938] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#E6EDF3] focus:border-[#38BDF8] focus:outline-none"
              />
            </label>

            <label className="space-y-1">
              <span className="block font-sans text-[11px] text-[#8B949E]">Min Net R:R</span>
              <input
                type="number"
                step={0.05}
                min={0.7}
                max={4}
                value={config.minNetRiskReward ?? DEFAULT_SMART_ALERT_CONFIG.minNetRiskReward ?? 1.1}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 0.7 && v <= 4) {
                    void onUpdateConfig({
                      signalProfile: 'custom',
                      minNetRiskReward: v,
                    });
                  }
                }}
                className="w-full border border-[#222938] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#E6EDF3] focus:border-[#38BDF8] focus:outline-none"
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[11px]">
            <label className="flex items-center gap-1.5 text-[#E6EDF3] cursor-pointer">
              <input
                type="checkbox"
                checked={config.includeWeakLevels}
                onChange={(e) =>
                  void onUpdateConfig({
                    signalProfile: 'custom',
                    strictAPlusMode: e.target.checked ? false : config.strictAPlusMode,
                    includeWeakLevels: e.target.checked,
                  })
                }
                className="accent-[#38BDF8]"
              />
              <span>Include B/C Levels</span>
            </label>

            <label className="flex items-center gap-1.5 text-[#E6EDF3] cursor-pointer">
              <input
                type="checkbox"
                checked={config.requireMtfAlignment}
                onChange={(e) =>
                  void onUpdateConfig({
                    signalProfile: 'custom',
                    strictAPlusMode: !e.target.checked ? false : config.strictAPlusMode,
                    requireMtfAlignment: e.target.checked,
                  })
                }
                className="accent-[#38BDF8]"
              />
              <span>Require HTF Trend Alignment</span>
            </label>

            <label className="flex items-center gap-1.5 text-[#E6EDF3] cursor-pointer">
              <input
                type="checkbox"
                checked={config.requirePaConfirmationOnRetest}
                onChange={(e) =>
                  void onUpdateConfig({
                    signalProfile: 'custom',
                    strictAPlusMode: !e.target.checked ? false : config.strictAPlusMode,
                    requirePaConfirmationOnRetest: e.target.checked,
                  })
                }
                className="accent-[#38BDF8]"
              />
              <span>Require Candle Pattern</span>
            </label>

            <label className="flex items-center gap-1.5 text-[#E6EDF3] cursor-pointer">
              <input
                type="checkbox"
                checked={config.enabled}
                onChange={(e) => void onUpdateConfig({ enabled: e.target.checked })}
                className="accent-[#0ECB81]"
              />
              <span>Engine Active</span>
            </label>
          </div>
        </div>
      </div>

      {/* Notification Stages & Sound/Push */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#222938] pt-3">
        <div className="flex flex-wrap items-center gap-3 text-[11px]">
          <span className="font-semibold text-[#C9D1D9]">Alert Stages:</span>
          {(
            [
              ['RETEST_CONFIRMED', 'Ready to Trade (Entry)'],
              ['BREAKOUT_CONFIRMED', 'Breakout Watch (Pullback)'],
              ['APPROACH', 'Approaching Level'],
            ] as const
          ).map(([stg, label]) => (
            <label key={stg} className="flex items-center gap-1.5 text-[#E6EDF3] cursor-pointer">
              <input
                type="checkbox"
                checked={config.notifyStages[stg]}
                onChange={(e) =>
                  void onUpdateConfig({
                    notifyStages: {
                      ...config.notifyStages,
                      [stg]: e.target.checked,
                    },
                  })
                }
                className="accent-[#0ECB81]"
              />
              <span>{label}</span>
            </label>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onToggleSound}
            className={`inline-flex items-center gap-1.5 border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer ${
              soundEnabled
                ? 'border-[#38BDF8]/60 bg-[#162032] text-[#38BDF8]'
                : 'border-[#222938] bg-[#0B0E14] text-[#8B949E] hover:text-white'
            }`}
          >
            <Volume2 className="h-3.5 w-3.5" />
            <span>Sound {soundEnabled ? 'On' : 'Off'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleBrowserAlerts}
            className={`inline-flex items-center gap-1.5 border px-2.5 py-1 text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer ${
              browserAlertsEnabled
                ? 'border-[#0ECB81]/60 bg-[#0ECB81]/15 text-[#0ECB81]'
                : 'border-[#222938] bg-[#0B0E14] text-[#8B949E] hover:text-white'
            }`}
          >
            <BellRing className="h-3.5 w-3.5" />
            <span>Push {browserAlertsEnabled ? 'On' : 'Off'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="inline-flex items-center gap-1 border border-[#222938] bg-[#0B0E14] px-2.5 py-1 text-[11px] text-[#C9D1D9] hover:border-[#38BDF8] whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>{showAdvanced ? 'Hide Advanced Detection' : 'Advanced Detection & MTF'}</span>
            {showAdvanced ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Collapsible Advanced Quant Detection Parameters */}
      {showAdvanced && (
        <div className="space-y-3 border-t border-[#222938] pt-3">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6 font-mono tabular-nums">
            <label className="space-y-1">
              <span className="block font-sans text-[11px] text-[#8B949E]">Approach Dist (ATR)</span>
              <input
                type="number"
                step={0.1}
                min={0.2}
                max={3}
                value={config.approachDistanceAtr}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 0.2 && v <= 3) {
                    void onUpdateConfig({ approachDistanceAtr: v });
                  }
                }}
                className="w-full border border-[#222938] bg-[#0B0E14] px-2 py-1 text-xs text-[#E6EDF3]"
              />
            </label>

            <label className="space-y-1">
              <span className="block font-sans text-[11px] text-[#8B949E]">Breakout Buffer (ATR)</span>
              <input
                type="number"
                step={0.02}
                min={0.05}
                max={1}
                value={config.breakoutCloseBufferAtr}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 0.05 && v <= 1) {
                    void onUpdateConfig({ breakoutCloseBufferAtr: v });
                  }
                }}
                className="w-full border border-[#222938] bg-[#0B0E14] px-2 py-1 text-xs text-[#E6EDF3]"
              />
            </label>

            <label className="space-y-1">
              <span className="block font-sans text-[11px] text-[#8B949E]">Min Breakout Body</span>
              <input
                type="number"
                step={0.05}
                min={0.2}
                max={0.9}
                value={config.breakoutMinBodyRatio}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 0.2 && v <= 0.9) {
                    void onUpdateConfig({ breakoutMinBodyRatio: v });
                  }
                }}
                className="w-full border border-[#222938] bg-[#0B0E14] px-2 py-1 text-xs text-[#E6EDF3]"
              />
            </label>

            <label className="space-y-1">
              <span className="block font-sans text-[11px] text-[#8B949E]">Breakout Vol Mult</span>
              <input
                type="number"
                step={0.05}
                min={0.8}
                max={3}
                value={config.breakoutVolumeMultiplier}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 0.8 && v <= 3) {
                    void onUpdateConfig({ breakoutVolumeMultiplier: v });
                  }
                }}
                className="w-full border border-[#222938] bg-[#0B0E14] px-2 py-1 text-xs text-[#E6EDF3]"
              />
            </label>

            <label className="space-y-1">
              <span className="block font-sans text-[11px] text-[#8B949E]">Retest Tol (ATR)</span>
              <input
                type="number"
                step={0.05}
                min={0.1}
                max={1.2}
                value={config.retestToleranceAtr}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v) && v >= 0.1 && v <= 1.2) {
                    void onUpdateConfig({ retestToleranceAtr: v });
                  }
                }}
                className="w-full border border-[#222938] bg-[#0B0E14] px-2 py-1 text-xs text-[#E6EDF3]"
              />
            </label>

            <label className="space-y-1">
              <span className="block font-sans text-[11px] text-[#8B949E]">Retest Window / Expiry</span>
              <div className="flex gap-1.5">
                <input
                  type="number"
                  step={1}
                  min={4}
                  max={40}
                  title="Retest window in bars"
                  value={config.retestMaxBars}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v >= 4 && v <= 40) {
                      void onUpdateConfig({ retestMaxBars: Math.round(v) });
                    }
                  }}
                  className="w-1/2 border border-[#222938] bg-[#0B0E14] px-2 py-1 text-xs text-[#E6EDF3]"
                />
                <input
                  type="number"
                  step={15}
                  min={30}
                  max={1440}
                  title="Setup expiry in minutes"
                  value={config.setupExpiryMinutes}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v >= 30 && v <= 1440) {
                      void onUpdateConfig({ setupExpiryMinutes: Math.round(v) });
                    }
                  }}
                  className="w-1/2 border border-[#222938] bg-[#0B0E14] px-2 py-1 text-xs text-[#E6EDF3]"
                />
              </div>
            </label>
          </div>

          <div className="space-y-1.5">
            <div className="text-[11px] font-medium text-[#8B949E]">
              Multi-Timeframe Hierarchy (Closed HTF Candles Only)
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {(
                [
                  ['htfMajor', 'HTF Major', '4H'],
                  ['htfBias', 'HTF Bias', '1H'],
                  ['setupTf', 'Setup TF', '15m'],
                  ['confirmTf', 'Confirm TF', '5m'],
                  ['refineTf', 'Refine TF', '1m'],
                ] as const
              ).map(([key, label, defVal]) => (
                <label key={key} className="space-y-1">
                  <span className="block text-[10px] text-[#8B949E]">{label}</span>
                  <select
                    value={config.timeframes?.[key] ?? defVal}
                    onChange={(e) =>
                      void onUpdateConfig({
                        timeframes: {
                          ...(config.timeframes ?? DEFAULT_SMART_ALERT_CONFIG.timeframes),
                          [key]: e.target.value as Timeframe,
                        },
                      })
                    }
                    className="w-full border border-[#222938] bg-[#0B0E14] px-2 py-1 font-mono text-xs text-[#E6EDF3]"
                  >
                    {SR_TIMEFRAMES.map((tfOption) => (
                      <option key={tfOption} value={tfOption}>
                        {tfOption}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </div>
        </div>
      )}

      {statusNote && (
        <div className="border-t border-[#222938] pt-2 text-[11px] text-[#38BDF8]">
          {statusNote}
        </div>
      )}
    </section>
  );
}
