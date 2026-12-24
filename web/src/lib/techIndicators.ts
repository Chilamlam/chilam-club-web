/**
 * Pure client-side technical indicator engine & ECharts K-line option builder.
 * Zero server load: computes MA (customizable), BBIBOLL, BOLL, MACD, and KDJ
 * locally in <1ms from the OHLCV bars already returned by /api/v2/stocks/{symbol}.
 */

export type MainIndicator = 'ma' | 'bbiboll' | 'boll' | 'none'
export type SubIndicator = 'none' | 'macd' | 'kdj' | 'rsi'

export interface ChartPrefs {
  main: MainIndicator
  maPeriods: number[]
  bbibollN: number
  bbibollM: number
  bollN: number
  bollK: number
  sub: SubIndicator
}

export const DEFAULT_CHART_PREFS: ChartPrefs = {
  main: 'ma',
  maPeriods: [5, 10, 20, 60],
  bbibollN: 11,
  bbibollM: 6,
  bollN: 20,
  bollK: 2,
  sub: 'macd',
}

export const MA_PRESETS: Array<{ label: string; periods: number[] }> = [
  { label: '短线 5/10/20/60', periods: [5, 10, 20, 60] },
  { label: '经典 5/10/20/30/60', periods: [5, 10, 20, 30, 60] },
  { label: '趋势 10/20/60/120/250', periods: [10, 20, 60, 120, 250] },
  { label: '极简 5/20/60', periods: [5, 20, 60] },
]

export const MA_COLORS = ['#f59e0b', '#ec4899', '#8b5cf6', '#0ea5e9', '#10b981']

const PREFS_KEY = 'chilam_v2_kline_prefs'
const PREFS_EVENT = 'chilam-kline-prefs-updated'

export function sanitizeMaPeriods(raw: number[]): number[] {
  const cleaned = Array.from(
    new Set(
      (raw || [])
        .map((n) => Math.round(Number(n)))
        .filter((n) => Number.isFinite(n) && n >= 2 && n <= 250)
    )
  ).sort((a, b) => a - b)
  return cleaned.length ? cleaned.slice(0, 5) : [5, 10, 20, 60]
}

export function loadChartPrefs(): ChartPrefs {
  try {
    const raw = localStorage.getItem(PREFS_KEY)
    if (!raw) return { ...DEFAULT_CHART_PREFS }
    const p = JSON.parse(raw)
    const main: MainIndicator = ['ma', 'bbiboll', 'boll', 'none'].includes(p?.main) ? p.main : DEFAULT_CHART_PREFS.main
    const sub: SubIndicator = ['none', 'macd', 'kdj', 'rsi'].includes(p?.sub) ? p.sub : DEFAULT_CHART_PREFS.sub
    return {
      main,
      maPeriods: sanitizeMaPeriods(Array.isArray(p?.maPeriods) ? p.maPeriods : DEFAULT_CHART_PREFS.maPeriods),
      bbibollN: Math.max(3, Math.min(60, Math.round(Number(p?.bbibollN) || 11))),
      bbibollM: Math.max(1, Math.min(20, Number(p?.bbibollM) || 6)),
      bollN: Math.max(5, Math.min(60, Math.round(Number(p?.bollN) || 20))),
      bollK: Math.max(0.5, Math.min(5, Number(p?.bollK) || 2)),
      sub,
    }
  } catch {
    return { ...DEFAULT_CHART_PREFS }
  }
}

export function saveChartPrefs(next: ChartPrefs): void {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(next))
    window.dispatchEvent(new CustomEvent(PREFS_EVENT, { detail: next }))
  } catch {
    // ignore storage errors
  }
}

export function subscribeChartPrefs(cb: (prefs: ChartPrefs) => void): () => void {
  const handler = (e: Event) => {
    const detail = (e as CustomEvent<ChartPrefs>).detail
    cb(detail || loadChartPrefs())
  }
  window.addEventListener(PREFS_EVENT, handler)
  return () => window.removeEventListener(PREFS_EVENT, handler)
}

// ==================== Indicator Math ====================

export function calcMA(closes: number[], n: number): Array<number | null> {
  const out: Array<number | null> = new Array(closes.length).fill(null)
  if (n <= 0 || closes.length < n) return out
  let sum = 0
  for (let i = 0; i < closes.length; i++) {
    sum += closes[i] || 0
    if (i >= n) sum -= closes[i - n] || 0
    if (i >= n - 1) out[i] = Number((sum / n).toFixed(3))
  }
  return out
}

export function calcBOLL(closes: number[], n = 20, k = 2) {
  const len = closes.length
  const mid: Array<number | null> = new Array(len).fill(null)
  const upr: Array<number | null> = new Array(len).fill(null)
  const dwn: Array<number | null> = new Array(len).fill(null)
  for (let i = n - 1; i < len; i++) {
    let sum = 0
    for (let j = i - n + 1; j <= i; j++) sum += closes[j] || 0
    const mean = sum / n
    let varSum = 0
    for (let j = i - n + 1; j <= i; j++) {
      const d = (closes[j] || 0) - mean
      varSum += d * d
    }
    const sd = Math.sqrt(varSum / n)
    mid[i] = Number(mean.toFixed(3))
    upr[i] = Number((mean + k * sd).toFixed(3))
    dwn[i] = Number((mean - k * sd).toFixed(3))
  }
  return { mid, upr, dwn }
}

