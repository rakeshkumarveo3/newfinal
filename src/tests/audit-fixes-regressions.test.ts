import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildAdvancedSRReport,
} from '../analysis/support-resistance/advanced.ts';
import {
  computeCausalAtrSeries,
  evaluateZoneInteractionsCausal,
} from '../analysis/support-resistance/core-engine.ts';
import { evaluateBreakoutRetestSystem } from '../analysis/breakout-retest/index.ts';
import {
  isCostRatioAcceptable,
  isRegimeCompatibleForSR,
  getMaxAllowedCostR,
} from '../analysis/sr-signals/edge-filters.ts';
import {
  validateCausalSRSplits,
  validateMultiFeedCausalSRSplits,
} from '../analysis/sr-signals/validation.ts';
import { evaluateSeriesDataQuality } from '../market-data/integrity/index.ts';
import { SmartAlertManager } from '../monitoring/alerts/smart-alerts.ts';
import { runDeterministicAnalysis } from '../analysis/engine.ts';
import {
  DEFAULT_SMART_ALERT_CONFIG,
  DEFAULT_TECHNICAL_SETTINGS,
  getInstrumentMeta,
} from '../shared/constants/index.ts';
import type {
  AdvancedSRZone,
  Candle,
  InstrumentSymbol,
  ProviderStatus,
  SRSignalHistoryRecord,
  SmartTradeSetupAlert,
  Timeframe,
} from '../shared/types/index.ts';

function makeProviderStatus(symbol: InstrumentSymbol): ProviderStatus {
  return {
    symbol,
    assetClass: getInstrumentMeta(symbol).assetClass,
    providerName: 'Audit Test Feed',
    hasHistoricalCredentials: true,
    hasStreamingFeed: false,
    connectionStatus: 'CONNECTED',
    lastUpdateTime: Date.now(),
    feedDelaySeconds: 0,
  };
}

function makeSnapshot(
  symbol: InstrumentSymbol,
  timeframe: Timeframe,
  candles: Candle[],
  quotePrice?: number
) {
  const closed = candles.filter((c) => c.isClosed !== false);
  const last = closed[closed.length - 1] ?? candles[candles.length - 1];
  const price = quotePrice ?? last.close;
  return runDeterministicAnalysis({
    symbol,
    timeframe,
    candles,
    dailyCandles: candles,
    htfTrend: 'consolidation',
    quote: {
      symbol,
      price,
      change24h: 0,
      changePercent24h: 0,
      direction: 'bullish',
      provider: 'Audit Test Feed',
      lastUpdateTime: last.time * 1000,
      providerTimestamp: last.time * 1000,
      feedDelaySeconds: 0,
      connectionStatus: 'CONNECTED',
      marketOpen: true,
      stale: false,
    },
    providerStatus: makeProviderStatus(symbol),
    settings: DEFAULT_TECHNICAL_SETTINGS,
  });
}

function bar(
  time: number,
  open: number,
  high: number,
  low: number,
  close: number,
  volume = 1200,
  isClosed = true
): Candle {
  return { time, open, high, low, close, volume, isClosed };
}

function makeTrendSeries(count: number, startSec: number, stepSec: number, startPrice: number): Candle[] {
  const out: Candle[] = [];
  let p = startPrice;
  for (let i = 0; i < count; i++) {
    const wave = Math.sin(i / 5) * (startPrice * 0.0025) + (i % 7 === 0 ? -startPrice * 0.001 : startPrice * 0.0004);
    const o = p;
    const c = Math.max(1, p + wave);
    const h = Math.max(o, c) + startPrice * 0.0018;
    const l = Math.min(o, c) - startPrice * 0.0018;
    out.push(bar(startSec + i * stepSec, Number(o.toFixed(2)), Number(h.toFixed(2)), Number(l.toFixed(2)), Number(c.toFixed(2)), 1000 + (i % 9) * 180, true));
    p = c;
  }
  return out;
}

