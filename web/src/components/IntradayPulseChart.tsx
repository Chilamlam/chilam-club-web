import { useMemo } from 'react'
import type { EChartsCoreOption } from 'echarts/core'
import { EChart } from './EChart'
import { useApp } from '../context/AppContext'
import { fmtNum, fmtPct } from '../lib/format'

export interface PulseAnnotation {
  event_id: string
  direction: 'up' | 'down'
  t_base?: string
  t_start: string
  t_end: string
  wave_pct: number
  confidence_level: string
  confidence_score?: number
  index_name?: string
  avg_vol_ratio?: number
}

export interface IntradayChartPayload {
  status: string
  source?: string
  symbol: string
  tx_code?: string
  name: string
  is_index?: boolean
  period: 'min' | 'm5' | 'm15'
  trade_date?: string
  prev_close?: number | null
  price?: number | null
  pct_chg?: number | null
  quote_time?: string
  points?: Array<{
    t: string
    price: number
    avg_price?: number | null
    pct_chg?: number | null
    vol?: number
    amount?: number
  }>
  bars?: Array<{
    date: string
    open: number
    close: number
    high: number
    low: number
    vol?: number
  }>
}

interface IntradayPulseChartProps {
  data: IntradayChartPayload | null
  period: 'min' | 'm5' | 'm15'
  loading?: boolean
  pulses?: PulseAnnotation[]
  activeEventId?: string | null
  pulseTradeDate?: string
  height?: number
  onSelectEvent?: (eventId: string) => void
}

function buildTradingMinutes(): string[] {
  const slots: string[] = []
  const pushRange = (startMin: number, endMin: number) => {
    for (let m = startMin; m <= endMin; m++) {
      const hh = String(Math.floor(m / 60)).padStart(2, '0')
      const mm = String(m % 60).padStart(2, '0')
      slots.push(`${hh}:${mm}`)
    }
  }
  pushRange(9 * 60 + 30, 11 * 60 + 30)
  pushRange(13 * 60, 15 * 60)
  return slots
}

const FULL_DAY_SLOTS = buildTradingMinutes()
const SLOT_INDEX = new Map(FULL_DAY_SLOTS.map((t, i) => [t, i]))

function minuteToInt(hhmm: string): number {
  const [h, m] = (hhmm || '').split(':').map(Number)
  if (!Number.isFinite(h) || !Number.isFinite(m)) return -1
  return h * 60 + m
}

function clampSlot(hhmm: string | undefined, fallback: string): string {
  if (hhmm && SLOT_INDEX.has(hhmm)) return hhmm
  if (SLOT_INDEX.has(fallback)) return fallback
  const target = minuteToInt(hhmm || fallback)
  if (target < 0) return FULL_DAY_SLOTS[0]
  let best = FULL_DAY_SLOTS[0]
  let bestDiff = Infinity
  for (const s of FULL_DAY_SLOTS) {
    const diff = Math.abs(minuteToInt(s) - target)
    if (diff < bestDiff) {
      bestDiff = diff
      best = s
    }
  }
  return best
}

function mapPulseToCandleRange(
  pulse: PulseAnnotation,
  bars: Array<{ date: string }>,
  tradeDate: string | undefined,
  stepMin: number
): [string, string] | null {
  if (!bars.length || !tradeDate) return null
  const dayBars = bars.filter((b) => b.date.startsWith(tradeDate))
  if (!dayBars.length) return null
  const sMin = minuteToInt(pulse.t_base || pulse.t_start)
  const eMin = minuteToInt(pulse.t_end)
  if (sMin < 0 || eMin < 0) return null

  let startLabel: string | null = null
  let endLabel: string | null = null
  for (const b of dayBars) {
    const hhmm = b.date.slice(11, 16)
    const bEnd = minuteToInt(hhmm)
    const bStart = bEnd - stepMin
    if (bEnd >= sMin && bStart <= eMin) {
      if (!startLabel) startLabel = b.date
      endLabel = b.date
    }
  }
  if (!startLabel || !endLabel) {
    // Fallback to nearest bar on that date
    let nearest = dayBars[0].date
    let minDiff = Infinity
    for (const b of dayBars) {
      const diff = Math.abs(minuteToInt(b.date.slice(11, 16)) - eMin)
      if (diff < minDiff) {
        minDiff = diff
        nearest = b.date
      }
    }
    return [nearest, nearest]
  }
  return [startLabel, endLabel]
}

