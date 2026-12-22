import { useMemo, useState } from 'react'
import type { EChartsCoreOption } from 'echarts/core'
import { EChart } from './EChart'
import { useApp } from '../context/AppContext'
import { fmtNum, fmtPct, fmtYi, pctColorClass } from '../lib/format'

export interface MultiStockSeriesItem {
  symbol: string
  name: string
  tag?: string
  subTag?: string
  price?: number | null
  pct_chg?: number | null
  prev_close?: number | null
  amount_yi?: number | null
  turnover?: number | null
  points?: Array<{
    t: string
    price: number
    pct_chg?: number | null
  }>
}

interface MultiStockIntradayChartProps {
  items: MultiStockSeriesItem[]
  loading?: boolean
  height?: number
  emptyHint?: string
  onRemove?: (symbol: string) => void
}

const LINE_COLORS = ['#ef4444', '#3b82f6', '#f59e0b', '#10b981', '#a855f7', '#ec4899']

function buildTradingMinutes(): string[] {
  const slots: string[] = []
  const push = (start: number, end: number) => {
    for (let m = start; m <= end; m++) {
      const hh = String(Math.floor(m / 60)).padStart(2, '0')
      const mm = String(m % 60).padStart(2, '0')
      slots.push(`${hh}:${mm}`)
    }
  }
  push(9 * 60 + 30, 11 * 60 + 30)
  push(13 * 60, 15 * 60)
  return slots
}

const FULL_DAY_SLOTS = buildTradingMinutes()

