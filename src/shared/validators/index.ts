import { TIMEFRAME_SECONDS } from '../constants/index.ts';
import type { Candle, InstrumentSymbol, Timeframe } from '../types/index.ts';

export function isValidInstrument(value: string): value is InstrumentSymbol {
  return value === 'XAUUSD' || value === 'XAGUSD' || value === 'BTCUSDT' || value === 'ETHUSDT';
}

export function isValidTimeframe(value: string): value is Timeframe {
  return value in TIMEFRAME_SECONDS;
}

export function isValidCandle(c: Candle): boolean {
  return (
    Number.isFinite(c.time) &&
    c.time > 0 &&
    Number.isFinite(c.open) &&
    Number.isFinite(c.high) &&
    Number.isFinite(c.low) &&
    Number.isFinite(c.close) &&
    Number.isFinite(c.volume) &&
    c.open > 0 &&
    c.high > 0 &&
    c.low > 0 &&
    c.close > 0 &&
    c.high >= c.low &&
    c.high >= c.open &&
    c.high >= c.close &&
    c.low <= c.open &&
    c.low <= c.close &&
    c.volume >= 0
  );
}

export function isTimestampAlignedToTimeframe(epochSeconds: number, timeframe: Timeframe): boolean {
  if (!Number.isFinite(epochSeconds) || epochSeconds <= 0) return false;
  if (timeframe === '1M' || timeframe === '1W' || timeframe === '1D') {
    return Number.isInteger(epochSeconds);
  }
  const step = TIMEFRAME_SECONDS[timeframe];
  if (!step) return true;
  return epochSeconds % step === 0;
}

function isUsMetalsHolidayDateUtc(d: Date): boolean {
  const m = d.getUTCMonth() + 1; // 1..12
  const day = d.getUTCDate();
  const dow = d.getUTCDay(); // 0=Sun..6=Sat
  // Fixed / near-fixed US market holidays: New Year, Juneteenth, Independence Day, Christmas
  if ((m === 12 && day >= 31) || (m === 1 && day <= 2)) return true;
  if (m === 6 && day >= 18 && day <= 20) return true;
  if (m === 7 && day >= 3 && day <= 5) return true;
  if (m === 12 && day >= 24 && day <= 26) return true;
  // Floating Monday holidays (MLK Jan 15-21, Presidents Feb 15-21, Memorial May 25-31, Labor Sep 1-7)
  if (dow === 1 && ((m === 1 && day >= 15 && day <= 21) || (m === 2 && day >= 15 && day <= 21) || (m === 5 && day >= 25) || (m === 9 && day <= 7))) {
    return true;
  }
  // Thanksgiving (4th Thursday of Nov: Nov 22-28) & Day after Thanksgiving (Nov 23-29)
  if (m === 11 && ((dow === 4 && day >= 22 && day <= 28) || (dow === 5 && day >= 23 && day <= 29))) {
    return true;
  }
  // Good Friday window (late March - late April Friday closures)
  if (dow === 5 && ((m === 3 && day >= 20) || (m === 4 && day <= 25))) {
    return true;
  }
  return false;
}

export function isMetalsOanda4hDstAligned(
  epochSeconds: number,
  timeframe: Timeframe,
  symbol?: InstrumentSymbol
): boolean {
  if (timeframe !== '4H' || (symbol !== 'XAUUSD' && symbol !== 'XAGUSD')) {
    return false;
  }
  if (!Number.isFinite(epochSeconds) || epochSeconds <= 0 || epochSeconds % 3600 !== 0) {
    return false;
  }
  // OANDA 4H candles anchor to NY 17:00 daily rollover (21:00 UTC EDT -> mod 14400 = 3600, 22:00 UTC EST -> mod 14400 = 7200)
  const mod4h = ((epochSeconds % 14400) + 14400) % 14400;
  return mod4h === 3600 || mod4h === 7200 || mod4h === 0;
}

/**
 * Distinguishes normal weekend / holiday / daily rollover market closures (spot metals XAUUSD/XAGUSD)
 * from genuine missing-candle data gaps. Crypto (BTCUSDT/ETHUSDT) trades 24/7.
 */
export function isExpectedMarketClosureGap(
  prevTimeSec: number,
  currTimeSec: number,
  timeframe: Timeframe,
  symbol: InstrumentSymbol
): boolean {
  if (symbol === 'BTCUSDT' || symbol === 'ETHUSDT') return false;
  const diff = currTimeSec - prevTimeSec;
  if (diff <= 0) return false;

  const prevDate = new Date(prevTimeSec * 1000);
  const currDate = new Date(currTimeSec * 1000);
  const prevDay = prevDate.getUTCDay(); // 0=Sun, 5=Fri, 6=Sat
  const currDay = currDate.getUTCDay();
  const prevHour = prevDate.getUTCHours();
  const currHour = currDate.getUTCHours();
  const isHolidaySpan =
    isUsMetalsHolidayDateUtc(prevDate) ||
    isUsMetalsHolidayDateUtc(currDate) ||
    isUsMetalsHolidayDateUtc(new Date((prevTimeSec + 86400) * 1000));

  // Weekend closure: Friday evening UTC through Sunday evening / Monday morning UTC (~46-56h),
  // extended to <= 78h when bridged by a Thursday/Friday/Monday market holiday (e.g. Good Friday, Presidents Day).
  const maxWeekendSec = isHolidaySpan ? 78 * 3600 : 56 * 3600;
  if (
    diff <= maxWeekendSec &&
    ((prevDay === 5 && prevHour >= 17) ||
      (prevDay === 4 && isHolidaySpan && prevHour >= 17) ||
      prevDay === 6 ||
      (prevDay === 0 && prevHour <= 22)) &&
    (currDay === 0 || currDay === 1 || (currDay === 2 && isHolidaySpan) || currDay === 6)
  ) {
    return true;
  }

  // Holiday mid-week early-close / full-day closure (e.g. Thanksgiving, July 4, Christmas, New Year)
  if (isHolidaySpan && diff <= 52 * 3600) {
    return true;
  }

  // Daily 1h-2h metals rollover window (~21:00 - 23:00 UTC) on intraday <= 4H
  if (
    diff <= 3 * 3600 &&
    (prevHour === 20 || prevHour === 21 || prevHour === 22) &&
    (currHour === 22 || currHour === 23 || currHour === 0 || currHour === 1)
  ) {
    return true;
  }

  // Daily/Weekly bars naturally span 2-4 calendar days over weekends / holiday weekends
  if (timeframe === '1D' && diff <= (isHolidaySpan ? 5 : 4) * 86400 && (prevDay === 5 || prevDay === 4 || prevDay === 3)) {
    return true;
  }

  return false;
}