describe('Independent Audit P0/P1/P2 Remediation Regressions', () => {
  it('#8: Isolates In-Sample wins from OOS FDR/p-values and isolates per-setup Wilson 95% CI with zero cross-setup fallback', () => {
    const start = 1711324800;
    const candles = makeTrendSeries(200, start, 900, 2150);
    // Construct 40 winning records ONLY in the In-Sample window (bars 70..134) and 0 resolved in OOS (bars 135..167)
    const isOnlyWins: SRSignalHistoryRecord[] = Array.from({ length: 40 }, (_, i) => {
      const idx = 72 + (i % 50);
      const tMs = candles[idx].time * 1000;
      return {
        id: `rec:${i}`,
        dedupeKey: `k:${i}`,
        symbol: 'XAUUSD',
        timeframe: '15m',
        direction: 'BUY',
        setupKind: 'breakout_retest',
        sourceType: 'sr_zone',
        sourceId: 'z1',
        sourceLabel: 'Test Zone',
        levelStrength: 'Strong',
        levelTier: 'A',
        entryPrice: 2150,
        entryZone: { lower: 2148, upper: 2152 },
        stopLoss: 2145,
        tp1: 2160,
        tp2: 2170,
        riskRewardRatio: 2.0,
        tp2RiskReward: 4.0,
        confluenceScore: 80,
        mtfAligned: true,
        mtfTrend: 'bullish',
        paPattern: 'Pin Rejection',
        clearToTp1: true,
        isAPlus: true,
        entryTime: tMs,
        detectedAt: tMs,
        updatedAt: tMs,
        outcome: 'TP2_HIT',
        fillStatus: 'FILLED',
        tp1Hit: true,
        tp1HitAt: tMs + 900 * 1000,
        tp2HitAt: tMs + 2 * 900 * 1000,
        slHitAt: null,
        exitTime: tMs + 2 * 900 * 1000,
        exitPrice: 2170,
        realizedR: 2.0,
        maxFavorableR: 2.1,
        maxAdverseR: 0.2,
        barsToOutcome: 2,
        estimatedCostR: 0.08,
        netRealizedR: 1.92,
        outcomeSource: 'candle_replay',
        statusLabel: 'TP2 Hit',
      };
    });

    const singleSplit = validateCausalSRSplits({
      records: isOnlyWins,
      candles,
      warmupBars: 70,
      purgeGapBars: 10,
    });
    expect(singleSplit.validationSummary.inSample.resolvedSignals).toBeGreaterThanOrEqual(30);
    expect(singleSplit.validationSummary.outOfSample.resolvedSignals).toBe(0);
    // Must NEVER fall back to preHoldoutRecords to fake OOS significance!
    expect(singleSplit.validationSummary.fdrSignificantFamilies).toBe(0);
    expect(singleSplit.validationSummary.outOfSample.pValue).toBeNull();
    expect(singleSplit.validationSummary.inSample.winRateCI95).not.toBeNull();

    const multiReport = validateMultiFeedCausalSRSplits({
      feeds: [{ symbol: 'XAUUSD', timeframe: '15m', candles, records: isOnlyWins, warmupBars: 70 }],
    });
    const boEntry = multiReport.strategyBreakdownTable.find((r) => r.strategy === 'breakout_retest');
    expect(boEntry).toBeDefined();
    expect(boEntry!.allConfirmed.splits.outOfSample.resolvedSignals).toBe(0);
    expect(boEntry!.pValue).toBeNull();
    expect(boEntry!.fdrQValue).toBeNull();
    expect(boEntry!.classification).toBe('INSUFFICIENT DATA');
  });

  it('#10a/#10b: Unclosed candle distortion leaves dynamicSeries, volumeProfile, roundNumbers, zones, and smartSetups invariant', () => {
    const start = 1711324800;
    const baseClosed = makeTrendSeries(140, start, 900, 65000);
    const lastClose = baseClosed[baseClosed.length - 1].close;
    const nextTime = baseClosed[baseClosed.length - 1].time + 900;

    const normalLiveCandles = [
      ...baseClosed,
      bar(nextTime, lastClose, lastClose + 120, lastClose - 110, lastClose + 15, 500, false),
    ];
    const extremeLiveCandles = [
      ...baseClosed,
      bar(nextTime, lastClose, lastClose + 4500, lastClose - 4500, lastClose - 3800, 9999999, false),
    ];

    const snapA = makeSnapshot('BTCUSDT', '15m', normalLiveCandles, lastClose);
    const snapB = makeSnapshot('BTCUSDT', '15m', extremeLiveCandles, lastClose);

    const repA = buildAdvancedSRReport({
      activeSnapshot: snapA,
      mtfSnapshots: [{ timeframe: '15m', snapshot: snapA }],
      smartAlertConfig: DEFAULT_SMART_ALERT_CONFIG,
      includeCausalBacktest: false,
    });
    const repB = buildAdvancedSRReport({
      activeSnapshot: snapB,
      mtfSnapshots: [{ timeframe: '15m', snapshot: snapB }],
      smartAlertConfig: DEFAULT_SMART_ALERT_CONFIG,
      includeCausalBacktest: false,
    });

    expect(repA.dynamicSeries).toEqual(repB.dynamicSeries);
    expect(repA.volumeProfile).toEqual(repB.volumeProfile);
    expect(repA.roundNumbers).toEqual(repB.roundNumbers);
    expect(repA.zones.map((z) => [z.id, z.lower, z.upper, z.tier])).toEqual(
      repB.zones.map((z) => [z.id, z.lower, z.upper, z.tier])
    );
    expect(repA.smartSetups.map((s) => s.dedupeKey)).toEqual(
      repB.smartSetups.map((s) => s.dedupeKey)
    );
  });

  it('#5a: Historical ATR causality holds identically regardless of end-of-window scalar ATR when atrByIdx is passed', () => {
    const start = 1711324800;
    const closedCandles = makeTrendSeries(80, start, 900, 100);
    const atrSeries = computeCausalAtrSeries(closedCandles, 14);
    const lower = closedCandles[20].low;
    const upper = lower + atrSeries[20] * 0.6;

    const evalSmallEndAtr = evaluateZoneInteractionsCausal({
      zoneId: 'z:causal_atr',
      lower,
      upper,
      midpoint: (lower + upper) / 2,
      originalKind: 'support',
      confirmationTime: closedCandles[20].time,
      closedCandles,
      atr: 0.25,
      atrByIdx: atrSeries,
      currentPrice: closedCandles[closedCandles.length - 1].close,
    });

    const evalHugeEndAtr = evaluateZoneInteractionsCausal({
      zoneId: 'z:causal_atr',
      lower,
      upper,
      midpoint: (lower + upper) / 2,
      originalKind: 'support',
      confirmationTime: closedCandles[20].time,
      closedCandles,
      atr: 500,
      atrByIdx: atrSeries,
      currentPrice: closedCandles[closedCandles.length - 1].close,
    });

    expect(evalSmallEndAtr.touches).toBe(evalHugeEndAtr.touches);
    expect(evalSmallEndAtr.breakouts).toBe(evalHugeEndAtr.breakouts);
    expect(evalSmallEndAtr.reactionMetrics).toEqual(evalHugeEndAtr.reactionMetrics);
    expect(evalSmallEndAtr.touchEvents).toEqual(evalHugeEndAtr.touchEvents);
  });

  it('#3a/#3b: Resets flippedAtTime cleanly on first reclaim, tracks flipHistory across cycles, and invalidates on 2nd flip cycle', () => {
    const start = 1711324800;
    const base: Candle[] = [
      bar(start + 0 * 900, 103, 104, 102, 103),
      // Cycle 1: break below [99, 101] -> S->R flip
      bar(start + 1 * 900, 100.5, 100.6, 97.9, 98.2),
      bar(start + 2 * 900, 98.2, 98.4, 96.5, 96.9),
      // Reclaim back above [99, 101] -> reset to original 'support' & flippedAtTime = null
      bar(start + 3 * 900, 97.5, 102.0, 97.4, 101.8),
      bar(start + 4 * 900, 101.8, 103.5, 101.2, 103.0),
    ];

    const reclaimed = evaluateZoneInteractionsCausal({
      zoneId: 'z:reclaim',
      lower: 99,
      upper: 101,
      midpoint: 100,
      originalKind: 'support',
      confirmationTime: start,
      closedCandles: base,
      atr: 2,
      currentPrice: 103.0,
    });
    expect(reclaimed.kind).toBe('support');
    expect(reclaimed.roleState).toBe('SUPPORT');
    expect(reclaimed.isFlip).toBe(false);
    expect(reclaimed.flippedAtTime).toBeNull();
    expect(reclaimed.flipCycles).toBe(1);
    expect(reclaimed.flipHistory.length).toBe(2);

    // Cycle 2: breaks back below support a second time -> INVALIDATED
    const twiceFlippedCandles: Candle[] = [
      ...base,
      bar(start + 5 * 900, 102.5, 102.6, 98.0, 98.2),
      bar(start + 6 * 900, 98.2, 98.5, 96.5, 97.0),
    ];
    const invalidated = evaluateZoneInteractionsCausal({
      zoneId: 'z:reclaim',
      lower: 99,
      upper: 101,
      midpoint: 100,
      originalKind: 'support',
      confirmationTime: start,
      closedCandles: twiceFlippedCandles,
      atr: 2,
      currentPrice: 97.0,
    });
    expect(invalidated.isInvalidated).toBe(true);
    expect(invalidated.roleState).toBe('INVALIDATED');
    expect(invalidated.flipCycles).toBe(2);

    // Causal zone point-in-time reconstruction must see support at t=0, resistance at t=2, support at t=4
    const testZone: AdvancedSRZone = {
      id: 'z:reclaim',
      symbol: 'XAUUSD',
      timeframe: '15m',
      kind: invalidated.kind,
      originalKind: 'support',
      roleState: invalidated.roleState,
      isFlip: invalidated.isFlip,
      flipDirection: invalidated.flipDirection,
      flippedAtTime: invalidated.flippedAtTime,
      flipCycles: invalidated.flipCycles,
      flipHistory: invalidated.flipHistory,
      label: 'Test Flip Zone',
      upper: 101,
      lower: 99,
      midpoint: 100,
      proximal: invalidated.proximal,
      distal: invalidated.distal,
      invalidationPrice: invalidated.invalidationPrice,
      strengthScore: 85,
      tier: 'A',
      freshness: 'Retested',
      avgReactionAtr: 1,
      holdRatePercent: 50,
      lastReactionType: 'Impulsive Break',
      volumeBacked: false,
      mtfCount: 1,
      timeframes: ['15m'],
      confluenceSources: ['LTF Swing'],
      touches: 1,
      rejections: 0,
      breakouts: 3,
      sweeps: 0,
      touchTimes: [],
      rejectionTimes: [],
      breakoutTimes: [],
      sweepTimes: [],
      firstDetection: start,
      confirmationTime: start,
      lastTest: null,
      distancePercent: 1,
      distanceAtr: 1,
      status: 'Invalidated',
      invalidationTime: invalidated.causalInvalidationTime,
    };
    const brResAtT2 = evaluateBreakoutRetestSystem({
      symbol: 'XAUUSD',
      timeframe: '15m',
      candles: twiceFlippedCandles.slice(0, 3),
      atr: 2,
      currentPrice: 96.9,
      zones: [testZone],
      trendlines: [],
    });
    expect(brResAtT2.setups.every((s) => s.direction !== 'BUY')).toBe(true);
  });

  it('#12a/#12b: Suppresses all setups/watchlists/markers and immediately expires TRIGGERED alerts inside entryZone when data quality is blocked', () => {
    const start = 1711324800;
    const candles = makeTrendSeries(110, start, 900, 2150);
    candles[105] = { ...candles[105], open: -5 }; // Corrupt candle -> blocks signal generation

    const snap = makeSnapshot(
      'XAUUSD',
      '15m',
      candles.map((c, idx) => (idx === 105 ? makeTrendSeries(1, c.time, 900, 2150)[0] : c))
    );
    const blockedQuality = evaluateSeriesDataQuality('XAUUSD', '15m', candles);
    expect(blockedQuality.signalGenerationBlocked).toBe(true);

    const blockedReport = buildAdvancedSRReport({
      activeSnapshot: snap,
      mtfSnapshots: [{ timeframe: '15m', snapshot: snap }],
      smartAlertConfig: DEFAULT_SMART_ALERT_CONFIG,
      includeCausalBacktest: false,
      dataQuality: blockedQuality,
    });
    expect(blockedReport.signalGenerationBlocked).toBe(true);
    expect(blockedReport.smartSetups).toEqual([]);
    expect(blockedReport.pullbackWatchlist).toEqual([]);
    expect(blockedReport.breakoutRetestMarkers).toEqual([]);

    const mgr = new SmartAlertManager();
    mgr.updateConfig({ strictAPlusMode: false });
    const nowMs = candles[candles.length - 1].time * 1000;
    const liveSetup: SmartTradeSetupAlert = {
      id: 'setup:live:1',
      dedupeKey: 'XAUUSD:15m:z1:BUY:RETEST_CONFIRMED:1',
      symbol: 'XAUUSD',
      timeframe: '15m',
      direction: 'BUY',
      stage: 'RETEST_CONFIRMED',
      status: 'TRIGGERED',
      setupKind: 'breakout_retest',
      retestOutcome: 'confirmed',
      sourceType: 'sr_zone',
      sourceId: 'z1',
      sourceLabel: 'Major Demand',
      levelStrength: 'Strong',
      levelTier: 'S',
      htfAlignment: 'Aligned',
      entryZone: { lower: 2140, upper: 2160 },
      entryPrice: 2150,
      stopLoss: 2135,
      tp1: 2175,
      tp2: 2195,
      riskRewardRatio: 1.67,
      tp2RiskReward: 3.0,
      confluenceScore: 86,
      confirmationStatusLabel: 'CONFIRMED',
      confirmationDetails: ['Test'],
      marketStructureContext: 'BULLISH',
      mtfTrend: 'bullish',
      paPattern: 'Pin Rejection',
      volumeRatio: 1.4,
      hasTrendlineConfluence: false,
      breakoutTime: nowMs - 900_000,
      retestTime: nowMs,
      detectedAt: nowMs - 900_000,
      updatedAt: nowMs,
      triggeredAt: nowMs,
      expiredAt: null,
    };

    mgr.syncEvaluatedSetups({
      symbol: 'XAUUSD',
      timeframe: '15m',
      setups: [liveSetup],
      currentPrice: 2150,
      nowMs,
    });
    expect(mgr.getAlerts({ status: 'TRIGGERED', symbol: 'XAUUSD', timeframe: '15m' }).length).toBe(1);

    // Next evaluation tick: currentPrice is STILL inside [2140, 2160], but signalGenerationBlocked is true
    const blockedSync = mgr.syncEvaluatedSetups({
      symbol: 'XAUUSD',
      timeframe: '15m',
      setups: [],
      currentPrice: 2150,
      nowMs: nowMs + 5000,
      signalGenerationBlocked: true,
      blockReason: 'INVALID_OHLC detected',
    });
    expect(blockedSync.changed).toBe(true);
    expect(mgr.getAlerts({ status: 'TRIGGERED', symbol: 'XAUUSD', timeframe: '15m' }).length).toBe(0);
    expect(mgr.getAlerts({ symbol: 'XAUUSD' })[0].status).toBe('EXPIRED');
    expect(mgr.getAlerts({ symbol: 'XAUUSD' })[0].expiryReason).toContain('INVALID_OHLC');
  });

  it('P0-1: Unblocks OANDA 4H metals DST hourly shifts and holiday closures while still blocking off-grid timestamps and active tail corruption', () => {
    // OANDA 4H EDT (21:00 UTC rollover) + EST (22:00 UTC rollover)
    const novEdt = Date.UTC(2025, 9, 31, 21, 0, 0) / 1000;
    const metals4h: Candle[] = [
      bar(novEdt - 4 * 14400, 2740, 2745, 2738, 2742),
      bar(novEdt - 3 * 14400, 2742, 2747, 2740, 2744),
      bar(novEdt - 2 * 14400, 2744, 2748, 2741, 2746),
      bar(novEdt - 1 * 14400, 2746, 2750, 2744, 2748),
      bar(novEdt, 2748, 2752, 2745, 2750),
      // Weekend Fri 21:00 UTC -> Sun 22:00 UTC EST rollover shift
      bar(Date.UTC(2025, 10, 2, 22, 0, 0) / 1000, 2750, 2755, 2748, 2753),
      bar(Date.UTC(2025, 10, 3, 2, 0, 0) / 1000, 2753, 2758, 2751, 2756),
    ];
    const xau4hQuality = evaluateSeriesDataQuality('XAUUSD', '4H', metals4h);
    expect(xau4hQuality.unalignedTimestampsCount).toBe(0);
    expect(xau4hQuality.missingIntervalsCount).toBe(0);
    expect(xau4hQuality.signalGenerationBlocked).toBe(false);

    // Historical legacy flash crash 80 bars ago should log warning, NOT block today's execution tail
    const longSeries = makeTrendSeries(120, 1711324800, 900, 25.0);
    const prev50 = longSeries[49].close;
    longSeries[50] = bar(longSeries[50].time, prev50, prev50 * 1.28, prev50 * 0.99, prev50 * 1.27, 3000, true);
    const spikeQuality = evaluateSeriesDataQuality('XAGUSD', '1D', longSeries);
    expect(spikeQuality.priceJumpCount).toBeGreaterThan(0);
    expect(spikeQuality.signalGenerationBlocked).toBe(false);
  });

  it('P1 & P2: Enforces tightened intraday cost ceiling, choppy regime filters, 74 score floor, and fail-closed MT5 ingest in production', () => {
    expect(getMaxAllowedCostR('15m')).toBeLessThanOrEqual(0.28);
    expect(getMaxAllowedCostR('4H')).toBeLessThanOrEqual(0.25);
    const gate = isCostRatioAcceptable('BTCUSDT', '15m', 100_000, 99_500, 100_675, 1.15);
    expect(gate.ok).toBe(false);
    expect(gate.netRR1).toBeDefined();

    expect(
      isRegimeCompatibleForSR({
        regime: 'Transitional',
        setupKind: 'breakout_retest',
        timeframe: '15m',
        adx: 14,
        efficiencyRatio: 0.15,
      }).allowed
    ).toBe(false);
    expect(DEFAULT_SMART_ALERT_CONFIG.retestMinConfirmScore).toBeGreaterThanOrEqual(74);

    const serverPath = path.resolve(process.cwd(), 'server.ts');
    const serverSrc = fs.readFileSync(serverPath, 'utf8');
    expect(serverSrc).toContain('isLoopbackRemoteAddress');
    expect(serverSrc).toContain('IS_PRODUCTION || !isLoopbackRemoteAddress(req)');
  });
});
