import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  LineSeries,
  LineStyle,
  PriceScaleMode,
  createChart,
  type IChartApi,
  type ISeriesApi,
  type Logical,
  type Time,
  type UTCTimestamp,
} from 'lightweight-charts'
import {
  Camera,
  Crosshair,
  Magnet,
  Maximize2,
  Minimize2,
  Minus,
  RotateCcw,
  Ruler,
  SlidersHorizontal,
  Square,
  Trash2,
  TrendingUp,
  Undo2,
} from 'lucide-react'
import { useApp } from '../context/AppContext'
import {
  MA_COLORS,
  calcBBIBOLL,
  calcBOLL,
  calcKDJ,
  calcMA,
  calcMACD,
  calcRSI,
  type ChartPrefs,
} from '../lib/techIndicators'

export interface KlineBar {
  date: string
  open: number
  high: number
  low: number
  close: number
  vol: number
}

type DrawTool = 'cursor' | 'trend' | 'hline' | 'fib' | 'rect' | 'measure'

interface DrawPoint {
  index: number
  price: number
}

interface DrawingItem {
  id: string
  type: Exclude<DrawTool, 'cursor'>
  p1: DrawPoint
  p2?: DrawPoint
  color?: string
}

interface TradingViewChartProps {
  symbol: string
  symbolName?: string
  bars: KlineBar[]
  tech?: any
  prefs: ChartPrefs
  showChan?: boolean
  showDinapoli?: boolean
  compact?: boolean
  height?: number
}

const FIB_LEVELS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1]
const FIB_COLORS = ['#94a3b8', '#f59e0b', '#10b981', '#3b82f6', '#ef4444', '#8b5cf6', '#94a3b8']

function toChartTime(raw: string): Time {
  const s = String(raw || '').trim()
  if (s.includes(' ') || s.includes(':')) {
    const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/)
    if (m) {
      const ts = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) / 1000
      return Math.floor(ts) as UTCTimestamp
    }
  }
  return s as Time
}

function fmtPrice(v: number | null | undefined, digits = 2): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—'
  return v.toFixed(digits)
}

function fmtVol(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—'
  if (v >= 1e8) return `${(v / 1e8).toFixed(2)}亿`
  if (v >= 1e4) return `${(v / 1e4).toFixed(1)}万`
  return String(Math.round(v))
}

function drawingStorageKey(symbol: string): string {
  return `chilam_tv_drawings_${String(symbol || '').trim().toUpperCase()}`
}