export function IntradayPulseChart({
  data,
  period,
  loading = false,
  pulses = [],
  activeEventId = null,
  pulseTradeDate,
  height = 268,
  onSelectEvent,
}: IntradayPulseChartProps) {
  const { theme } = useApp()
  const isDark = theme === 'dark'

  const option = useMemo<EChartsCoreOption>(() => {
    const textColor = isDark ? '#94a3b8' : '#64748b'
    const gridBorder = isDark ? 'rgba(148,163,184,0.12)' : 'rgba(15,23,42,0.08)'
    const tooltipBg = isDark ? 'rgba(15,23,42,0.94)' : 'rgba(255,255,255,0.96)'
    const tooltipBorder = isDark ? 'rgba(148,163,184,0.22)' : 'rgba(15,23,42,0.12)'
    const tooltipText = isDark ? '#e2e8f0' : '#0f172a'
    const upColor = '#ef4444'
    const downColor = '#10b981'
    const lineColor = isDark ? '#60a5fa' : '#2563eb'
    const avgColor = '#f59e0b'

    const decimals = data?.is_index ? 2 : 2

    if (period === 'min') {
      const pts = data?.points || []
      const byTime = new Map(pts.map((p) => [p.t, p]))
      const prices: Array<number | null> = []
      const avgs: Array<number | null> = []
      const vols: Array<{ value: number | null; itemStyle: { color: string } }> = []

      let prevP: number | null = data?.prev_close ?? null
      let minP = Infinity
      let maxP = -Infinity
      let hasAvg = false

      for (const slot of FULL_DAY_SLOTS) {
        const pt = byTime.get(slot)
        if (pt && pt.price != null) {
          prices.push(pt.price)
          if (pt.price < minP) minP = pt.price
          if (pt.price > maxP) maxP = pt.price
          if (pt.avg_price != null) {
            avgs.push(pt.avg_price)
            hasAvg = true
          } else {
            avgs.push(null)
          }
          const isUpBar = prevP == null ? true : pt.price >= prevP
          vols.push({
            value: pt.vol ?? 0,
            itemStyle: { color: isUpBar ? 'rgba(239,68,68,0.65)' : 'rgba(16,185,129,0.65)' },
          })
          prevP = pt.price
        } else {
          prices.push(null)
          avgs.push(null)
          vols.push({ value: null, itemStyle: { color: 'transparent' } })
        }
      }

      const prevClose = data?.prev_close ?? (pts.length ? pts[0].price : null)
      let yMin: number | undefined
      let yMax: number | undefined
      if (prevClose && prevClose > 0 && Number.isFinite(minP) && Number.isFinite(maxP)) {
        const maxDiff = Math.max(
          Math.abs(maxP - prevClose),
          Math.abs(prevClose - minP),
          prevClose * 0.0045
        )
        const pad = maxDiff * 1.18
        yMin = Number((prevClose - pad).toFixed(3))
        yMax = Number((prevClose + pad).toFixed(3))
      }

      const markAreaData = pulses.map((p) => {
        const isUp = p.direction === 'up'
        const isActive = p.event_id === activeEventId
        const startSlot = clampSlot(p.t_base || p.t_start, p.t_start)
        let endSlot = clampSlot(p.t_end, p.t_start)
        const si = SLOT_INDEX.get(startSlot) ?? 0
        const ei = SLOT_INDEX.get(endSlot) ?? si
        if (ei <= si && si + 1 < FULL_DAY_SLOTS.length) {
          endSlot = FULL_DAY_SLOTS[si + 1]
        }
        const rgb = isUp ? '239,68,68' : '16,185,129'
        return [
          {
            name: `${isUp ? '↑' : '↓'}${fmtPct(p.wave_pct, 2)}${isActive ? ` ${p.confidence_level}` : ''}`,
            xAxis: startSlot,
            itemStyle: {
              color: `rgba(${rgb}, ${isActive ? (isDark ? 0.28 : 0.20) : (isDark ? 0.13 : 0.09)})`,
              borderColor: `rgba(${rgb}, ${isActive ? 0.85 : 0.35})`,
              borderWidth: isActive ? 1.5 : 1,
              borderType: isActive ? 'solid' : 'dashed',
            },
            label: {
              show: true,
              position: 'insideTop',
              distance: 4,
              color: isUp ? upColor : downColor,
              fontSize: isActive ? 11 : 10,
              fontWeight: isActive ? 700 : 600,
              backgroundColor: isDark ? 'rgba(15,23,42,0.75)' : 'rgba(255,255,255,0.86)',
              borderRadius: 4,
              padding: [2, 4],
            },
          },
          { xAxis: endSlot },
        ]
      })

      const activePulse = pulses.find((p) => p.event_id === activeEventId)
      const markPointData: any[] = []
      if (activePulse) {
        const endSlot = clampSlot(activePulse.t_end, activePulse.t_start)
        const endPt = byTime.get(endSlot)
        if (endPt) {
          const isUp = activePulse.direction === 'up'
          markPointData.push({
            coord: [endSlot, endPt.price],
            symbol: 'circle',
            symbolSize: 8,
            itemStyle: {
              color: isUp ? upColor : downColor,
              borderColor: isDark ? '#0f172a' : '#ffffff',
              borderWidth: 2,
            },
          })
        }
      }

      const series: any[] = [
        {
          name: '价格',
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: prices,
          showSymbol: false,
          smooth: false,
          lineStyle: { width: 1.7, color: lineColor },
          areaStyle: {
            color: {
              type: 'linear',
              x: 0,
              y: 0,
              x2: 0,
              y2: 1,
              colorStops: [
                { offset: 0, color: isDark ? 'rgba(96,165,250,0.20)' : 'rgba(37,99,235,0.14)' },
                { offset: 1, color: 'rgba(37,99,235,0.00)' },
              ],
            },
          },
          markLine: prevClose
            ? {
                silent: true,
                symbol: ['none', 'none'],
                lineStyle: { type: 'dashed', color: isDark ? '#475569' : '#94a3b8', width: 1 },
                label: { show: false },
                data: [{ yAxis: prevClose }],
              }
            : undefined,
          markArea: markAreaData.length ? { silent: false, data: markAreaData } : undefined,
          markPoint: markPointData.length ? { silent: true, data: markPointData } : undefined,
        },
      ]

      if (hasAvg) {
        series.push({
          name: '均价',
          type: 'line',
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: avgs,
          showSymbol: false,
          lineStyle: { width: 1.15, color: avgColor },
        })
      }

      series.push({
        name: '成交量',
        type: 'bar',
        xAxisIndex: 1,
        yAxisIndex: 2,
        data: vols,
        barMaxWidth: 4,
      })

      return {
        animation: false,
        tooltip: {
          trigger: 'axis',
          axisPointer: { type: 'cross', lineStyle: { color: textColor, type: 'dashed' } },
          backgroundColor: tooltipBg,
          borderColor: tooltipBorder,
          textStyle: { color: tooltipText, fontSize: 12 },
          formatter: (params: any) => {
            const list = Array.isArray(params) ? params : [params]
            const t = list[0]?.axisValue
            const pt = byTime.get(t)
            if (!pt) return `<div style="font-size:11px;color:${textColor}">${t} 暂无数据</div>`
            const pctStr = pt.pct_chg != null ? fmtPct(pt.pct_chg) : '—'
            const pctCol = (pt.pct_chg ?? 0) > 0 ? upColor : (pt.pct_chg ?? 0) < 0 ? downColor : tooltipText
            const hitPulse = pulses.find((p) => {
              const s = minuteToInt(p.t_base || p.t_start)
              const e = minuteToInt(p.t_end)
              const cur = minuteToInt(t)
              return cur >= s && cur <= e
            })
            const pulseLine = hitPulse
              ? `<div style="margin-top:4px;padding-top:4px;border-top:1px solid ${tooltipBorder};font-weight:600;color:${
                  hitPulse.direction === 'up' ? upColor : downColor
                }">${hitPulse.direction === 'up' ? '▲ 向上脉冲' : '▼ 向下脉冲'} ${hitPulse.t_start}–${hitPulse.t_end} (${fmtPct(
                  hitPulse.wave_pct
                )}) · ${hitPulse.confidence_level}</div>`
              : ''
            return [
              `<div style="font-weight:700;margin-bottom:3px">${data?.name || data?.symbol} · ${t}</div>`,
              `<div>现价：<b>${fmtNum(pt.price, decimals)}</b> <span style="color:${pctCol};font-weight:700">${pctStr}</span></div>`,
              pt.avg_price != null ? `<div>均价：${fmtNum(pt.avg_price, decimals)}</div>` : '',
              pt.amount != null && pt.amount > 0 ? `<div>分钟额：${fmtNum(pt.amount, 2)} 亿</div>` : '',
              pulseLine,
            ].join('')
          },
        },
        axisPointer: { link: [{ xAxisIndex: 'all' }] },
        grid: [
          { left: 54, right: 48, top: 14, height: '62%' },
          { left: 54, right: 48, top: '80%', height: '14%' },
        ],
        xAxis: [
          {
            type: 'category',
            gridIndex: 0,
            data: FULL_DAY_SLOTS,
            boundaryGap: false,
            axisLine: { lineStyle: { color: gridBorder } },
            axisTick: { show: false },
            axisLabel: {
              color: textColor,
              fontSize: 10,
              interval: (idx: number, val: string) =>
                idx === 0 || val === '10:30' || val === '11:30' || val === '14:00' || val === '15:00',
              formatter: (val: string) => (val === '11:30' ? '11:30/13:00' : val),
            },
            splitLine: {
              show: true,
              interval: (idx: number, val: string) => val === '10:30' || val === '11:30' || val === '14:00',
              lineStyle: { color: gridBorder, type: 'dashed' },
            },
          },
          {
            type: 'category',
            gridIndex: 1,
            data: FULL_DAY_SLOTS,
            boundaryGap: false,
            axisLine: { lineStyle: { color: gridBorder } },
            axisTick: { show: false },
            axisLabel: { show: false },
          },
        ],
        yAxis: [
          {
            type: 'value',
            gridIndex: 0,
            min: yMin,
            max: yMax,
            splitNumber: 4,
            axisLabel: {
              color: textColor,
              fontSize: 10,
              formatter: (v: number) => fmtNum(v, decimals),
            },
            splitLine: { lineStyle: { color: gridBorder } },
          },
          {
            type: 'value',
            gridIndex: 0,
            min: yMin,
            max: yMax,
            splitNumber: 4,
            position: 'right',
            axisLabel: {
              fontSize: 10,
              formatter: (v: number) => {
                if (!prevClose || prevClose <= 0) return ''
                const pct = ((v / prevClose) - 1) * 100
                return `${pct > 0 ? '+' : ''}${pct.toFixed(2)}%`
              },
              color: (val: string) => {
                const v = Number(val)
                if (!prevClose || !Number.isFinite(v)) return textColor
                if (v > prevClose + 1e-6) return upColor
                if (v < prevClose - 1e-6) return downColor
                return textColor
              },
            },
            splitLine: { show: false },
          },
          {
            type: 'value',
            gridIndex: 1,
            splitNumber: 2,
            axisLabel: { show: false },
            splitLine: { show: false },
          },
        ],
        series,
      }
    }

    // Small-level K-line (m5 / m15)
    const bars = data?.bars || []
    const stepMin = period === 'm15' ? 15 : 5
    const dates = bars.map((b) => b.date)
    const ohlc = bars.map((b) => [b.open, b.close, b.low, b.high])
    const vols = bars.map((b) => ({
      value: b.vol ?? 0,
      itemStyle: { color: b.close >= b.open ? 'rgba(239,68,68,0.65)' : 'rgba(16,185,129,0.65)' },
    }))

    const targetDate = pulseTradeDate || data?.trade_date
    const markAreaData: any[] = []
    for (const p of pulses) {
      const range = mapPulseToCandleRange(p, bars, targetDate, stepMin)
      if (!range) continue
      const isUp = p.direction === 'up'
      const isActive = p.event_id === activeEventId
      const rgb = isUp ? '239,68,68' : '16,185,129'
      markAreaData.push([
        {
          name: `${isUp ? '↑' : '↓'}${fmtPct(p.wave_pct, 2)}`,
          xAxis: range[0],
          itemStyle: {
            color: `rgba(${rgb}, ${isActive ? (isDark ? 0.28 : 0.20) : (isDark ? 0.13 : 0.09)})`,
            borderColor: `rgba(${rgb}, ${isActive ? 0.85 : 0.35})`,
            borderWidth: isActive ? 1.5 : 1,
            borderType: isActive ? 'solid' : 'dashed',
          },
          label: {
            show: true,
            position: 'insideTop',
            distance: 4,
            color: isUp ? upColor : downColor,
            fontSize: 10,
            fontWeight: 700,
            backgroundColor: isDark ? 'rgba(15,23,42,0.75)' : 'rgba(255,255,255,0.86)',
            borderRadius: 4,
            padding: [2, 4],
          },
        },
        { xAxis: range[1] },
      ])
    }

    return {
      animation: false,
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'cross', lineStyle: { color: textColor, type: 'dashed' } },
        backgroundColor: tooltipBg,
        borderColor: tooltipBorder,
        textStyle: { color: tooltipText, fontSize: 12 },
        formatter: (params: any) => {
          const list = Array.isArray(params) ? params : [params]
          const idx = list[0]?.dataIndex
          const b = bars[idx]
          if (!b) return ''
          const chg = b.open > 0 ? ((b.close / b.open) - 1) * 100 : 0
          const col = chg >= 0 ? upColor : downColor
          return [
            `<div style="font-weight:700;margin-bottom:3px">${data?.name || data?.symbol} · ${b.date}</div>`,
            `<div>开：${fmtNum(b.open, decimals)} &nbsp; 收：<b style="color:${col}">${fmtNum(b.close, decimals)}</b> (${fmtPct(chg)})</div>`,
            `<div>高：${fmtNum(b.high, decimals)} &nbsp; 低：${fmtNum(b.low, decimals)}</div>`,
          ].join('')
        },
      },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      dataZoom: [
        { type: 'inside', xAxisIndex: [0, 1], start: Math.max(0, 100 - Math.round((48 / Math.max(bars.length, 1)) * 100)), end: 100 },
      ],
      grid: [
        { left: 54, right: 16, top: 14, height: '62%' },
        { left: 54, right: 16, top: '80%', height: '14%' },
      ],
      xAxis: [
        {
          type: 'category',
          gridIndex: 0,
          data: dates,
          axisLine: { lineStyle: { color: gridBorder } },
          axisLabel: {
            color: textColor,
            fontSize: 10,
            formatter: (v: string) => (v.length >= 16 ? v.slice(5, 16) : v),
          },
        },
        {
          type: 'category',
          gridIndex: 1,
          data: dates,
          axisLine: { lineStyle: { color: gridBorder } },
          axisTick: { show: false },
          axisLabel: { show: false },
        },
      ],
      yAxis: [
        {
          type: 'value',
          gridIndex: 0,
          scale: true,
          splitNumber: 4,
          axisLabel: { color: textColor, fontSize: 10, formatter: (v: number) => fmtNum(v, decimals) },
          splitLine: { lineStyle: { color: gridBorder } },
        },
        {
          type: 'value',
          gridIndex: 1,
          splitNumber: 2,
          axisLabel: { show: false },
          splitLine: { show: false },
        },
      ],
      series: [
        {
          name: 'K线',
          type: 'candlestick',
          xAxisIndex: 0,
          yAxisIndex: 0,
          data: ohlc,
          itemStyle: {
            color: upColor,
            color0: downColor,
            borderColor: upColor,
            borderColor0: downColor,
          },
          markArea: markAreaData.length ? { silent: false, data: markAreaData } : undefined,
        },
        {
          name: '成交量',
          type: 'bar',
          xAxisIndex: 1,
          yAxisIndex: 1,
          data: vols,
          barMaxWidth: 6,
        },
      ],
    }
  }, [data, period, pulses, activeEventId, pulseTradeDate, isDark])

  const hasData = period === 'min' ? (data?.points?.length || 0) > 0 : (data?.bars?.length || 0) > 0

  const handlePointClick = (params: any) => {
    if (!onSelectEvent || !pulses.length) return
    const val = String(params?.name || params?.axisValue || '')
    const hhmm = val.length >= 16 ? val.slice(11, 16) : val
    const cur = minuteToInt(hhmm)
    if (cur < 0) return
    const hit = pulses.find((p) => {
      const s = minuteToInt(p.t_base || p.t_start)
      const e = minuteToInt(p.t_end)
      return cur >= s && cur <= e
    })
    if (hit) onSelectEvent(hit.event_id)
  }

  if (loading && !hasData) {
    return (
      <div
        className="w-full rounded-lg bg-[var(--bg-subtle)]/60 flex items-center justify-center text-xs text-[var(--text-muted)]"
        style={{ height }}
      >
        正在加载{period === 'min' ? '分时' : period === 'm5' ? '5分钟K线' : '15分钟K线'}行情…
      </div>
    )
  }

  if (!hasData) {
    return (
      <div
        className="w-full rounded-lg bg-[var(--bg-subtle)]/60 flex items-center justify-center text-xs text-[var(--text-muted)]"
        style={{ height }}
      >
        暂无该标的分时/K线数据（盘前或网络波动时可点击刷新）
      </div>
    )
  }

  return <EChart option={option} height={height} onPointClick={handlePointClick} />
}
