import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Code2,
  Copy,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  Send,
  XCircle,
} from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { INSTRUMENTS } from '../../shared/constants/index.ts';
import type {
  InstrumentSymbol,
  SRSheetSyncPublicConfig,
  SRSheetSyncStatus,
  SRSignalQualityGrade,
  Timeframe,
} from '../../shared/types/index.ts';
import { apiFetch } from '../state/api-client.ts';

const AVAILABLE_TFS: readonly Timeframe[] = ['1m', '5m', '15m', '30m', '1H', '4H', '1D'];
const AVAILABLE_GRADES: readonly SRSignalQualityGrade[] = ['A+', 'A', 'B', 'C'];

interface SheetConfigResponse {
  config: SRSheetSyncPublicConfig;
  status: SRSheetSyncStatus;
  appsScriptCode: string;
}

export function GoogleSheetSyncPanel({
  liveStatus,
  timezone,
  isSimple,
  engineAllowedGrades,
  openExternal,
  onOpenExternalChange,
}: {
  liveStatus: SRSheetSyncStatus | null;
  timezone: string;
  isSimple: boolean;
  engineAllowedGrades?: SRSignalQualityGrade[];
  openExternal?: boolean;
  onOpenExternalChange?: (next: boolean) => void;
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const isOpen = openExternal !== undefined ? openExternal : internalOpen;
  const setIsOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === 'function' ? next(isOpen) : next;
      if (onOpenExternalChange) onOpenExternalChange(resolved);
      else setInternalOpen(resolved);
    },
    [isOpen, onOpenExternalChange]
  );

  const [loadingConfig, setLoadingConfig] = useState(false);
  const [status, setStatus] = useState<SRSheetSyncStatus | null>(liveStatus);
  const [appsScriptCode, setAppsScriptCode] = useState('');
  const [showSetupGuide, setShowSetupGuide] = useState(false);
  const [showScriptCode, setShowScriptCode] = useState(false);
  const [copiedScript, setCopiedScript] = useState(false);

  const [enabled, setEnabled] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [secretToken, setSecretToken] = useState('');
  const [hasSecretToken, setHasSecretToken] = useState(false);
  const [clearSecretToken, setClearSecretToken] = useState(false);
  const [sheetTabName, setSheetTabName] = useState('SR Signals');
  const [timeframes, setTimeframes] = useState<Timeframe[]>(['5m', '15m', '1H']);
  const [symbols, setSymbols] = useState<InstrumentSymbol[]>(
    INSTRUMENTS.map((i) => i.symbol)
  );
  const [allowedGrades, setAllowedGrades] = useState<SRSignalQualityGrade[]>(['A+']);
  const [minScore, setMinScore] = useState<number>(0);
  const [enforceCrossTfLock, setEnforceCrossTfLock] = useState<boolean>(true);
  const [includeOutcomeUpdates, setIncludeOutcomeUpdates] = useState(true);

  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [feedback, setFeedback] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    if (liveStatus) {
      setStatus(liveStatus);
    }
  }, [liveStatus]);

  const loadConfig = useCallback(async () => {
    setLoadingConfig(true);
    try {
      const res = await apiFetch('/api/sr-sheets/config');
      if (!res.ok) return;
      const data = (await res.json()) as SheetConfigResponse;
      if (data.config) {
        setEnabled(data.config.enabled);
        setWebhookUrl(data.config.webhookUrl);
        setHasSecretToken(data.config.hasSecretToken);
        setSecretToken('');
        setClearSecretToken(false);
        setSheetTabName(data.config.sheetTabName || 'SR Signals');
        setTimeframes(
          data.config.timeframes?.length ? data.config.timeframes : ['5m', '15m', '1H']
        );
        setSymbols(
          data.config.symbols?.length
            ? data.config.symbols
            : INSTRUMENTS.map((i) => i.symbol)
        );
        setAllowedGrades(
          data.config.allowedGrades?.length ? data.config.allowedGrades : ['A+']
        );
        setMinScore(
          typeof data.config.minScore === 'number' && Number.isFinite(data.config.minScore)
            ? data.config.minScore
            : 0
        );
        setEnforceCrossTfLock(data.config.enforceCrossTfLock !== false);
        setIncludeOutcomeUpdates(data.config.includeOutcomeUpdates);
        if (!data.config.webhookUrl) {
          setShowSetupGuide(true);
        }
      }
      if (data.status) setStatus(data.status);
      if (data.appsScriptCode) setAppsScriptCode(data.appsScriptCode);
    } finally {
      setLoadingConfig(false);
    }
  }, []);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const toggleTimeframe = (tf: Timeframe) => {
    setTimeframes((prev) => {
      if (prev.includes(tf)) {
        if (prev.length === 1) return prev;
        return prev.filter((item) => item !== tf);
      }
      return [...prev, tf];
    });
  };

  const toggleSymbol = (sym: InstrumentSymbol) => {
    setSymbols((prev) => {
      if (prev.includes(sym)) {
        if (prev.length === 1) return prev;
        return prev.filter((item) => item !== sym);
      }
      return [...prev, sym];
    });
  };

  const toggleGrade = (grade: SRSignalQualityGrade) => {
    setAllowedGrades((prev) => {
      if (prev.includes(grade)) {
        if (prev.length === 1) return prev;
        return prev.filter((item) => item !== grade);
      }
      return AVAILABLE_GRADES.filter((g) => prev.includes(g) || g === grade);
    });
  };

  const handleSave = async (overrideEnabled?: boolean) => {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/sr-sheets/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: overrideEnabled !== undefined ? overrideEnabled : enabled,
          webhookUrl,
          secretToken: secretToken.trim() || undefined,
          clearSecretToken,
          timeframes,
          symbols,
          allowedGrades,
          minScore,
          enforceCrossTfLock,
          sheetTabName,
          includeOutcomeUpdates,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
        config?: SRSheetSyncPublicConfig;
        status?: SRSheetSyncStatus;
      };
      if (!res.ok || !data.ok) {
        setFeedback({
          ok: false,
          message: data.error || 'Could not save Google Sheet settings.',
        });
        return;
      }
      if (data.config) {
        setEnabled(data.config.enabled);
        setHasSecretToken(data.config.hasSecretToken);
        setSecretToken('');
        setClearSecretToken(false);
        setAllowedGrades(data.config.allowedGrades ?? allowedGrades);
        setMinScore(data.config.minScore ?? minScore);
        setEnforceCrossTfLock(data.config.enforceCrossTfLock !== false);
      }
      if (data.status) setStatus(data.status);
      setFeedback({
        ok: true,
        message: data.config?.enabled
          ? `Google Sheet sync saved and active for grades [${allowedGrades.join(', ')}] on ${timeframes.join(', ')}.`
          : `Google Sheet settings saved (grades: ${allowedGrades.join(', ')}; sync paused).`,
      });
    } catch (err) {
      setFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Failed to save Google Sheet settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/sr-sheets/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          webhookUrl,
          secretToken: secretToken.trim() || undefined,
          sheetTabName,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        status?: SRSheetSyncStatus;
      };
      if (data.status) setStatus(data.status);
      setFeedback({
        ok: Boolean(res.ok && data.ok),
        message: data.message || 'Test request finished.',
      });
    } catch (err) {
      setFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Test connection failed.',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSyncNow = async () => {
    setSyncingNow(true);
    setFeedback(null);
    try {
      const res = await apiFetch('/api/sr-sheets/sync-now', {
        method: 'POST',
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        status?: SRSheetSyncStatus;
      };
      if (data.status) setStatus(data.status);
      setFeedback({
        ok: Boolean(res.ok && data.ok),
        message: data.message || 'Sync finished.',
      });
    } catch (err) {
      setFeedback({
        ok: false,
        message: err instanceof Error ? err.message : 'Manual sync failed.',
      });
    } finally {
      setSyncingNow(false);
    }
  };

  const handleCopyScript = async () => {
    if (!appsScriptCode) return;
    try {
      await navigator.clipboard.writeText(appsScriptCode);
      setCopiedScript(true);
      setTimeout(() => setCopiedScript(false), 2000);
    } catch {
      setShowScriptCode(true);
    }
  };

  const fmtTime = (ms: number | null | undefined) => {
    if (!ms || !Number.isFinite(ms)) return 'Never';
    try {
      return new Intl.DateTimeFormat('en-GB', {
        timeZone: timezone,
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).format(new Date(ms));
    } catch {
      return '—';
    }
  };

  const effectiveStatus = status;
  const activeTimeframesLabel = (effectiveStatus?.timeframes ?? timeframes).join(', ');
  const activeGradesLabel = (effectiveStatus?.allowedGrades ?? allowedGrades).join(' · ');
  const isConnectedAndActive = Boolean(effectiveStatus?.configured && effectiveStatus?.enabled);

  return (
    <section className="border border-[#222938] bg-[#12161F]">
      {/* Compact Always-Visible Status Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex flex-wrap items-center gap-3">
          <FileSpreadsheet
            className={`h-4 w-4 shrink-0 ${isConnectedAndActive ? 'text-[#0ECB81]' : 'text-[#38BDF8]'}`}
          />
          <div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-sm font-semibold text-[#E6EDF3]">
                {isSimple ? 'Google Sheet Auto-Save' : '24/7 Google Sheet Webhook Sync'}
              </span>
              <span aria-hidden="true" className="text-[#6E7681]">·</span>
              <span
                className={`font-mono text-[11px] font-semibold ${
                  isConnectedAndActive
                    ? 'text-[#0ECB81]'
                    : effectiveStatus?.configured
                      ? 'text-[#FBBF24]'
                      : 'text-[#8B949E]'
                }`}
              >
                {isConnectedAndActive
                  ? 'Active'
                  : effectiveStatus?.configured
                    ? 'Connected (Paused)'
                    : 'Not Connected'}
              </span>
              <span aria-hidden="true" className="text-[#6E7681]">·</span>
              <span className="font-mono text-[11px] text-[#38BDF8]">
                Grades: {activeGradesLabel}
              </span>
              <span aria-hidden="true" className="text-[#6E7681]">·</span>
              <span className="font-mono text-[11px] text-[#C9D1D9]">
                TF: {activeTimeframesLabel}
              </span>
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-[11px] text-[#8B949E] tabular-nums">
              <span>Saved: {effectiveStatus?.totalSyncedCount ?? 0}</span>
              {(effectiveStatus?.pendingCount ?? 0) > 0 && (
                <span className="text-[#FBBF24]">
                  · Pending: {effectiveStatus?.pendingCount}
                </span>
              )}
              {(effectiveStatus?.failedCount ?? 0) > 0 && (
                <span className="text-[#F6465D]">
                  · Retrying: {effectiveStatus?.failedCount}
                </span>
              )}
              <span>· Last Sync: {fmtTime(effectiveStatus?.lastSyncAt)}</span>
              {effectiveStatus?.lastSignalSynced && (
                <span className="text-[#C9D1D9]">· {effectiveStatus.lastSignalSynced}</span>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {effectiveStatus?.configured && (
            <button
              type="button"
              onClick={() => void handleSyncNow()}
              disabled={syncingNow}
              className="inline-flex items-center gap-1.5 border border-[#0ECB81]/50 bg-[#0ECB81]/10 px-3 py-1.5 text-xs font-medium text-[#0ECB81] hover:bg-[#0ECB81]/20 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              {syncingNow ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              <span>{syncingNow ? 'Syncing...' : 'Sync Now'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setIsOpen((v) => !v)}
            className={`inline-flex items-center gap-1.5 border px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
              isOpen
                ? 'border-[#38BDF8]/60 bg-[#162032] text-[#38BDF8]'
                : 'border-[#222938] bg-[#0B0E14] text-[#E6EDF3] hover:border-[#38BDF8]'
            }`}
          >
            <span>{effectiveStatus?.configured ? 'Sheet Settings' : 'Connect Google Sheet'}</span>
            {isOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Expandable Setup & Configuration Panel */}
      {isOpen && (
        <div className="border-t border-[#222938] bg-[#0B0E14] p-4 space-y-4 text-xs">
          {/* Signal Grade & Filter Selection for Google Sheets */}
          <div className="space-y-3 border-b border-[#222938] pb-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-semibold text-[#E6EDF3]">
                  Which Signals Should Be Sent to Your Google Sheet?
                </div>
                <p className="mt-0.5 text-[11px] text-[#8B949E]">
                  Pick any combination of A+, A, B, and C grades. Note: enable those grades in Signal Rules too so the engine generates them.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {engineAllowedGrades && engineAllowedGrades.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setAllowedGrades([...engineAllowedGrades])}
                    className="border border-[#38BDF8]/50 bg-[#162032] px-2.5 py-1 text-[11px] font-medium text-[#38BDF8] hover:bg-[#1E2C45] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    Match Signal Engine ({engineAllowedGrades.join('/')})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setAllowedGrades([...AVAILABLE_GRADES])}
                  className="border border-[#222938] bg-[#12161F] px-2.5 py-1 text-[11px] text-[#C9D1D9] hover:border-[#38BDF8] whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Select All (A+–C)
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 lg:grid-cols-12">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:col-span-6">
                {AVAILABLE_GRADES.map((grade) => {
                  const active = allowedGrades.includes(grade);
                  return (
                    <button
                      key={grade}
                      type="button"
                      onClick={() => toggleGrade(grade)}
                      className={`border px-3 py-2 text-left cursor-pointer transition-colors ${
                        active
                          ? grade === 'A+'
                            ? 'border-[#0ECB81]/70 bg-[#0ECB81]/15 text-[#0ECB81]'
                            : grade === 'A'
                              ? 'border-[#38BDF8]/70 bg-[#162032] text-[#38BDF8]'
                              : grade === 'B'
                                ? 'border-[#F59E0B]/70 bg-[#F59E0B]/15 text-[#FBBF24]'
                                : 'border-[#C084FC]/70 bg-[#C084FC]/15 text-[#C084FC]'
                          : 'border-[#222938] bg-[#12161F] text-[#8B949E] hover:text-white'
                      }`}
                    >
                      <div className="flex items-center justify-between font-mono text-xs font-bold">
                        <span>{grade}</span>
                        <span className="text-[10px] font-normal">{active ? 'SYNC' : 'SKIP'}</span>
                      </div>
                      <div className="mt-0.5 text-[10px] text-[#8B949E]">
                        {grade === 'A+'
                          ? 'Top strict setups'
                          : grade === 'A'
                            ? 'Strong 65+ score'
                            : grade === 'B'
                              ? 'Tier B · 52+ score'
                              : 'Tier C · all signals'}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:col-span-6">
                <label className="space-y-1">
                  <span className="block text-[11px] font-medium text-[#C9D1D9]">
                    Minimum Sheet Score (0 = No Extra Cap)
                  </span>
                  <input
                    type="number"
                    min={0}
                    max={95}
                    step={5}
                    value={minScore}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val) && val >= 0 && val <= 95) {
                        setMinScore(Math.round(val));
                      }
                    }}
                    className="w-full border border-[#222938] bg-[#12161F] px-3 py-1.5 font-mono text-xs text-[#E6EDF3] focus:border-[#38BDF8] focus:outline-none"
                  />
                </label>

                <div className="flex flex-col justify-end space-y-1">
                  <label className="flex items-start gap-2 border border-[#222938] bg-[#12161F] px-3 py-1.5 text-[11px] text-[#C9D1D9] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={enforceCrossTfLock}
                      onChange={(e) => setEnforceCrossTfLock(e.target.checked)}
                      className="mt-0.5 accent-[#38BDF8]"
                    />
                    <span>
                      <strong className="text-[#E6EDF3]">Dedupe Cross-TF Signals</strong>
                      <span className="block text-[10px] text-[#8B949E]">
                        Uncheck to send 5m, 15m, and 1H separately without 60m cooldown
                      </span>
                    </span>
                  </label>
                </div>
              </div>
            </div>
          </div>

          {/* Webhook URL & Sheet settings */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            <label className="space-y-1 lg:col-span-2">
              <span className="block text-[11px] font-medium text-[#C9D1D9]">
                Google Apps Script Web App URL
              </span>
              <input
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://script.google.com/macros/s/AKfycb.../exec"
                className="w-full border border-[#222938] bg-[#12161F] px-3 py-1.5 font-mono text-xs text-[#E6EDF3] placeholder:text-[#6E7681] focus:border-[#38BDF8] focus:outline-none"
              />
            </label>

            <label className="space-y-1">
              <span className="block text-[11px] font-medium text-[#C9D1D9]">
                Sheet Tab Name
              </span>
              <input
                type="text"
                value={sheetTabName}
                onChange={(e) => setSheetTabName(e.target.value)}
                placeholder="SR Signals"
                maxLength={50}
                className="w-full border border-[#222938] bg-[#12161F] px-3 py-1.5 font-mono text-xs text-[#E6EDF3] placeholder:text-[#6E7681] focus:border-[#38BDF8] focus:outline-none"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-[#C9D1D9]">
                  Optional Secret Token
                </span>
                {hasSecretToken && !clearSecretToken && (
                  <button
                    type="button"
                    onClick={() => setClearSecretToken(true)}
                    className="text-[10px] text-[#F6465D] hover:underline cursor-pointer"
                  >
                    Remove saved token
                  </button>
                )}
              </div>
              <input
                type="password"
                value={secretToken}
                onChange={(e) => {
                  setSecretToken(e.target.value);
                  if (clearSecretToken) setClearSecretToken(false);
                }}
                placeholder={
                  hasSecretToken && !clearSecretToken
                    ? 'Token saved (leave blank to keep)'
                    : 'Leave blank unless SECRET_TOKEN is set in script'
                }
                className="w-full border border-[#222938] bg-[#12161F] px-3 py-1.5 font-mono text-xs text-[#E6EDF3] placeholder:text-[#6E7681] focus:border-[#38BDF8] focus:outline-none"
              />
            </div>

            <div className="space-y-1">
              <span className="block text-[11px] font-medium text-[#C9D1D9]">
                Timeframes Scanned &amp; Saved 24/7
              </span>
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {AVAILABLE_TFS.map((tf) => {
                  const active = timeframes.includes(tf);
                  return (
                    <button
                      key={tf}
                      type="button"
                      onClick={() => toggleTimeframe(tf)}
                      className={`border px-2 py-1 font-mono text-[11px] whitespace-nowrap cursor-pointer ${
                        active
                          ? 'border-[#0ECB81]/60 bg-[#0ECB81]/15 text-[#0ECB81]'
                          : 'border-[#222938] bg-[#12161F] text-[#8B949E] hover:text-white'
                      }`}
                    >
                      {tf}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1">
              <span className="block text-[11px] font-medium text-[#C9D1D9]">
                Markets Included
              </span>
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                {INSTRUMENTS.map((inst) => {
                  const active = symbols.includes(inst.symbol);
                  return (
                    <button
                      key={inst.symbol}
                      type="button"
                      onClick={() => toggleSymbol(inst.symbol)}
                      className={`border px-2 py-1 font-mono text-[11px] whitespace-nowrap cursor-pointer ${
                        active
                          ? 'border-[#38BDF8]/60 bg-[#162032] text-[#38BDF8]'
                          : 'border-[#222938] bg-[#12161F] text-[#8B949E] hover:text-white'
                      }`}
                    >
                      {inst.symbol}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Toggles & Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#222938] pt-3">
            <div className="flex flex-wrap items-center gap-4">
              <label className="flex items-center gap-2 text-[#E6EDF3] cursor-pointer">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="accent-[#0ECB81]"
                />
                <span className="font-medium">Enable 24/7 Automatic Google Sheet Sync</span>
              </label>

              <label className="flex items-center gap-2 text-[#C9D1D9] cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeOutcomeUpdates}
                  onChange={(e) => setIncludeOutcomeUpdates(e.target.checked)}
                  className="accent-[#38BDF8]"
                />
                <span>Update existing row when TP1 / TP2 / SL hits</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowSetupGuide((v) => !v)}
                className="border border-[#222938] bg-[#12161F] px-3 py-1.5 text-xs text-[#C9D1D9] hover:border-[#38BDF8] whitespace-nowrap shrink-0 cursor-pointer"
              >
                {showSetupGuide ? 'Hide Apps Script Guide' : 'Apps Script Setup Guide'}
              </button>

              <button
                type="button"
                onClick={() => void handleTest()}
                disabled={testing || !webhookUrl.trim()}
                className="inline-flex items-center gap-1.5 border border-[#38BDF8]/50 bg-[#162032] px-3 py-1.5 text-xs font-medium text-[#38BDF8] hover:bg-[#1E2C45] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                {testing ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Send className="h-3.5 w-3.5" />
                )}
                <span>{testing ? 'Testing...' : 'Test Connection'}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleSave()}
                disabled={saving || loadingConfig}
                className="inline-flex items-center gap-1.5 border border-[#0ECB81]/60 bg-[#0ECB81]/15 px-3 py-1.5 text-xs font-semibold text-[#0ECB81] hover:bg-[#0ECB81]/25 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                {saving ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                <span>{saving ? 'Saving...' : 'Save Settings'}</span>
              </button>
            </div>
          </div>

          {/* Collapsible Step-by-step instructions */}
          {showSetupGuide && (
            <div className="border border-[#222938] bg-[#12161F] p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-[#E6EDF3]">
                  How to connect a Google Sheet (saves 24/7 even when browser is closed)
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyScript()}
                    disabled={!appsScriptCode}
                    className="inline-flex items-center gap-1.5 border border-[#38BDF8]/50 bg-[#162032] px-2.5 py-1 text-[11px] font-medium text-[#38BDF8] hover:bg-[#1E2C45] whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    {copiedScript ? (
                      <>
                        <Check className="h-3.5 w-3.5 text-[#0ECB81]" />
                        <span className="text-[#0ECB81]">Copied Script</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3.5 w-3.5" />
                        <span>Copy Apps Script Code</span>
                      </>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowScriptCode((v) => !v)}
                    className="inline-flex items-center gap-1 border border-[#222938] bg-[#0B0E14] px-2 py-1 text-[11px] text-[#C9D1D9] hover:border-[#38BDF8] whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Code2 className="h-3.5 w-3.5" />
                    <span>{showScriptCode ? 'Hide Code' : 'View Code'}</span>
                  </button>
                </div>
              </div>

              <ol className="grid grid-cols-1 gap-1.5 text-[11px] text-[#C9D1D9] sm:grid-cols-2 lg:grid-cols-4">
                <li className="border border-[#1D2432] bg-[#0B0E14] p-2">
                  <span className="font-mono font-semibold text-[#38BDF8]">1. Create Sheet</span>
                  <p className="mt-0.5 text-[#8B949E]">
                    Open a new Google Sheet (<span className="font-mono text-[#E6EDF3]">sheets.new</span>).
                  </p>
                </li>
                <li className="border border-[#1D2432] bg-[#0B0E14] p-2">
                  <span className="font-mono font-semibold text-[#38BDF8]">2. Paste Script</span>
                  <p className="mt-0.5 text-[#8B949E]">
                    Go to <strong className="text-[#E6EDF3]">Extensions → Apps Script</strong>, replace everything with the copied code, and save.
                  </p>
                </li>
                <li className="border border-[#1D2432] bg-[#0B0E14] p-2">
                  <span className="font-mono font-semibold text-[#38BDF8]">3. Deploy Web App</span>
                  <p className="mt-0.5 text-[#8B949E]">
                    Click <strong className="text-[#E6EDF3]">Deploy → New deployment → Web app</strong>. Set Execute as <strong className="text-[#E6EDF3]">Me</strong> and Access to <strong className="text-[#E6EDF3]">Anyone</strong>.
                  </p>
                </li>
                <li className="border border-[#1D2432] bg-[#0B0E14] p-2">
                  <span className="font-mono font-semibold text-[#38BDF8]">4. Paste URL Above</span>
                  <p className="mt-0.5 text-[#8B949E]">
                    Paste the <span className="font-mono text-[#E6EDF3]">.../exec</span> URL above, click <strong className="text-[#E6EDF3]">Test Connection</strong>, and Save.
                  </p>
                </li>
              </ol>

              {showScriptCode && appsScriptCode && (
                <pre className="max-h-60 overflow-auto border border-[#222938] bg-[#0B0E14] p-3 font-mono text-[11px] leading-relaxed text-[#C9D1D9]">
                  {appsScriptCode}
                </pre>
              )}
            </div>
          )}

          {/* Feedback / Last Error Banner */}
          {(feedback || effectiveStatus?.lastError) && (
            <div
              className={`flex items-start gap-2 border px-3 py-2 text-xs ${
                feedback
                  ? feedback.ok
                    ? 'border-[#0ECB81]/50 bg-[#0ECB81]/10 text-[#0ECB81]'
                    : 'border-[#F6465D]/50 bg-[#F6465D]/10 text-[#F6465D]'
                  : 'border-[#F6465D]/50 bg-[#F6465D]/10 text-[#F6465D]'
              }`}
            >
              {feedback?.ok ? (
                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              ) : (
                <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              )}
              <span>{feedback ? feedback.message : effectiveStatus?.lastError}</span>
            </div>
          )}

          <p className="text-[11px] text-[#8B949E]">
            Fresh confirmed signals matching grades <strong className="text-[#E6EDF3]">[{allowedGrades.join(', ')}]</strong>{minScore > 0 ? ` (score >= ${minScore})` : ''} on <strong className="text-[#C9D1D9]">{timeframes.join(', ')}</strong> append automatically as rows and update when TP1, TP2, or Stop Loss hits.
          </p>
        </div>
      )}
    </section>
  );
}
