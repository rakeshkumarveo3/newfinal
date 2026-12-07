import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  classifySRRecordGrade,
  classifySRSetupGrade,
  doesSetupMatchSmartConfig,
  resolveEffectiveAllowedGrades,
} from '../analysis/sr-signals/history.ts';
import { SmartAlertManager } from '../monitoring/alerts/smart-alerts.ts';
import {
  DEFAULT_SR_SHEET_GRADES,
  SRGoogleSheetSyncService,
} from '../monitoring/sheets/sr-sheet-sync.ts';
import { DEFAULT_SMART_ALERT_CONFIG } from '../shared/constants/index.ts';
import type { SRSignalHistoryRecord, SmartTradeSetupAlert } from '../shared/types/index.ts';
import { PlatformSqliteStore } from '../storage/platform-db.ts';

function makeSetup(overrides: Partial<SmartTradeSetupAlert> = {}): SmartTradeSetupAlert {
  const now = 1733270400000;
  return {
    id: 'setup-1',
    dedupeKey: 'XAUUSD:15m:BUY:bounce_reversal:z1:1733270400',
    symbol: 'XAUUSD',
    timeframe: '15m',
    stage: 'RETEST_CONFIRMED',
    status: 'TRIGGERED',
    retestOutcome: 'confirmed',
    setupKind: 'bounce_reversal',
    direction: 'BUY',
    sourceType: 'sr_zone',
    sourceId: 'z1',
    sourceLabel: 'Major Demand',
    levelStrength: 'Strong',
    levelTier: 'S',
    entryPrice: 2650,
    entryZone: { lower: 2648.5, upper: 2651.5 },
    stopLoss: 2640,
    tp1: 2670,
    tp2: 2685,
    riskRewardRatio: 2.0,
    tp2RiskReward: 3.5,
    netRiskRewardRatio: 1.85,
    confluenceScore: 86,
    mtfTrend: 'bullish',
    paPattern: 'Bullish Engulfing',
    volumeRatio: 1.4,
    hasTrendlineConfluence: false,
    obstructionWarning: null,
    confirmationStatusLabel: 'Confirmed',
    confirmationDetails: ['Zone confluence'],
    marketStructureContext: '15m Bullish',
    breakoutTime: null,
    retestTime: now,
    detectedAt: now,
    updatedAt: now,
    triggeredAt: now,
    expiredAt: null,
    ...overrides,
  };
}

function makeRecord(overrides: Partial<SRSignalHistoryRecord> = {}): SRSignalHistoryRecord {
  const now = 1733270400000;
  return {
    id: 'rec-1',
    dedupeKey: 'XAUUSD:15m:BUY:bounce:z1:1733270400',
    symbol: 'XAUUSD',
    timeframe: '15m',
    direction: 'BUY',
    setupKind: 'bounce_reversal',
    sourceType: 'sr_zone',
    sourceId: 'z1',
    sourceLabel: 'Major Demand',
    levelStrength: 'Strong',
    levelTier: 'S',
    entryPrice: 2650,
    entryZone: { lower: 2648.5, upper: 2651.5 },
    stopLoss: 2640,
    tp1: 2670,
    tp2: 2685,
    riskRewardRatio: 2.0,
    netRiskRewardRatio: 1.85,
    tp2RiskReward: 3.5,
    confluenceScore: 86,
    mtfAligned: true,
    mtfTrend: 'bullish',
    paPattern: 'Bullish Engulfing',
    clearToTp1: true,
    isAPlus: true,
    entryTime: now,
    detectedAt: now,
    updatedAt: now,
    outcome: 'OPEN',
    tp1Hit: false,
    tp1HitAt: null,
    tp2HitAt: null,
    slHitAt: null,
    exitTime: null,
    exitPrice: null,
    realizedR: null,
    maxFavorableR: 0,
    maxAdverseR: 0,
    barsToOutcome: null,
    outcomeSource: 'live_candle',
    statusLabel: 'Active Trade',
    ...overrides,
  };
}