function loadDrawings(symbol: string): DrawingItem[] {
  if (!symbol) return []
  try {
    const raw = localStorage.getItem(drawingStorageKey(symbol))
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function saveDrawings(symbol: string, items: DrawingItem[]): void {
  if (!symbol) return
  try {
    if (!items.length) {
      localStorage.removeItem(drawingStorageKey(symbol))
    } else {
      localStorage.setItem(drawingStorageKey(symbol), JSON.stringify(items.slice(-60)))
    }
  } catch {
    // ignore storage quota errors
  }
}

export function TradingViewChart({
  symbol,
  symbolName,
  bars,
  tech,
  prefs,
  showChan = false,
  showDinapoli = false,
  compact = false,
  height,
}: TradingViewChartProps) {
  const { theme } = useApp()
  const isDark = theme === 'dark'

  const wrapperRef = useRef<HTMLDivElement | null>(null)
  const chartContainerRef = useRef<HTMLDivElement | null>(null)
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null)

  const chartRef = useRef<IChartApi | null>(null)
  const candleSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null)

  const [activeTool, setActiveTool] = useState<DrawTool>('cursor')
  const [magnet, setMagnet] = useState(true)
  const [logScale, setLogScale] = useState(false)
  const [hollowUp, setHollowUp] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [drawings, setDrawings] = useState<DrawingItem[]>(() => (compact ? [] : loadDrawings(symbol)))
  const [draft, setDraft] = useState<DrawingItem | null>(null)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [paneTops, setPaneTops] = useState<number[]>([0])

  // Keep refs synced for 60fps overlay redraws without re-creating chart
  const drawingsRef = useRef<DrawingItem[]>(drawings)
  const draftRef = useRef<DrawingItem | null>(draft)
  drawingsRef.current = drawings
  draftRef.current = draft

  // Reload persisted drawings when symbol changes
  useEffect(() => {
    if (compact) return
    setDrawings(loadDrawings(symbol))
    setDraft(null)
    setActiveTool('cursor')
  }, [symbol, compact])

  // Persist drawings
  useEffect(() => {
    if (compact) return
    saveDrawings(symbol, drawings)
  }, [symbol, drawings, compact])

  // Deduplicate & sanitize bars (lightweight-charts requires strictly ascending times)
  const cleanBars = useMemo(() => {
    if (!bars || !bars.length) return []
    const seen = new Set<string>()
    const out: Array<KlineBar & { time: Time; isIntraday: boolean }> = []
    for (const b of bars) {
      if (!b || !b.date) continue
      const dt = String(b.date).trim()
      if (seen.has(dt)) continue
      const o = Number(b.open)
      const h = Number(b.high)
      const l = Number(b.low)
      const c = Number(b.close)
      if (!Number.isFinite(o) || !Number.isFinite(h) || !Number.isFinite(l) || !Number.isFinite(c)) continue
      seen.add(dt)
      out.push({
        date: dt,
        open: o,
        high: h,
        low: l,
        close: c,
        vol: Number(b.vol) || 0,
        time: toChartTime(dt),
        isIntraday: dt.includes(' ') || dt.includes(':'),
      })
    }
    return out
  }, [bars])

  const dateToIndex = useMemo(() => {
    const m = new Map<string, number>()
    cleanBars.forEach((b, i) => m.set(b.date, i))
    return m
  }, [cleanBars])

  const timeToIndex = useMemo(() => {
    const m = new Map<string, number>()
    cleanBars.forEach((b, i) => m.set(String(b.time), i))
    return m
  }, [cleanBars])

  // Detect price precision (ETFs usually need 3 decimals; stocks/indices/bonds 2 decimals)
  const priceDigits = useMemo(() => {
    if (!cleanBars.length) return 2
    const lastClose = cleanBars[cleanBars.length - 1].close
    if (lastClose < 10) {
      const has3 = cleanBars.slice(-20).some((b) => Math.abs(b.close * 100 - Math.round(b.close * 100)) > 1e-4)
      if (has3) return 3
    }
    return 2
  }, [cleanBars])

  // Pre-compute all client-side indicators in <1ms
  const indicators = useMemo(() => {
    const closes = cleanBars.map((b) => b.close)
    const maSeries =
      prefs.main === 'ma'
        ? prefs.maPeriods.map((p, idx) => ({
            label: `MA${p}`,
            color: MA_COLORS[idx % MA_COLORS.length],
            values: calcMA(closes, p),
          }))
        : []
    const bbiboll = prefs.main === 'bbiboll' ? calcBBIBOLL(closes, prefs.bbibollN, prefs.bbibollM) : null
    const boll = prefs.main === 'boll' ? calcBOLL(closes, prefs.bollN, prefs.bollK) : null
    const macd = prefs.sub === 'macd' ? calcMACD(closes) : null
    const kdj = prefs.sub === 'kdj' ? calcKDJ(cleanBars) : null
    const rsi =
      prefs.sub === 'rsi'
        ? {
            r6: calcRSI(closes, 6),
            r12: calcRSI(closes, 12),
            r24: calcRSI(closes, 24),
          }
        : null
    return { maSeries, bbiboll, boll, macd, kdj, rsi }
  }, [cleanBars, prefs])

  // Draw custom overlay (Chan strokes/pivots + user drawings + live preview)
  const redrawOverlay = useCallback(() => {
    const canvas = overlayCanvasRef.current
    const chart = chartRef.current
    const series = candleSeriesRef.current
    if (!canvas || !chart || !series) return

    const rect = canvas.getBoundingClientRect()
    const dpr = window.devicePixelRatio || 1
    const targetW = Math.max(1, Math.round(rect.width * dpr))
    const targetH = Math.max(1, Math.round(rect.height * dpr))
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW
      canvas.height = targetH
    }

    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, rect.width, rect.height)

    // Clip to main pane height (pane 0) so drawings never bleed into volume/MACD sub-panes
    const panes = chart.panes()
    const mainPaneHeight = panes[0]?.getHeight?.() || rect.height
    const priceScaleWidth = chart.priceScale('right').width() || 60
    const plotW = Math.max(0, rect.width - priceScaleWidth)

    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, plotW, mainPaneHeight)
    ctx.clip()

    const ts = chart.timeScale()
    const toXY = (pt: DrawPoint) => {
      const x = ts.logicalToCoordinate(pt.index as Logical)
      const y = series.priceToCoordinate(pt.price)
      if (x === null || y === null) return null
      return { x: Number(x), y: Number(y) }
    }

    // 1. Chan Theory Pivots & Strokes
    if (showChan && tech) {
      // Pivots (orange translucent boxes)
      for (const pv of tech.pivots || []) {
        const i0 = dateToIndex.get(pv.start_date)
        const i1 = dateToIndex.get(pv.end_date)
        if (i0 === undefined || i1 === undefined) continue
        const pA = toXY({ index: i0, price: Number(pv.zg) })
        const pB = toXY({ index: i1, price: Number(pv.zd) })
        if (!pA || !pB) continue
        const x = Math.min(pA.x, pB.x)
        const y = Math.min(pA.y, pB.y)
        const w = Math.max(4, Math.abs(pB.x - pA.x))
        const h = Math.max(2, Math.abs(pB.y - pA.y))
        ctx.fillStyle = isDark ? 'rgba(245, 158, 11, 0.14)' : 'rgba(245, 158, 11, 0.13)'
        ctx.strokeStyle = 'rgba(245, 158, 11, 0.72)'
        ctx.lineWidth = 1.2
        ctx.fillRect(x, y, w, h)
        ctx.strokeRect(x, y, w, h)
        // Label ZD / ZG
        ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace'
        ctx.fillStyle = isDark ? '#fbbf24' : '#b45309'
        ctx.fillText(`ZG ${fmtPrice(Number(pv.zg), priceDigits)}`, x + 4, y + 11)
        if (h > 22) {
          ctx.fillText(`ZD ${fmtPrice(Number(pv.zd), priceDigits)}`, x + 4, y + h - 4)
        }
      }

      // Strokes (blue directional lines)
      ctx.lineWidth = 1.8
      ctx.strokeStyle = isDark ? '#60a5fa' : '#2563eb'
      for (const st of tech.strokes || []) {
        const i0 = dateToIndex.get(st.start_date)
        const i1 = dateToIndex.get(st.end_date)
        if (i0 === undefined || i1 === undefined) continue
        const pA = toXY({ index: i0, price: Number(st.start_price) })
        const pB = toXY({ index: i1, price: Number(st.end_price) })
        if (!pA || !pB) continue
        ctx.beginPath()
        ctx.moveTo(pA.x, pA.y)
        ctx.lineTo(pB.x, pB.y)
        ctx.stroke()
      }
    }

    // 2. User Drawings + Live Draft
    const allItems: DrawingItem[] = [...drawingsRef.current, ...(draftRef.current ? [draftRef.current] : [])]
    for (const item of allItems) {
      const p1 = toXY(item.p1)
      if (!p1) continue
      const p2 = item.p2 ? toXY(item.p2) : null

      if (item.type === 'hline') {
        const color = item.color || '#3b82f6'
        ctx.strokeStyle = color
        ctx.lineWidth = 1.5
        ctx.setLineDash([5, 4])
        ctx.beginPath()
        ctx.moveTo(0, p1.y)
        ctx.lineTo(plotW, p1.y)
        ctx.stroke()
        ctx.setLineDash([])
        // Price pill on right inside plot
        const txt = fmtPrice(item.p1.price, priceDigits)
        ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace'
        const tw = ctx.measureText(txt).width + 10
        ctx.fillStyle = color
        ctx.fillRect(plotW - tw - 4, p1.y - 9, tw, 18)
        ctx.fillStyle = '#ffffff'
        ctx.fillText(txt, plotW - tw + 1, p1.y + 4)
      } else if (item.type === 'trend' && p2) {
        const color = item.color || '#2563eb'
        ctx.strokeStyle = color
        ctx.lineWidth = 1.8
        ctx.beginPath()
        ctx.moveTo(p1.x, p1.y)
        ctx.lineTo(p2.x, p2.y)
        ctx.stroke()
        for (const pt of [p1, p2]) {
          ctx.fillStyle = '#ffffff'
          ctx.strokeStyle = color
          ctx.lineWidth = 1.6
          ctx.beginPath()
          ctx.arc(pt.x, pt.y, 3.5, 0, Math.PI * 2)
          ctx.fill()
          ctx.stroke()
        }
      } else if (item.type === 'rect' && p2) {
        const x = Math.min(p1.x, p2.x)
        const y = Math.min(p1.y, p2.y)
        const w = Math.abs(p2.x - p1.x)
        const h = Math.abs(p2.y - p1.y)
        ctx.fillStyle = isDark ? 'rgba(59, 130, 246, 0.16)' : 'rgba(37, 99, 235, 0.11)'
        ctx.strokeStyle = '#3b82f6'
        ctx.lineWidth = 1.3
        ctx.fillRect(x, y, w, h)
        ctx.strokeRect(x, y, w, h)
      } else if (item.type === 'fib' && p2 && item.p2) {
        const xLeft = Math.min(p1.x, p2.x)
        const xRight = Math.max(p1.x, p2.x, xLeft + 80)
        const pHigh = item.p1.price
        const pLow = item.p2.price
        const span = pHigh - pLow
        ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace'
        FIB_LEVELS.forEach((lv, idx) => {
          const price = pLow + span * lv
          const y = series.priceToCoordinate(price)
          if (y === null) return
          const col = FIB_COLORS[idx % FIB_COLORS.length]
          ctx.strokeStyle = col
          ctx.lineWidth = lv === 0.382 || lv === 0.618 || lv === 0.5 ? 1.4 : 1
          ctx.setLineDash(lv === 0 || lv === 1 ? [] : [4, 3])
          ctx.beginPath()
          ctx.moveTo(xLeft, Number(y))
          ctx.lineTo(xRight, Number(y))
          ctx.stroke()
          ctx.setLineDash([])
          ctx.fillStyle = col
          ctx.fillText(`${(lv * 100).toFixed(1)}% (${fmtPrice(price, priceDigits)})`, xLeft + 4, Number(y) - 3)
        })
      } else if (item.type === 'measure' && p2 && item.p2) {
        const x = Math.min(p1.x, p2.x)
        const y = Math.min(p1.y, p2.y)
        const w = Math.abs(p2.x - p1.x)
        const h = Math.abs(p2.y - p1.y)
        const diff = item.p2.price - item.p1.price
        const pct = item.p1.price > 0 ? (diff / item.p1.price) * 100 : 0
        const barCount = Math.abs(Math.round(item.p2.index - item.p1.index))
        const isUp = diff >= 0
        const col = isUp ? '#ef4444' : '#10b981'
        ctx.fillStyle = isUp ? 'rgba(239, 68, 68, 0.14)' : 'rgba(16, 185, 129, 0.14)'
        ctx.strokeStyle = col
        ctx.lineWidth = 1.4
        ctx.fillRect(x, y, w, h)
        ctx.strokeRect(x, y, w, h)

        const label = `${diff >= 0 ? '+' : ''}${fmtPrice(diff, priceDigits)} (${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%) · ${barCount} 根K线`
        ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace'
        const tw = ctx.measureText(label).width + 14
        const bx = Math.min(Math.max(4, x + w / 2 - tw / 2), Math.max(4, plotW - tw - 4))
        const by = Math.max(6, y - 24)
        ctx.fillStyle = col
        ctx.fillRect(bx, by, tw, 20)
        ctx.fillStyle = '#ffffff'
        ctx.fillText(label, bx + 7, by + 14)
      }
    }

    ctx.restore()
  }, [dateToIndex, isDark, priceDigits, showChan, tech])

  const redrawOverlayRef = useRef<() => void>(() => {})
  redrawOverlayRef.current = redrawOverlay
  const lastHoverIdxRef = useRef<number | null>(null)

  // Create & update TradingView lightweight-charts instance
  useEffect(() => {
    const container = chartContainerRef.current
    if (!container || !cleanBars.length) return

    const chartHeight = fullscreen
      ? Math.max(520, window.innerHeight - 110)
      : height || (compact ? (prefs.sub === 'none' ? 280 : 350) : prefs.sub === 'none' ? 490 : 600)

    const isIntraday = cleanBars[cleanBars.length - 1]?.isIntraday ?? false

    const chart = createChart(container, {
      width: container.clientWidth || 720,
      height: chartHeight,
      layout: {
        attributionLogo: false,
        background: { type: ColorType.Solid, color: isDark ? '#0f172a' : '#ffffff' },
        textColor: isDark ? '#94a3b8' : '#475569',
        fontFamily: 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        fontSize: 11,
        panes: {
          separatorColor: isDark ? 'rgba(148,163,184,0.18)' : 'rgba(15,23,42,0.09)',
          separatorHoverColor: isDark ? 'rgba(59,130,246,0.45)' : 'rgba(37,99,235,0.35)',
          enableResize: true,
        },
      },
      grid: {
        vertLines: { color: isDark ? 'rgba(148,163,184,0.08)' : 'rgba(15,23,42,0.05)' },
        horzLines: { color: isDark ? 'rgba(148,163,184,0.08)' : 'rgba(15,23,42,0.05)' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: {
          color: isDark ? 'rgba(148,163,184,0.55)' : 'rgba(71,85,105,0.45)',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: isDark ? '#334155' : '#1e293b',
        },
        horzLine: {
          color: isDark ? 'rgba(148,163,184,0.55)' : 'rgba(71,85,105,0.45)',
          width: 1,
          style: LineStyle.Dashed,
          labelBackgroundColor: isDark ? '#334155' : '#1e293b',
        },
      },
      rightPriceScale: {
        borderColor: isDark ? 'rgba(148,163,184,0.18)' : 'rgba(15,23,42,0.1)',
        scaleMargins: compact ? { top: 0.08, bottom: 0.22 } : { top: 0.08, bottom: 0.06 },
        mode: PriceScaleMode.Normal,
      },
      timeScale: {
        borderColor: isDark ? 'rgba(148,163,184,0.18)' : 'rgba(15,23,42,0.1)',
        timeVisible: isIntraday,
        secondsVisible: false,
        rightOffset: 6,
        barSpacing: compact ? 6 : 8,
        minBarSpacing: 2,
      },
      handleScroll: {
        mouseWheel: true,
        pressedMouseMove: true,
        horzTouchDrag: true,
        vertTouchDrag: false,
      },
      handleScale: {
        axisPressedMouseMove: { time: true, price: true },
        mouseWheel: true,
        pinch: true,
      },
    })

    chartRef.current = chart

    // Pane 0: Candlestick series (A-share red up / green down)
    const upColor = '#ef4444'
    const downColor = '#10b981'
    const candleSeries = chart.addSeries(
      CandlestickSeries,
      {
        upColor: hollowUp ? 'transparent' : upColor,
        downColor,
        borderUpColor: upColor,
        borderDownColor: downColor,
        wickUpColor: upColor,
        wickDownColor: downColor,
        priceFormat: {
          type: 'price',
          precision: priceDigits,
          minMove: Number((1 / Math.pow(10, priceDigits)).toFixed(priceDigits)),
        },
      },
      0
    )
    candleSeries.setData(
      cleanBars.map((b) => ({
        time: b.time,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
      }))
    )
    candleSeriesRef.current = candleSeries

    // Main overlays: MA / BBIBOLL / BOLL
    if (prefs.main === 'ma') {
      for (const ma of indicators.maSeries) {
        const line = chart.addSeries(
          LineSeries,
          {
            color: ma.color,
            lineWidth: 1,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
          },
          0
        )
        line.setData(
          cleanBars
            .map((b, i) => (ma.values[i] !== null ? { time: b.time, value: ma.values[i]! } : null))
            .filter(Boolean) as Array<{ time: Time; value: number }>
        )
      }
    } else if (prefs.main === 'bbiboll' && indicators.bbiboll) {
      const specs = [
        { arr: indicators.bbiboll.bbi, color: '#f59e0b', style: LineStyle.Solid },
        { arr: indicators.bbiboll.upr, color: '#ef4444', style: LineStyle.Dashed },
        { arr: indicators.bbiboll.dwn, color: '#10b981', style: LineStyle.Dashed },
      ]
      for (const sp of specs) {
        const line = chart.addSeries(
          LineSeries,
          {
            color: sp.color,
            lineWidth: 1,
            lineStyle: sp.style,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
          },
          0
        )
        line.setData(
          cleanBars
            .map((b, i) => (sp.arr[i] !== null ? { time: b.time, value: sp.arr[i]! } : null))
            .filter(Boolean) as Array<{ time: Time; value: number }>
        )
      }
    } else if (prefs.main === 'boll' && indicators.boll) {
      const specs = [
        { arr: indicators.boll.mid, color: '#f59e0b', style: LineStyle.Solid },
        { arr: indicators.boll.upr, color: '#8b5cf6', style: LineStyle.Dashed },
        { arr: indicators.boll.dwn, color: '#0ea5e9', style: LineStyle.Dashed },
      ]
      for (const sp of specs) {
        const line = chart.addSeries(
          LineSeries,
          {
            color: sp.color,
            lineWidth: 1,
            lineStyle: sp.style,
            priceLineVisible: false,
            lastValueVisible: false,
            crosshairMarkerVisible: false,
          },
          0
        )
        line.setData(
          cleanBars
            .map((b, i) => (sp.arr[i] !== null ? { time: b.time, value: sp.arr[i]! } : null))
            .filter(Boolean) as Array<{ time: Time; value: number }>
        )
      }
    }

    // DiNapoli key levels as crisp horizontal price lines on right axis
    if (showDinapoli && tech?.levels?.length) {
      for (const lv of tech.levels.slice(0, 6)) {
        const price = Number(lv.price)
        if (!Number.isFinite(price)) continue
        const isRes = lv.side === 'resistance'
        candleSeries.createPriceLine({
          price,
          color: isRes ? '#ef4444' : '#10b981',
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          title: String(lv.label || ''),
        })
      }
    }

    // Volume Pane: separate Pane 1 in full mode, bottom overlay in compact mode
    if (compact) {
      const volSeries = chart.addSeries(
        HistogramSeries,
        {
          priceFormat: { type: 'volume' },
          priceScaleId: 'vol',
          lastValueVisible: false,
          priceLineVisible: false,
        },
        0
      )
      volSeries.priceScale().applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } })
      volSeries.setData(
        cleanBars.map((b) => ({
          time: b.time,
          value: b.vol,
          color: b.close >= b.open ? 'rgba(239,68,68,0.35)' : 'rgba(16,185,129,0.35)',
        }))
      )
    } else {
      const volSeries = chart.addSeries(
        HistogramSeries,
        {
          priceFormat: { type: 'volume' },
          lastValueVisible: false,
          priceLineVisible: false,
        },
        1
      )
      volSeries.setData(
        cleanBars.map((b) => ({
          time: b.time,
          value: b.vol,
          color: b.close >= b.open ? 'rgba(239,68,68,0.52)' : 'rgba(16,185,129,0.52)',
        }))
      )
    }

    // Sub-indicator Pane (MACD / KDJ / RSI)
    const subPaneIndex = compact ? 1 : 2
    if (prefs.sub === 'macd' && indicators.macd) {
      const hist = chart.addSeries(
        HistogramSeries,
        { priceLineVisible: false, lastValueVisible: false },
        subPaneIndex
      )
      hist.setData(
        cleanBars
          .map((b, i) => {
            const v = indicators.macd!.hist[i]
            if (v === null) return null
            return { time: b.time, value: v, color: v >= 0 ? 'rgba(239,68,68,0.72)' : 'rgba(16,185,129,0.72)' }
          })
          .filter(Boolean) as Array<{ time: Time; value: number; color: string }>
      )
      const difLine = chart.addSeries(
        LineSeries,
        { color: '#f59e0b', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false },
        subPaneIndex
      )
      difLine.setData(
        cleanBars
          .map((b, i) => (indicators.macd!.dif[i] !== null ? { time: b.time, value: indicators.macd!.dif[i]! } : null))
          .filter(Boolean) as Array<{ time: Time; value: number }>
      )
      const deaLine = chart.addSeries(
        LineSeries,
        { color: '#6366f1', lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false },
        subPaneIndex
      )
      deaLine.setData(
        cleanBars
          .map((b, i) => (indicators.macd!.dea[i] !== null ? { time: b.time, value: indicators.macd!.dea[i]! } : null))
          .filter(Boolean) as Array<{ time: Time; value: number }>
      )
    } else if (prefs.sub === 'kdj' && indicators.kdj) {
      const specs = [
        { arr: indicators.kdj.k, color: '#f59e0b' },
        { arr: indicators.kdj.d, color: '#3b82f6' },
        { arr: indicators.kdj.j, color: '#ec4899' },
      ]
      specs.forEach((sp, idx) => {
        const l = chart.addSeries(
          LineSeries,
          { color: sp.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false },
          subPaneIndex
        )
        l.setData(
          cleanBars
            .map((b, i) => (sp.arr[i] !== null ? { time: b.time, value: sp.arr[i]! } : null))
            .filter(Boolean) as Array<{ time: Time; value: number }>
        )
        if (idx === 0) {
          l.createPriceLine({ price: 80, color: 'rgba(239,68,68,0.35)', lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: '' })
          l.createPriceLine({ price: 20, color: 'rgba(16,185,129,0.35)', lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: '' })
        }
      })
    } else if (prefs.sub === 'rsi' && indicators.rsi) {
      const specs = [
        { arr: indicators.rsi.r6, color: '#f59e0b' },
        { arr: indicators.rsi.r12, color: '#3b82f6' },
        { arr: indicators.rsi.r24, color: '#a855f7' },
      ]
      specs.forEach((sp, idx) => {
        const l = chart.addSeries(
          LineSeries,
          { color: sp.color, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false },
          subPaneIndex
        )
        l.setData(
          cleanBars
            .map((b, i) => (sp.arr[i] !== null ? { time: b.time, value: sp.arr[i]! } : null))
            .filter(Boolean) as Array<{ time: Time; value: number }>
        )
        if (idx === 0) {
          l.createPriceLine({ price: 70, color: 'rgba(239,68,68,0.35)', lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: '' })
          l.createPriceLine({ price: 30, color: 'rgba(16,185,129,0.35)', lineWidth: 1, lineStyle: LineStyle.Dotted, axisLabelVisible: false, title: '' })
        }
      })
    }

    // Apply LOG scale ONLY to main price pane (pane 0) so Volume & MACD/KDJ/RSI stay linear!
    chart.priceScale('right', 0).applyOptions({
      mode: logScale ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
    })

    // Balance pane heights nicely & ensure sub-panes stay linear with crisp top padding for labels
    const panes = chart.panes()
    for (let pi = 1; pi < panes.length; pi++) {
      chart.priceScale('right', pi).applyOptions({
        mode: PriceScaleMode.Normal,
        scaleMargins: { top: 0.22, bottom: 0.06 },
      })
    }
    if (!compact) {
      if (panes.length === 3) {
        panes[0].setStretchFactor(0.60)
        panes[1].setStretchFactor(0.17)
        panes[2].setStretchFactor(0.23)
      } else if (panes.length === 2) {
        panes[0].setStretchFactor(0.77)
        panes[1].setStretchFactor(0.23)
      }
    } else if (panes.length === 2) {
      panes[0].setStretchFactor(0.68)
      panes[1].setStretchFactor(0.32)
    }

    const syncPaneTops = () => {
      const ps = chart.panes()
      const tops: number[] = []
      let acc = 0
      for (let i = 0; i < ps.length; i++) {
        tops.push(acc)
        acc += ps[i].getHeight()
      }
      setPaneTops((prev) =>
        prev.length === tops.length && prev.every((v, idx) => Math.abs(v - tops[idx]) < 1) ? prev : tops
      )
    }

    // Default visible range: show last ~110 bars (or 75 in compact) for crisp readability
    const visibleCount = compact ? 75 : 115
    if (cleanBars.length > visibleCount) {
      chart.timeScale().setVisibleLogicalRange({
        from: cleanBars.length - visibleCount,
        to: cleanBars.length + 3,
      })
    } else {
      chart.timeScale().fitContent()
    }

    // Sync floating OHLCV HUD & 60fps overlay redraw (only on range change / resize, NOT every crosshair pixel!)
    let rafId = 0
    const scheduleRedraw = () => {
      if (rafId) cancelAnimationFrame(rafId)
      rafId = requestAnimationFrame(() => {
        syncPaneTops()
        redrawOverlayRef.current()
      })
    }

    chart.timeScale().subscribeVisibleLogicalRangeChange(scheduleRedraw)
    chart.subscribeCrosshairMove((param) => {
      const nextIdx = !param || param.time === undefined ? null : (timeToIndex.get(String(param.time)) ?? null)
      if (nextIdx !== lastHoverIdxRef.current) {
        lastHoverIdxRef.current = nextIdx
        setHoverIdx(nextIdx)
      }
    })

    const ro = new ResizeObserver(() => {
      if (!container) return
      const nextH = fullscreen
        ? Math.max(520, window.innerHeight - 110)
        : height || (compact ? (prefs.sub === 'none' ? 280 : 350) : prefs.sub === 'none' ? 490 : 600)
      chart.applyOptions({ width: container.clientWidth, height: nextH })
      scheduleRedraw()
    })
    ro.observe(container)

    scheduleRedraw()

    return () => {
      if (rafId) cancelAnimationFrame(rafId)
      ro.disconnect()
      chart.remove()
      chartRef.current = null
      candleSeriesRef.current = null
    }
  }, [
    cleanBars,
    compact,
    fullscreen,
    height,
    hollowUp,
    indicators,
    isDark,
    prefs.main,
    prefs.sub,
    priceDigits,
    showDinapoli,
    tech,
    timeToIndex,
  ])

  // Apply log/linear price scale mode in-place without destroying/recreating the chart
  useEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    try {
      chart.priceScale('right').applyOptions({
        mode: logScale ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal,
      })
      requestAnimationFrame(() => redrawOverlayRef.current())
    } catch {}
  }, [logScale])

  // Redraw overlay whenever drawings / draft / showChan change
  useEffect(() => {
    const id = requestAnimationFrame(() => redrawOverlay())
    return () => cancelAnimationFrame(id)
  }, [drawings, draft, showChan, redrawOverlay])

  // Keyboard shortcuts: Esc cancels active drawing / exits fullscreen
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (draftRef.current) {
          setDraft(null)
        } else if (activeTool !== 'cursor') {
          setActiveTool('cursor')
        } else if (fullscreen) {
          setFullscreen(false)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [activeTool, fullscreen])

  // Convert mouse event on overlay canvas into logical (index, price) with optional OHLC magnet
  const eventToPoint = (e: React.MouseEvent<HTMLCanvasElement>): DrawPoint | null => {
    const canvas = overlayCanvasRef.current
    const chart = chartRef.current
    const series = candleSeriesRef.current
    if (!canvas || !chart || !series) return null
    const rect = canvas.getBoundingClientRect()
    const x = e.clientX - rect.left
    const y = e.clientY - rect.top
    const logical = chart.timeScale().coordinateToLogical(x)
    const rawPrice = series.coordinateToPrice(y)
    if (logical === null || rawPrice === null) return null

    let idx = Number(logical)
    let price = Number(rawPrice)

    if (magnet && cleanBars.length) {
      const snappedIdx = Math.max(0, Math.min(cleanBars.length - 1, Math.round(idx)))
      const b = cleanBars[snappedIdx]
      if (b) {
        idx = snappedIdx
        const cands = [b.high, b.low, b.open, b.close]
        let best = cands[0]
        let bestDist = Infinity
        for (const c of cands) {
          const cy = series.priceToCoordinate(c)
          if (cy !== null) {
            const dist = Math.abs(Number(cy) - y)
            if (dist < bestDist) {
              bestDist = dist
              best = c
            }
          }
        }
        // Snap if within 22px of an OHLC price point
        if (bestDist <= 22) price = best
      }
    }
    return { index: idx, price }
  }

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (activeTool === 'cursor') return
    const pt = eventToPoint(e)
    if (!pt) return

    if (activeTool === 'hline') {
      setDrawings((prev) => [...prev, { id: `d_${Date.now()}`, type: 'hline', p1: pt }])
      setActiveTool('cursor')
      return
    }

    if (!draft) {
      setDraft({ id: `d_${Date.now()}`, type: activeTool, p1: pt, p2: pt })
    } else {
      setDrawings((prev) => [...prev, { ...draft, p2: pt }])
      setDraft(null)
      setActiveTool('cursor')
    }
  }

  const handleCanvasMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (!draft) return
    const pt = eventToPoint(e)
    if (!pt) return
    setDraft((prev) => (prev ? { ...prev, p2: pt } : null))
  }

  const resetView = () => {
    const chart = chartRef.current
    if (!chart) return
    chart.priceScale('right').applyOptions({ autoScale: true })
    const visibleCount = compact ? 75 : 115
    if (cleanBars.length > visibleCount) {
      chart.timeScale().setVisibleLogicalRange({
        from: cleanBars.length - visibleCount,
        to: cleanBars.length + 3,
      })
    } else {
      chart.timeScale().fitContent()
    }
  }

  const exportScreenshot = () => {
    const chart = chartRef.current
    if (!chart) return
    try {
      const base = chart.takeScreenshot()
      const out = document.createElement('canvas')
      out.width = base.width
      out.height = base.height
      const ctx = out.getContext('2d')
      if (!ctx) return
      ctx.drawImage(base, 0, 0)
      if (overlayCanvasRef.current) {
        ctx.drawImage(overlayCanvasRef.current, 0, 0, base.width, base.height)
      }
      const link = document.createElement('a')
      link.download = `${symbol || 'chart'}_${new Date().toISOString().slice(0, 10)}.png`
      link.href = out.toDataURL('image/png')
      link.click()
    } catch {
      // ignore screenshot failure
    }
  }

  if (!cleanBars.length) {
    return (
      <div className="h-[300px] flex items-center justify-center text-xs text-[var(--text-muted)] bg-[var(--bg-subtle)] rounded-xl">
        暂无 K 线数据
      </div>
    )
  }

  // Active bar for floating TradingView HUD (hovered bar or latest bar)
  const displayIdx = hoverIdx !== null && cleanBars[hoverIdx] ? hoverIdx : cleanBars.length - 1
  const bar = cleanBars[displayIdx]
  const prevClose = displayIdx > 0 ? cleanBars[displayIdx - 1].close : bar.open
  const pctChg = prevClose > 0 ? ((bar.close - prevClose) / prevClose) * 100 : 0
  const amp = prevClose > 0 ? ((bar.high - bar.low) / prevClose) * 100 : 0
  const barUp = bar.close >= bar.open

  const toolButtons: Array<{ id: DrawTool; icon: any; label: string }> = [
    { id: 'cursor', icon: Crosshair, label: '十字浏览 (Esc)' },
    { id: 'trend', icon: TrendingUp, label: '趋势线（点击两点）' },
    { id: 'hline', icon: Minus, label: '水平支撑/阻力线' },
    { id: 'fib', icon: SlidersHorizontal, label: '斐波那契黄金分割' },
    { id: 'rect', icon: Square, label: '箱体/区间矩形' },
    { id: 'measure', icon: Ruler, label: '涨跌幅测距尺' },
  ]

  return (
    <div
      ref={wrapperRef}
      className={
        fullscreen
          ? 'fixed inset-0 z-[110] bg-[var(--bg-surface)] p-3 flex flex-col gap-2'
          : 'relative rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden'
      }
    >
      {/* Top TradingView-style Mini Control Strip */}
      {!compact && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 text-[11px]">
          <div className="flex items-center gap-2 min-w-0">
            {fullscreen && (
              <span className="font-bold text-xs text-[var(--text-primary)] mr-1">
                {symbolName || symbol} <span className="font-mono text-[var(--text-muted)]">{symbol}</span>
              </span>
            )}
            <span className="text-[var(--text-muted)] hidden sm:inline">
              滚轮缩放 · 拖拽平移 · 右轴拖拽调比例 · 双击复位
            </span>
            {activeTool !== 'cursor' && (
              <span className="px-2 py-0.5 rounded bg-[var(--accent)] text-white font-semibold">
                {activeTool === 'hline'
                  ? '点击主图放置水平线'
                  : draft
                    ? '点击确定终点（Esc 取消）'
                    : '点击确定起点（Esc 取消）'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setLogScale((v) => !v)}
              title="切换对数坐标（适合长周期趋势分析）"
              className={`px-2 py-0.5 rounded font-mono font-semibold transition-colors cursor-pointer ${
                logScale
                  ? 'bg-[var(--accent)] text-white'
                  : 'bg-[var(--bg-muted)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              LOG
            </button>
            <button
              type="button"
              onClick={() => setHollowUp((v) => !v)}
              title="切换空心/实心阳线"
              className={`px-2 py-0.5 rounded font-medium transition-colors cursor-pointer ${
                hollowUp
                  ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'bg-[var(--bg-muted)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {hollowUp ? '空心阳' : '实心阳'}
            </button>
            <button
              type="button"
              onClick={resetView}
              title="重置缩放与坐标轴"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" /> 复位
            </button>
            <button
              type="button"
              onClick={exportScreenshot}
              title="导出高清图表 PNG 截图"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <Camera className="w-3 h-3" /> 截图
            </button>
            <button
              type="button"
              onClick={() => setFullscreen((v) => !v)}
              title={fullscreen ? '退出全屏 (Esc)' : '全屏沉浸看盘'}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-secondary)] hover:text-[var(--accent)] cursor-pointer"
            >
              {fullscreen ? <Minimize2 className="w-3 h-3" /> : <Maximize2 className="w-3 h-3" />}
              {fullscreen ? '退出' : '全屏'}
            </button>
          </div>
        </div>
      )}

      {/* Main Workspace: Left Drawing Toolbar + Chart Canvas */}
      <div className={`flex ${fullscreen ? 'flex-1 min-h-0' : ''}`}>
        {!compact && (
          <div className="w-9 shrink-0 border-r border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 flex flex-col items-center py-1.5 gap-1">
            {toolButtons.map(({ id, icon: Icon, label }) => (
              <button
                key={id}
                type="button"
                title={label}
                onClick={() => {
                  setDraft(null)
                  setActiveTool(id)
                }}
                className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                  activeTool === id
                    ? 'bg-[var(--accent)] text-white shadow-xs'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] hover:text-[var(--text-primary)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
              </button>
            ))}

            <div className="w-5 h-px bg-[var(--border-subtle)] my-1" />

            <button
              type="button"
              title={magnet ? '磁铁吸附已开启（自动吸附 OHLC）' : '开启磁铁吸附'}
              onClick={() => setMagnet((v) => !v)}
              className={`w-7 h-7 rounded-lg flex items-center justify-center transition-colors cursor-pointer ${
                magnet
                  ? 'bg-amber-500/15 text-amber-600 dark:text-amber-400'
                  : 'text-[var(--text-muted)] hover:bg-[var(--bg-muted)]'
              }`}
            >
              <Magnet className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              title="撤销上一笔画线"
              disabled={!drawings.length}
              onClick={() => setDrawings((prev) => prev.slice(0, -1))}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-secondary)] hover:bg-[var(--bg-muted)] disabled:opacity-35 cursor-pointer"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              title={`清空全部画线 (${drawings.length})`}
              disabled={!drawings.length}
              onClick={() => {
                setDrawings([])
                setDraft(null)
              }}
              className="w-7 h-7 rounded-lg flex items-center justify-center text-[var(--text-secondary)] hover:text-rose-500 hover:bg-rose-500/10 disabled:opacity-35 cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Chart Area + Floating HUD + Drawing Canvas Overlay */}
        <div className="relative flex-1 min-w-0">
          {/* Floating TradingView OHLCV + Indicator Legend HUD */}
          <div className="pointer-events-none absolute top-1.5 left-2 right-16 z-20 flex flex-col gap-0.5 text-[11px] tabular-nums select-none">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 bg-[var(--bg-surface)]/80 backdrop-blur-[2px] px-1.5 py-0.5 rounded w-fit">
              <span className="font-mono font-semibold text-[var(--text-secondary)]">{bar.date}</span>
              <span className="text-[var(--text-muted)]">
                开 <strong className={barUp ? 'text-rose-500' : 'text-emerald-500'}>{fmtPrice(bar.open, priceDigits)}</strong>
              </span>
              <span className="text-[var(--text-muted)]">
                高 <strong className="text-rose-500">{fmtPrice(bar.high, priceDigits)}</strong>
              </span>
              <span className="text-[var(--text-muted)]">
                低 <strong className="text-emerald-500">{fmtPrice(bar.low, priceDigits)}</strong>
              </span>
              <span className="text-[var(--text-muted)]">
                收 <strong className={barUp ? 'text-rose-500' : 'text-emerald-500'}>{fmtPrice(bar.close, priceDigits)}</strong>
              </span>
              <span className={`font-semibold ${pctChg >= 0 ? 'text-rose-500' : 'text-emerald-500'}`}>
                {pctChg >= 0 ? '+' : ''}
                {pctChg.toFixed(2)}%
              </span>
              {!compact && (
                <>
                  <span className="text-[var(--text-muted)]">振 {amp.toFixed(2)}%</span>
                  <span className="text-[var(--text-muted)]">量 {fmtVol(bar.vol)}</span>
                </>
              )}
            </div>

            {/* Active Main Indicator Values */}
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 px-1.5 text-[10px]">
              {prefs.main === 'ma' &&
                indicators.maSeries.map((ma) => (
                  <span key={ma.label} style={{ color: ma.color }} className="font-mono font-semibold">
                    {ma.label}: {fmtPrice(ma.values[displayIdx], priceDigits)}
                  </span>
                ))}
              {prefs.main === 'bbiboll' && indicators.bbiboll && (
                <>
                  <span className="font-mono font-semibold text-amber-500">BBI: {fmtPrice(indicators.bbiboll.bbi[displayIdx], priceDigits)}</span>
                  <span className="font-mono font-semibold text-rose-500">UPR: {fmtPrice(indicators.bbiboll.upr[displayIdx], priceDigits)}</span>
                  <span className="font-mono font-semibold text-emerald-500">DWN: {fmtPrice(indicators.bbiboll.dwn[displayIdx], priceDigits)}</span>
                </>
              )}
              {prefs.main === 'boll' && indicators.boll && (
                <>
                  <span className="font-mono font-semibold text-amber-500">MID: {fmtPrice(indicators.boll.mid[displayIdx], priceDigits)}</span>
                  <span className="font-mono font-semibold text-violet-500">UPR: {fmtPrice(indicators.boll.upr[displayIdx], priceDigits)}</span>
                  <span className="font-mono font-semibold text-sky-500">DWN: {fmtPrice(indicators.boll.dwn[displayIdx], priceDigits)}</span>
                </>
              )}
            </div>
          </div>

          {/* Pane 1 Label: Volume (full mode) */}
          {!compact && paneTops.length >= 2 && paneTops[1] > 0 && (
            <div
              style={{ top: paneTops[1] + 5 }}
              className="pointer-events-none absolute left-2 z-20 flex items-center gap-2 text-[10px] font-mono tabular-nums select-none bg-[var(--bg-surface)]/80 backdrop-blur-[2px] px-1.5 py-0.5 rounded"
            >
              <span className="font-semibold text-[var(--text-secondary)]">VOL 成交量</span>
              <span className={barUp ? 'text-rose-500 font-semibold' : 'text-emerald-500 font-semibold'}>
                {fmtVol(bar.vol)}
              </span>
            </div>
          )}

          {/* Sub-Indicator Pane Label: MACD / KDJ / RSI */}
          {prefs.sub !== 'none' && (() => {
            const subIdx = compact ? 1 : 2
            const topPx = paneTops[subIdx]
            if (!topPx || topPx <= 0) return null
            return (
              <div
                style={{ top: topPx + 5 }}
                className="pointer-events-none absolute left-2 z-20 flex flex-wrap items-center gap-2 text-[10px] font-mono tabular-nums select-none bg-[var(--bg-surface)]/80 backdrop-blur-[2px] px-1.5 py-0.5 rounded"
              >
                {prefs.sub === 'macd' && indicators.macd && (
                  <>
                    <span className="font-semibold text-[var(--text-secondary)]">MACD(12,26,9)</span>
                    <span className="text-amber-500 font-semibold">DIF: {fmtPrice(indicators.macd.dif[displayIdx], 2)}</span>
                    <span className="text-indigo-500 font-semibold">DEA: {fmtPrice(indicators.macd.dea[displayIdx], 2)}</span>
                    <span className={(indicators.macd.hist[displayIdx] ?? 0) >= 0 ? 'text-rose-500 font-semibold' : 'text-emerald-500 font-semibold'}>
                      MACD柱: {fmtPrice(indicators.macd.hist[displayIdx], 2)}
                    </span>
                  </>
                )}
                {prefs.sub === 'kdj' && indicators.kdj && (
                  <>
                    <span className="font-semibold text-[var(--text-secondary)]">KDJ(9,3,3)</span>
                    <span className="text-amber-500 font-semibold">K: {fmtPrice(indicators.kdj.k[displayIdx], 1)}</span>
                    <span className="text-blue-500 font-semibold">D: {fmtPrice(indicators.kdj.d[displayIdx], 1)}</span>
                    <span className="text-pink-500 font-semibold">J: {fmtPrice(indicators.kdj.j[displayIdx], 1)}</span>
                  </>
                )}
                {prefs.sub === 'rsi' && indicators.rsi && (
                  <>
                    <span className="font-semibold text-[var(--text-secondary)]">RSI(6,12,24)</span>
                    <span className="text-amber-500 font-semibold">RSI6: {fmtPrice(indicators.rsi.r6[displayIdx], 1)}</span>
                    <span className="text-blue-500 font-semibold">RSI12: {fmtPrice(indicators.rsi.r12[displayIdx], 1)}</span>
                    <span className="text-purple-500 font-semibold">RSI24: {fmtPrice(indicators.rsi.r24[displayIdx], 1)}</span>
                  </>
                )}
              </div>
            )
          })()}

          {/* TradingView Lightweight Charts Canvas Container */}
          <div ref={chartContainerRef} className="w-full" />

          {/* 60fps Synchronized Overlay Canvas for Drawings + Chan Strokes/Pivots */}
          <canvas
            ref={overlayCanvasRef}
            onClick={handleCanvasClick}
            onMouseMove={handleCanvasMove}
            className={`absolute inset-0 w-full h-full z-10 ${
              activeTool === 'cursor' ? 'pointer-events-none' : 'pointer-events-auto cursor-crosshair'
            }`}
          />
        </div>
      </div>
    </div>
  )
}