export interface IntegrityCheckResult {
  candles: Candle[];
  duplicatesRemoved: number;
  outOfOrderFixed: number;
  invalidCandlesRemoved: number;
  unalignedTimestampsCount: number;
  missingIntervals: number[];
}

/**
 * Validates, deduplicates, sorts chronologically, and detects missing candle intervals.
 * Prevents duplicate candles and out-of-order updates per Data Integrity Requirements.
 */
export function sanitizeAndInspectCandles(
  raw: Candle[],
  timeframe: Timeframe,
  is24x7Market: boolean,
  symbol?: InstrumentSymbol
): IntegrityCheckResult {
  const map = new Map<number, Candle>();
  let duplicatesRemoved = 0;
  let invalidCandlesRemoved = 0;
  let outOfOrderFixed = 0;
  let lastValidRawTime = -Infinity;

  for (const c of raw) {
    if (!isValidCandle(c)) {
      invalidCandlesRemoved++;
      continue;
    }
    if (c.time < lastValidRawTime) {
      outOfOrderFixed++;
    } else if (c.time > lastValidRawTime) {
      lastValidRawTime = c.time;
    }
    const existing = map.get(c.time);
    if (existing) {
      duplicatesRemoved++;
      // Keep the more up-to-date or closed candle
      if (c.isClosed || !existing.isClosed) {
        map.set(c.time, c);
      }
    } else {
      map.set(c.time, c);
    }
  }

  const arr = Array.from(map.values()).sort((a, b) => a.time - b.time);

  const step = TIMEFRAME_SECONDS[timeframe];
  const anchorAligned = arr.length > 0 ? isTimestampAlignedToTimeframe(arr[0].time, timeframe) : true;
  let unalignedTimestampsCount = 0;
  for (let i = 0; i < arr.length; i++) {
    const c = arr[i];
    const gridOk =
      isMetalsOanda4hDstAligned(c.time, timeframe, symbol) ||
      (anchorAligned
        ? isTimestampAlignedToTimeframe(c.time, timeframe)
        : step > 0 && timeframe !== '1M' && timeframe !== '1W' && timeframe !== '1D'
          ? (c.time - arr[0].time) % step === 0
          : isTimestampAlignedToTimeframe(c.time, timeframe));
    if (!gridOk) unalignedTimestampsCount++;
  }

  const missingIntervals: number[] = [];
  if (timeframe !== '1M' && arr.length > 1) {
    for (let i = 1; i < arr.length; i++) {
      const diff = arr[i].time - arr[i - 1].time;
      if (diff > step * 1.5) {
        const expectedClosure =
          !is24x7Market &&
          symbol !== undefined &&
          isExpectedMarketClosureGap(arr[i - 1].time, arr[i].time, timeframe, symbol);
        if (is24x7Market || (!expectedClosure && symbol !== undefined)) {
          for (let t = arr[i - 1].time + step; t < arr[i].time; t += step) {
            missingIntervals.push(t);
            if (missingIntervals.length >= 25) break;
          }
        }
      }
      if (missingIntervals.length >= 25) break;
    }
  }

  return {
    candles: arr,
    duplicatesRemoved,
    outOfOrderFixed,
    invalidCandlesRemoved,
    unalignedTimestampsCount,
    missingIntervals,
  };
}

export function cleanCandleSeries(
  symbol: InstrumentSymbol,
  timeframe: Timeframe,
  raw: Candle[]
): IntegrityCheckResult {
  const is24x7 = symbol === 'BTCUSDT' || symbol === 'ETHUSDT';
  return sanitizeAndInspectCandles(raw, timeframe, is24x7, symbol);
}

export function alignTimestampToTimeframe(epochSeconds: number, timeframe: Timeframe): number {
  if (timeframe === '1M') {
    const d = new Date(epochSeconds * 1000);
    return Math.floor(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 0, 0, 0) / 1000);
  }
  if (timeframe === '1W') {
    // Align to Monday 00:00 UTC
    const daySec = 86400;
    const daysSinceEpoch = Math.floor(epochSeconds / daySec);
    // 1970-01-01 was Thursday (day 4). Monday offset is +3 mod 7.
    const daysSinceMonday = (daysSinceEpoch + 3) % 7;
    return (daysSinceEpoch - daysSinceMonday) * daySec;
  }
  const step = TIMEFRAME_SECONDS[timeframe];
  return Math.floor(epochSeconds / step) * step;
}
