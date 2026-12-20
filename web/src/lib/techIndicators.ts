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

// ==================== ECharts Option Builder ====================

export interface BuildChartArgs {
  bars: any[]
  tech?: any
  prefs: ChartPrefs
  showChan?: boolean
  showDinapoli?: boolean
  compact?: boolean // StockDrawer compact view (slices last 90 bars AFTER indicator calc)
}

export function buildKlineChartOption({
  bars,
  tech,
  prefs,
  showChan = false,
  showDinapoli = false,
  compact = false,
}: BuildChartArgs) {
  if (!bars || !bars.length) return null

  const fullCloses = bars.map((b) => Number(b.close) || 0)
  const sliceStart = compact ? Math.max(0, bars.length - 90) : 0
  const sliceArr = <T,>(arr: T[]): T[] => (sliceStart > 0 ? arr.slice(sliceStart) : arr)

  const visibleBars = sliceArr(bars)
  const dates = visibleBars.map((b) => b.date)
  const ohlc = visibleBars.map((b) => [b.open, b.close, b.low, b.high])
  const vols = visibleBars.map((b) => ({
    value: b.vol || 0,
    itemStyle: {
      color: (b.close ?? 0) >= (b.open ?? 0) ? 'rgba(216,58,82,0.45)' : 'rgba(22,137,106,0.45)',
    },
  }))

  const dateSet = new Set(dates)
  const markLineData: any[] = []
  const markAreaData: any[] = []

  if (showChan && tech) {
    for (const s of tech.strokes || []) {
      if (dateSet.has(s.start_date) && dateSet.has(s.end_date)) {
        markLineData.push([{ coord: [s.start_date, s.start_price] }, { coord: [s.end_date, s.end_price] }])
      }
    }
    for (const pv of tech.pivots || []) {
      if (dateSet.has(pv.start_date) && dateSet.has(pv.end_date)) {
        markAreaData.push([
          {
            coord: [pv.start_date, pv.zd],
            itemStyle: { color: 'rgba(217,119,6,0.13)', borderColor: '#d97706', borderWidth: 1 },
          },
          { coord: [pv.end_date, pv.zg] },
        ])
      }
    }
  }
  if (showDinapoli && tech?.levels?.length) {
    for (const lv of tech.levels.slice(0, 6)) {
      if (lv.price) {
        markLineData.push({
          yAxis: lv.price,
          name: lv.label,
          lineStyle: { color: '#6366f1', type: 'dashed', width: 1 },
          label: { formatter: `${lv.label} ${Number(lv.price).toFixed(2)}`, fontSize: 10, color: '#4f46e5' },
        })
      }
    }
  }

  // Main overlay series
  const mainSeries: any[] = [
    {
      name: 'K线',
      type: 'candlestick',
      xAxisIndex: 0,
      yAxisIndex: 0,
      data: ohlc,
      itemStyle: { color: '#d83a52', color0: '#16896a', borderColor: '#d83a52', borderColor0: '#16896a' },
      markLine: markLineData.length
        ? { symbol: ['none', 'none'], silent: true, lineStyle: { color: '#2563eb', width: 1.5 }, data: markLineData }
        : undefined,
      markArea: markAreaData.length ? { silent: true, data: markAreaData } : undefined,
    },
  ]

  if (prefs.main === 'ma') {
    const periods = sanitizeMaPeriods(prefs.maPeriods)
    periods.forEach((p, idx) => {
      mainSeries.push({
        name: `MA${p}`,
        type: 'line',
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: sliceArr(calcMA(fullCloses, p)),
        showSymbol: false,
        lineStyle: { width: idx === 0 ? 1.1 : 1.3, color: MA_COLORS[idx % MA_COLORS.length] },
      })
    })
  } else if (prefs.main === 'bbiboll') {
    const { bbi, upr, dwn } = calcBBIBOLL(fullCloses, prefs.bbibollN, prefs.bbibollM)
    mainSeries.push(
      { name: 'BBIBOLL', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: sliceArr(bbi), showSymbol: false, lineStyle: { width: 1.5, color: '#f59e0b' } },
      { name: 'UPR', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: sliceArr(upr), showSymbol: false, lineStyle: { width: 1.2, type: 'dashed', color: '#8b5cf6' } },
      { name: 'DWN', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: sliceArr(dwn), showSymbol: false, lineStyle: { width: 1.2, type: 'dashed', color: '#0ea5e9' } }
    )
  } else if (prefs.main === 'boll') {
    const { mid, upr, dwn } = calcBOLL(fullCloses, prefs.bollN, prefs.bollK)
    mainSeries.push(
      { name: 'BOLL中轨', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: sliceArr(mid), showSymbol: false, lineStyle: { width: 1.4, color: '#f59e0b' } },
      { name: '上轨', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: sliceArr(upr), showSymbol: false, lineStyle: { width: 1.2, type: 'dashed', color: '#ec4899' } },
      { name: '下轨', type: 'line', xAxisIndex: 0, yAxisIndex: 0, data: sliceArr(dwn), showSymbol: false, lineStyle: { width: 1.2, type: 'dashed', color: '#0ea5e9' } }
    )
  }

  // Compact mode (StockDrawer): 1 pane (no sub) or 2 panes (K + MACD/KDJ)
  if (compact) {
    const hasSub = prefs.sub === 'macd' || prefs.sub === 'kdj'
    const grids = hasSub
      ? [
          { left: 48, right: 14, top: 24, height: '56%' },
          { left: 48, right: 14, top: '69%', height: '21%' },
        ]
      : [{ left: 48, right: 14, top: 24, bottom: 24 }]

    const xAxes: any[] = hasSub
      ? [
          { type: 'category', data: dates, axisLabel: { show: false } },
          { type: 'category', gridIndex: 1, data: dates, axisLabel: { fontSize: 9, color: '#66758f' } },
        ]
      : [{ type: 'category', data: dates, axisLabel: { fontSize: 10, color: '#66758f' } }]

    const yAxes: any[] = hasSub
      ? [
          { scale: true, splitLine: { lineStyle: { color: 'rgba(148,163,184,0.16)' } }, axisLabel: { fontSize: 9, color: '#66758f' } },
          { scale: true, gridIndex: 1, splitNumber: 2, splitLine: { lineStyle: { color: 'rgba(148,163,184,0.12)' } }, axisLabel: { fontSize: 9, color: '#66758f' } },
        ]
      : [{ scale: true, splitLine: { lineStyle: { color: 'rgba(148,163,184,0.16)' } }, axisLabel: { fontSize: 10, color: '#66758f' } }]

    const series = [...mainSeries]
    if (prefs.sub === 'macd') {
      const { dif, dea, hist } = calcMACD(fullCloses)
      series.push(
        {
          name: 'MACD',
          type: 'bar',
          xAxisIndex: 1,
          yAxisIndex: 1,
          data: sliceArr(hist).map((v) => ({
            value: v,
            itemStyle: { color: (v ?? 0) >= 0 ? 'rgba(216,58,82,0.75)' : 'rgba(22,137,106,0.75)' },
          })),
        },
        { name: 'DIF', type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: sliceArr(dif), showSymbol: false, lineStyle: { width: 1.1, color: '#f59e0b' } },
        { name: 'DEA', type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: sliceArr(dea), showSymbol: false, lineStyle: { width: 1.1, color: '#3b82f6' } }
      )
    } else if (prefs.sub === 'kdj') {
      const { k, d, j } = calcKDJ(bars)
      series.push(
        { name: 'K', type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: sliceArr(k), showSymbol: false, lineStyle: { width: 1.1, color: '#f59e0b' } },
        { name: 'D', type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: sliceArr(d), showSymbol: false, lineStyle: { width: 1.1, color: '#3b82f6' } },
        { name: 'J', type: 'line', xAxisIndex: 1, yAxisIndex: 1, data: sliceArr(j), showSymbol: false, lineStyle: { width: 1.1, color: '#a855f7' } }
      )
    }

    return {
      animation: false,
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      legend: { top: 0, textStyle: { fontSize: 10, color: '#66758f' }, itemWidth: 12, itemHeight: 8 },
      axisPointer: hasSub ? { link: [{ xAxisIndex: 'all' }] } : undefined,
      grid: grids,
      xAxis: xAxes,
      yAxis: yAxes,
      series,
    }
  }

  // Full mode (StocksPage): 2 panes (K + VOL) or 3 panes (K + VOL + MACD/KDJ)
  const hasSub = prefs.sub === 'macd' || prefs.sub === 'kdj'
  const grids = hasSub
    ? [
        { left: 56, right: 20, top: 32, height: '48%' },
        { left: 56, right: 20, top: '57%', height: '12%' },
        { left: 56, right: 20, top: '73%', height: '17%' },
      ]
    : [
        { left: 56, right: 20, top: 32, height: '62%' },
        { left: 56, right: 20, top: '76%', height: '14%' },
      ]

  const xAxes: any[] = hasSub
    ? [
        { type: 'category', data: dates, axisLabel: { show: false } },
        { type: 'category', gridIndex: 1, data: dates, axisLabel: { show: false } },
        { type: 'category', gridIndex: 2, data: dates, axisLabel: { fontSize: 10, color: '#66758f' } },
      ]
    : [
        { type: 'category', data: dates, axisLabel: { show: false } },
        { type: 'category', gridIndex: 1, data: dates, axisLabel: { fontSize: 10, color: '#66758f' } },
      ]

  const yAxes: any[] = hasSub
    ? [
        { scale: true, splitLine: { lineStyle: { color: 'rgba(148,163,184,0.16)' } }, axisLabel: { fontSize: 10, color: '#66758f' } },
        { scale: true, gridIndex: 1, splitNumber: 2, axisLabel: { show: false }, splitLine: { show: false } },
        { scale: true, gridIndex: 2, splitNumber: 3, splitLine: { lineStyle: { color: 'rgba(148,163,184,0.12)' } }, axisLabel: { fontSize: 10, color: '#66758f' } },
      ]
    : [
        { scale: true, splitLine: { lineStyle: { color: 'rgba(148,163,184,0.16)' } }, axisLabel: { fontSize: 10, color: '#66758f' } },
        { scale: true, gridIndex: 1, splitNumber: 2, axisLabel: { show: false }, splitLine: { show: false } },
      ]

  const axisIndexes = hasSub ? [0, 1, 2] : [0, 1]
  const series: any[] = [
    ...mainSeries,
    { name: '成交量', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: vols },
  ]

  if (prefs.sub === 'macd') {
    const { dif, dea, hist } = calcMACD(fullCloses)
    series.push(
      {
        name: 'MACD',
        type: 'bar',
        xAxisIndex: 2,
        yAxisIndex: 2,
        data: sliceArr(hist).map((v) => ({
          value: v,
          itemStyle: { color: (v ?? 0) >= 0 ? 'rgba(216,58,82,0.75)' : 'rgba(22,137,106,0.75)' },
        })),
      },
      { name: 'DIF', type: 'line', xAxisIndex: 2, yAxisIndex: 2, data: sliceArr(dif), showSymbol: false, lineStyle: { width: 1.2, color: '#f59e0b' } },
      { name: 'DEA', type: 'line', xAxisIndex: 2, yAxisIndex: 2, data: sliceArr(dea), showSymbol: false, lineStyle: { width: 1.2, color: '#3b82f6' } }
    )
  } else if (prefs.sub === 'kdj') {
    const { k, d, j } = calcKDJ(bars)
    series.push(
      { name: 'K', type: 'line', xAxisIndex: 2, yAxisIndex: 2, data: sliceArr(k), showSymbol: false, lineStyle: { width: 1.2, color: '#f59e0b' } },
      { name: 'D', type: 'line', xAxisIndex: 2, yAxisIndex: 2, data: sliceArr(d), showSymbol: false, lineStyle: { width: 1.2, color: '#3b82f6' } },
      { name: 'J', type: 'line', xAxisIndex: 2, yAxisIndex: 2, data: sliceArr(j), showSymbol: false, lineStyle: { width: 1.2, color: '#a855f7' } }
    )
  }

  return {
    animation: false,
    tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
    legend: { top: 0, textStyle: { fontSize: 11, color: '#66758f' } },
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    grid: grids,
    xAxis: xAxes,
    yAxis: yAxes,
    dataZoom: [
      { type: 'inside', xAxisIndex: axisIndexes, start: 55, end: 100 },
      { type: 'slider', xAxisIndex: axisIndexes, top: hasSub ? '94%' : '93%', height: 16, start: 55, end: 100 },
    ],
    series,
  }
}