describe('S&R Signal Grade Classification & Sheet Sync Controls', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    vi.restoreAllMocks();
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  function createTempStore(): PlatformSqliteStore {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gbt-sr-grades-'));
    tempDirs.push(dir);
    return new PlatformSqliteStore(path.join(dir, 'platform.sqlite'));
  }

  it('classifies A+, A, B, and C setups and records consistently', () => {
    const gradeAPlusSetup = makeSetup();
    const gradeASetup = makeSetup({
      id: 'setup-a',
      levelStrength: 'Strong',
      levelTier: 'A',
      paPattern: null,
      confluenceScore: 72,
    });
    const gradeBSetup = makeSetup({
      id: 'setup-b',
      levelStrength: 'Weak',
      levelTier: 'B',
      paPattern: null,
      mtfTrend: 'consolidation',
      confluenceScore: 56,
    });
    const gradeCSetup = makeSetup({
      id: 'setup-c',
      levelStrength: 'Weak',
      levelTier: 'C',
      paPattern: null,
      mtfTrend: 'bearish',
      confluenceScore: 44,
    });

    expect(classifySRSetupGrade(gradeAPlusSetup)).toBe('A+');
    expect(classifySRSetupGrade(gradeASetup)).toBe('A');
    expect(classifySRSetupGrade(gradeBSetup)).toBe('B');
    expect(classifySRSetupGrade(gradeCSetup)).toBe('C');

    expect(classifySRRecordGrade(makeRecord())).toBe('A+');
    expect(
      classifySRRecordGrade(
        makeRecord({ levelTier: 'A', paPattern: null, confluenceScore: 70, isAPlus: false })
      )
    ).toBe('A');
    expect(
      classifySRRecordGrade(
        makeRecord({
          levelStrength: 'Weak',
          levelTier: 'B',
          paPattern: null,
          mtfAligned: false,
          confluenceScore: 55,
          isAPlus: false,
        })
      )
    ).toBe('B');
    expect(
      classifySRRecordGrade(
        makeRecord({
          levelStrength: 'Weak',
          levelTier: 'C',
          paPattern: null,
          mtfAligned: false,
          confluenceScore: 42,
          isAPlus: false,
        })
      )
    ).toBe('C');
  });

  it('defaults SmartAlertConfig and SheetSync to strict A+ and opens up to A/B/C when configured', () => {
    expect(DEFAULT_SMART_ALERT_CONFIG.strictAPlusMode).toBe(true);
    expect(DEFAULT_SMART_ALERT_CONFIG.allowedGrades).toEqual(['A+']);
    expect(DEFAULT_SR_SHEET_GRADES).toEqual(['A+']);

    const gradeBSetup = makeSetup({
      id: 'setup-b',
      dedupeKey: 'XAUUSD:15m:BUY:bounce:b1:1733270400',
      levelStrength: 'Weak',
      levelTier: 'B',
      paPattern: null,
      mtfTrend: 'consolidation',
      confluenceScore: 58,
      riskRewardRatio: 1.35,
      netRiskRewardRatio: 1.2,
    });
    const gradeCSetup = makeSetup({
      id: 'setup-c',
      symbol: 'BTCUSDT',
      timeframe: '5m',
      dedupeKey: 'BTCUSDT:5m:BUY:bounce:c1:1733270500',
      levelStrength: 'Weak',
      levelTier: 'C',
      paPattern: null,
      mtfTrend: 'bearish',
      confluenceScore: 45,
      riskRewardRatio: 1.15,
      netRiskRewardRatio: 1.05,
    });

    expect(doesSetupMatchSmartConfig(gradeBSetup, DEFAULT_SMART_ALERT_CONFIG)).toBe(false);
    expect(doesSetupMatchSmartConfig(gradeCSetup, DEFAULT_SMART_ALERT_CONFIG)).toBe(false);

    const activeFlowConfig = {
      ...DEFAULT_SMART_ALERT_CONFIG,
      strictAPlusMode: false,
      allowedGrades: ['A+', 'A', 'B'] as ('A+' | 'A' | 'B' | 'C')[],
      includeWeakLevels: true,
      retestMinConfirmScore: 50,
      minRiskReward: 1.1,
      minNetRiskReward: 0.9,
      requireMtfAlignment: false,
      requirePaConfirmationOnRetest: false,
    };
    expect(resolveEffectiveAllowedGrades(activeFlowConfig)).toEqual(['A+', 'A', 'B']);
    expect(doesSetupMatchSmartConfig(gradeBSetup, activeFlowConfig)).toBe(true);
    expect(doesSetupMatchSmartConfig(gradeCSetup, activeFlowConfig)).toBe(false);

    const allSignalsConfig = {
      ...activeFlowConfig,
      allowedGrades: ['A+', 'A', 'B', 'C'] as ('A+' | 'A' | 'B' | 'C')[],
      retestMinConfirmScore: 35,
    };
    expect(doesSetupMatchSmartConfig(gradeBSetup, allSignalsConfig)).toBe(true);
    expect(doesSetupMatchSmartConfig(gradeCSetup, allSignalsConfig)).toBe(true);

    const mgr = new SmartAlertManager();
    const deniedB = mgr.syncEvaluatedSetups({
      symbol: 'XAUUSD',
      timeframe: '15m',
      setups: [gradeBSetup],
      currentPrice: 2650,
      nowMs: 1733270400000,
    });
    const deniedC = mgr.syncEvaluatedSetups({
      symbol: 'BTCUSDT',
      timeframe: '5m',
      setups: [gradeCSetup],
      currentPrice: 2650,
      nowMs: 1733270400000,
    });
    expect(deniedB.newlyTriggeredNotifications.length).toBe(0);
    expect(deniedC.newlyTriggeredNotifications.length).toBe(0);

    mgr.updateConfig(allSignalsConfig);
    const admittedB = mgr.syncEvaluatedSetups({
      symbol: 'XAUUSD',
      timeframe: '15m',
      setups: [gradeBSetup],
      currentPrice: 2650,
      nowMs: 1733270400000,
    });
    const admittedC = mgr.syncEvaluatedSetups({
      symbol: 'BTCUSDT',
      timeframe: '5m',
      setups: [gradeCSetup],
      currentPrice: 2650,
      nowMs: 1733270400000,
    });
    expect(admittedB.newlyTriggeredNotifications.map((n) => n.setup.id)).toEqual(['setup-b']);
    expect(admittedC.newlyTriggeredNotifications.map((n) => n.setup.id)).toEqual(['setup-c']);
  });

  it('filters Google Sheet sync by allowedGrades (A+/A/B/C), minScore, and cross-TF lock override', async () => {
    const store = createTempStore();
    const service = new SRGoogleSheetSyncService(store);
    const webhookUrl = 'https://script.google.com/macros/s/AKfycbGradeSheet/exec';

    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { rows?: unknown[] };
      return new Response(
        JSON.stringify({
          ok: true,
          inserted: body.rows?.length ?? 0,
          updated: 0,
          totalRows: body.rows?.length ?? 0,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const recAPlus = makeRecord({
      id: 'rec-ap',
      dedupeKey: 'XAUUSD:15m:BUY:bounce:ap:100',
      confluenceScore: 88,
      entryTime: 1733270400000,
    });
    const recB = makeRecord({
      id: 'rec-b',
      dedupeKey: 'XAUUSD:15m:SELL:bounce:b:101',
      direction: 'SELL',
      levelStrength: 'Weak',
      levelTier: 'B',
      paPattern: null,
      mtfAligned: false,
      confluenceScore: 58,
      isAPlus: false,
      entryPrice: 2665,
      entryZone: { lower: 2664, upper: 2666 },
      stopLoss: 2675,
      tp1: 2650,
      tp2: 2640,
      entryTime: 1733270460000,
    });
    const recC = makeRecord({
      id: 'rec-c',
      dedupeKey: 'XAUUSD:5m:SELL:bounce:c:102',
      timeframe: '5m',
      direction: 'SELL',
      levelStrength: 'Weak',
      levelTier: 'C',
      paPattern: null,
      mtfAligned: false,
      confluenceScore: 44,
      isAPlus: false,
      entryPrice: 2665.2,
      entryZone: { lower: 2664.2, upper: 2666.2 },
      stopLoss: 2675.2,
      tp1: 2650.2,
      tp2: 2640.2,
      entryTime: 1733270520000, // within 60m & overlapping zone with recB
    });

    const readyKeys = new Set([recAPlus.dedupeKey, recB.dedupeKey, recC.dedupeKey]);

    // Enable A+, B, and C, enforce minScore=40, and disable cross-TF lock so both 15m B and 5m C sync
    service.updateConfig({
      enabled: true,
      webhookUrl,
      timeframes: ['5m', '15m', '1H'],
      allowedGrades: ['A+', 'B', 'C'],
      minScore: 40,
      enforceCrossTfLock: false,
    });

    const syncRes = await service.syncNow([recAPlus, recB, recC], readyKeys);
    expect(syncRes.ok).toBe(true);
    expect(syncRes.syncedCount).toBe(3);

    const payload = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? '{}')) as {
      rows: Array<{ signalId: string; quality: string }>;
    };
    expect(payload.rows.map((r) => `${r.signalId}:${r.quality}`)).toEqual([
      `${recAPlus.dedupeKey}:A+`,
      `${recB.dedupeKey}:B`,
      `${recC.dedupeKey}:C`,
    ]);

    // Now test filtering to only B/C with minScore 55
    const store2 = createTempStore();
    const service2 = new SRGoogleSheetSyncService(store2);
    fetchMock.mockClear();
    service2.updateConfig({
      enabled: true,
      webhookUrl,
      timeframes: ['5m', '15m', '1H'],
      allowedGrades: ['B', 'C'],
      minScore: 55,
      enforceCrossTfLock: true,
    });

    const syncRes2 = await service2.syncNow([recAPlus, recB, recC], readyKeys);
    expect(syncRes2.ok).toBe(true);
    expect(syncRes2.syncedCount).toBe(1);
    const payload2 = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body ?? '{}')) as {
      rows: Array<{ signalId: string; quality: string }>;
    };
    expect(payload2.rows).toHaveLength(1);
    expect(payload2.rows[0]?.signalId).toBe(recB.dedupeKey);
    expect(payload2.rows[0]?.quality).toBe('B');
  });
});