/**
 * BBIBOLL (多空布林线，通达信/同花顺标准口径):
 *   BBI = (MA(C,3) + MA(C,6) + MA(C,12) + MA(C,24)) / 4
 *   UPR = BBI + M * STD(BBI, N)
 *   DWN = BBI - M * STD(BBI, N)
 */
export function calcBBIBOLL(closes: number[], n = 11, m = 6) {
  const ma3 = calcMA(closes, 3)
  const ma6 = calcMA(closes, 6)
  const ma12 = calcMA(closes, 12)
  const ma24 = calcMA(closes, 24)
  const len = closes.length
  const bbi: Array<number | null> = new Array(len).fill(null)
  const upr: Array<number | null> = new Array(len).fill(null)
  const dwn: Array<number | null> = new Array(len).fill(null)

  for (let i = 0; i < len; i++) {
    if (ma3[i] != null && ma6[i] != null && ma12[i] != null && ma24[i] != null) {
      bbi[i] = Number((((ma3[i]! + ma6[i]! + ma12[i]! + ma24[i]!) / 4)).toFixed(3))
    }
  }
  for (let i = n - 1; i < len; i++) {
    let valid = true
    let sum = 0
    for (let j = i - n + 1; j <= i; j++) {
      if (bbi[j] == null) {
        valid = false
        break
      }
      sum += bbi[j]!
    }
    if (!valid) continue
    const mean = sum / n
    let varSum = 0
    for (let j = i - n + 1; j <= i; j++) {
      const d = bbi[j]! - mean
      varSum += d * d
    }
    const sd = Math.sqrt(varSum / n)
    upr[i] = Number((bbi[i]! + m * sd).toFixed(3))
    dwn[i] = Number((bbi[i]! - m * sd).toFixed(3))
  }
  return { bbi, upr, dwn }
}

export function calcMACD(closes: number[], fast = 12, slow = 26, sig = 9) {
  const len = closes.length
  const dif: Array<number | null> = new Array(len).fill(null)
  const dea: Array<number | null> = new Array(len).fill(null)
  const hist: Array<number | null> = new Array(len).fill(null)
  if (!len) return { dif, dea, hist }

  const kFast = 2 / (fast + 1)
  const kSlow = 2 / (slow + 1)
  const kSig = 2 / (sig + 1)
  let emaFast = closes[0] || 0
  let emaSlow = closes[0] || 0
  let deaVal = 0

  for (let i = 0; i < len; i++) {
    const c = closes[i] || 0
    if (i > 0) {
      emaFast = c * kFast + emaFast * (1 - kFast)
      emaSlow = c * kSlow + emaSlow * (1 - kSlow)
    }
    const d = emaFast - emaSlow
    deaVal = i === 0 ? d : d * kSig + deaVal * (1 - kSig)
    const h = 2 * (d - deaVal)
    dif[i] = Number(d.toFixed(3))
    dea[i] = Number(deaVal.toFixed(3))
    hist[i] = Number(h.toFixed(3))
  }
  return { dif, dea, hist }
}

export function calcKDJ(bars: Array<{ high: number; low: number; close: number }>, n = 9, m1 = 3, m2 = 3) {
  const len = bars.length
  const kArr: Array<number | null> = new Array(len).fill(null)
  const dArr: Array<number | null> = new Array(len).fill(null)
  const jArr: Array<number | null> = new Array(len).fill(null)
  let k = 50
  let d = 50

  for (let i = 0; i < len; i++) {
    const start = Math.max(0, i - n + 1)
    let hh = -Infinity
    let ll = Infinity
    for (let j = start; j <= i; j++) {
      if ((bars[j].high ?? -Infinity) > hh) hh = bars[j].high
      if ((bars[j].low ?? Infinity) < ll) ll = bars[j].low
    }
    const c = bars[i].close ?? 0
    const rsv = hh > ll ? ((c - ll) / (hh - ll)) * 100 : 50
    k = ((m1 - 1) * k + rsv) / m1
    d = ((m2 - 1) * d + k) / m2
    const jv = 3 * k - 2 * d
    kArr[i] = Number(k.toFixed(2))
    dArr[i] = Number(d.toFixed(2))
    jArr[i] = Number(jv.toFixed(2))
  }
  return { k: kArr, d: dArr, j: jArr }
}

/**
 * RSI (Relative Strength Index, standard SMA/Wilder smoothing used in A-share terminals):
 * Returns RSI6 / RSI12 / RSI24 series.
 */
export function calcRSI(closes: number[], n = 6): Array<number | null> {
  const len = closes.length
  const out: Array<number | null> = new Array(len).fill(null)
  if (len < 2 || n <= 0) return out
  let avgGain = 0
  let avgLoss = 0
  for (let i = 1; i < len; i++) {
    const diff = (closes[i] ?? 0) - (closes[i - 1] ?? 0)
    const gain = diff > 0 ? diff : 0
    const loss = diff < 0 ? -diff : 0
    if (i <= n) {
      avgGain += gain
      avgLoss += loss
      if (i === n) {
        avgGain /= n
        avgLoss /= n
        const rs = avgLoss === 0 ? 100 : avgGain / avgLoss
        out[i] = Number((avgLoss === 0 ? 100 : 100 - 100 / (1 + rs)).toFixed(2))
      }
    } else {
      avgGain = (avgGain * (n - 1) + gain) / n
      avgLoss = (avgLoss * (n - 1) + loss) / n
      const rs = avgLoss === 0 ? 100 : avgGain / avgLoss
      out[i] = Number((avgLoss === 0 ? 100 : 100 - 100 / (1 + rs)).toFixed(2))
    }
  }
  return out
}