export function MultiStockIntradayChart({
  items,
  loading = false,
  height = 268,
  emptyHint = '暂未选择叠加对比个股',
  onRemove,
}: MultiStockIntradayChartProps) {
  const { theme, openStock } = useApp()
  const isDark = theme === 'dark'
  const [hiddenCodes, setHiddenCodes] = useState<Set<string>>(new Set())

  const toggleHidden = (code: string) => {
    setHiddenCodes((prev) => {
      const next = new Set(prev)
      if (next.has(code)) next.delete(code)
      else next.add(code)
      return next
    })
  }

  const normalized = useMemo(() => {
    let minPct = 0
    let maxPct = 0
    const seriesData = items.map((it, idx) => {
      const color = LINE_COLORS[idx % LINE_COLORS.length]
      const byTime = new Map((it.points || []).map((p) => [p.t, p]))
      const prevClose = it.prev_close && it.prev_close > 0 ? it.prev_close : null
      const pcts: Array<number | null> = []
      let latestPct: number | null = it.pct_chg ?? null
      let latestPrice: number | null = it.price ?? null

      for (const slot of FULL_DAY_SLOTS) {
        const pt = byTime.get(slot)
        if (pt && pt.price != null) {
          let pctVal: number | null = null
          if (pt.pct_chg != null && Number.isFinite(pt.pct_chg)) {
            pctVal = Number(pt.pct_chg.toFixed(2))
          } else if (prevClose) {
            pctVal = Number((((pt.price / prevClose) - 1) * 100).toFixed(2))
          }
          pcts.push(pctVal)
          if (pctVal != null && !hiddenCodes.has(it.symbol)) {
            if (pctVal < minPct) minPct = pctVal
            if (pctVal > maxPct) maxPct = pctVal
          }
          latestPct = pctVal
          latestPrice = pt.price
        } else {
          pcts.push(null)
        }
      }
      return {
        ...it,
        color,
        pcts,
        latestPct,
        latestPrice,
      }
    })

    const bound = Math.max(Math.abs(minPct), Math.abs(maxPct), 3.0)
    const yBound = bound > 10.5 ? Math.min(31, Math.ceil(bound * 1.08)) : Math.min(11, Math.max(4, Math.ceil(bound * 1.12)))
    return { seriesData, yMin: -yBound, yMax: yBound }
  }, [items, hiddenCodes])

  const option = useMemo<EChartsCoreOption>(() => {
    const textColor = isDark ? '#94a3b8' : '#64748b'
    const gridBorder = isDark ? 'rgba(148,163,184,0.12)' : 'rgba(15,23,42,0.08)'
    const tooltipBg = isDark ? 'rgba(15,23,42,0.94)' : 'rgba(255,255,255,0.96)'
    const tooltipBorder = isDark ? 'rgba(148,163,184,0.22)' : 'rgba(15,23,42,0.12)'
    const tooltipText = isDark ? '#e2e8f0' : '#0f172a'

    const series = normalized.seriesData
      .filter((s) => !hiddenCodes.has(s.symbol))
      .map((s, idx) => ({
        name: s.name || s.symbol,
        type: 'line',
        data: s.pcts,
        showSymbol: false,
        smooth: false,
        connectNulls: true,
        lineStyle: { width: 2, color: s.color },
        itemStyle: { color: s.color },
        emphasis: { focus: 'series', lineStyle: { width: 2.8 } },
        markLine:
          idx === 0
            ? {
                silent: true,
                symbol: 'none',
                lineStyle: {
                  type: 'dashed',
                  color: isDark ? 'rgba(148,163,184,0.38)' : 'rgba(15,23,42,0.25)',
                  width: 1,
                },
                label: { show: false },
                data: [{ yAxis: 0 }],
              }
            : undefined,
      }))

    return {
      animation: false,
      grid: { left: 46, right: 16, top: 14, bottom: 26 },
      tooltip: {
        trigger: 'axis',
        backgroundColor: tooltipBg,
        borderColor: tooltipBorder,
        textStyle: { color: tooltipText, fontSize: 12 },
        axisPointer: {
          type: 'cross',
          lineStyle: { color: isDark ? 'rgba(148,163,184,0.35)' : 'rgba(15,23,42,0.25)', width: 1 },
        },
        formatter: (params: any) => {
          const arr = Array.isArray(params) ? params : []
          if (!arr.length) return ''
          const time = arr[0].axisValue
          const rows = arr
            .filter((p: any) => p.value != null)
            .sort((a: any, b: any) => Number(b.value) - Number(a.value))
            .map(
              (p: any) =>
                `<div style="display:flex;align-items:center;justify-content:space-between;gap:14px;">` +
                `<span><span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${p.color};margin-right:6px;"></span>${p.seriesName}</span>` +
                `<strong style="color:${Number(p.value) >= 0 ? '#ef4444' : '#10b981'}">${Number(p.value) > 0 ? '+' : ''}${Number(p.value).toFixed(2)}%</strong>` +
                `</div>`
            )
          return `<div style="font-family:monospace;font-size:11px;margin-bottom:4px;opacity:0.75">${time}</div>${rows.join('')}`
        },
      },
      xAxis: {
        type: 'category',
        data: FULL_DAY_SLOTS,
        boundaryGap: false,
        axisLine: { lineStyle: { color: gridBorder } },
        axisTick: { show: false },
        axisLabel: {
          color: textColor,
          fontSize: 10,
          interval: 0,
          formatter: (v: string) =>
            v === '09:30' || v === '10:30' || v === '11:30' || v === '14:00' || v === '15:00' ? v : '',
        },
      },
      yAxis: {
        type: 'value',
        min: normalized.yMin,
        max: normalized.yMax,
        splitNumber: 4,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: gridBorder } },
        axisLabel: {
          color: textColor,
          fontSize: 10,
          formatter: (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(0)}%`,
        },
      },
      series,
    }
  }, [normalized, hiddenCodes, isDark])

  const sortedBoard = useMemo(() => {
    return [...normalized.seriesData].sort((a, b) => (b.latestPct ?? -999) - (a.latestPct ?? -999))
  }, [normalized.seriesData])

  const leaderPct = sortedBoard.length > 0 ? sortedBoard[0].latestPct : null

  if (!items.length && !loading) {
    return (
      <div className="py-12 text-center text-xs text-[var(--text-muted)] border border-dashed border-[var(--border-subtle)] rounded-xl">
        {emptyHint}
      </div>
    )
  }

  return (
    <div className="space-y-2.5">
      {/* Relative percentage overlay chart */}
      <div className="relative rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] overflow-hidden">
        {loading && (
          <div className="absolute inset-0 z-10 bg-[var(--bg-surface)]/70 backdrop-blur-[1px] flex items-center justify-center text-xs text-[var(--text-muted)]">
            正在并发拉取多股分时曲线…
          </div>
        )}
        <EChart option={option} height={height} />
      </div>

      {/* Live Race Leaderboard & Interactive Legend */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 tabular-nums">
        {sortedBoard.map((s, idx) => {
          const isHidden = hiddenCodes.has(s.symbol)
          const spread =
            idx > 0 && leaderPct != null && s.latestPct != null
              ? Number((s.latestPct - leaderPct).toFixed(2))
              : null
          return (
            <div
              key={s.symbol}
              className={`p-2 rounded-xl border transition-all text-xs flex flex-col justify-between gap-1 ${
                isHidden
                  ? 'opacity-45 bg-[var(--bg-subtle)] border-[var(--border-subtle)]'
                  : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
              }`}
            >
              <div className="flex items-start justify-between gap-1">
                <button
                  onClick={() => toggleHidden(s.symbol)}
                  className="inline-flex items-center gap-1.5 min-w-0 text-left"
                  title="点击显示/隐藏该曲线"
                >
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: s.color }}
                  />
                  <span className="font-bold text-[var(--text-primary)] truncate">{s.name}</span>
                </button>
                <div className="flex items-center gap-1 shrink-0">
                  {s.tag && (
                    <span className="text-[10px] px-1.5 py-0.2 rounded bg-[var(--bg-muted)] text-[var(--text-secondary)] font-semibold">
                      {s.tag}
                    </span>
                  )}
                  {onRemove && (
                    <button
                      onClick={() => onRemove(s.symbol)}
                      className="text-[var(--text-faint)] hover:text-up text-xs leading-none px-0.5"
                      title="移出同屏"
                    >
                      ×
                    </button>
                  )}
                </div>
              </div>

              <div className="flex items-baseline justify-between gap-1">
                <button
                  onClick={() => openStock(s.symbol)}
                  className="text-[11px] font-mono text-[var(--text-muted)] hover:text-[var(--accent)] hover:underline"
                >
                  {fmtNum(s.latestPrice, 2)}
                </button>
                <span className={`font-bold text-sm ${pctColorClass(s.latestPct)}`}>
                  {fmtPct(s.latestPct)}
                </span>
              </div>

              <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)]">
                <span className="truncate">{s.subTag || (s.amount_yi != null ? fmtYi(s.amount_yi, 1) : s.symbol)}</span>
                {idx === 0 ? (
                  <span className="text-up font-bold">领跑</span>
                ) : spread != null ? (
                  <span>差 {fmtPct(spread, 1)}</span>
                ) : null}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
