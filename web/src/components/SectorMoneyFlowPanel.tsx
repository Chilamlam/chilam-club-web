import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  ArrowLeftRight,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Filter,
  Layers,
  RefreshCw,
  Search,
  TrendingDown,
  TrendingUp,
} from 'lucide-react'
import { apiGet } from '../lib/api'
import { fmtPct, pctColorClass } from '../lib/format'
import { EChart } from './EChart'
import { useApp } from '../context/AppContext'

interface MoneyFlowItem {
  code: string
  name: string
  em_name: string
  content_type: string
  net_yi: number
  net_rate: number | null
  elg_yi: number | null
  lg_yi: number | null
  pct_chg: number | null
  lead_stock: string
  lead_code: string
  days_covered?: number
  inflow_days?: number
}

interface MoneyFlowPayload {
  ok: boolean
  scope: 'curated' | 'concept' | 'industry'
  days: 1 | 3 | 5 | 10
  trade_date: string
  date_range: string
  dates_used: string[]
  available_dates: string[]
  is_live: boolean
  updated_at: string
  source_label: string
  summary: {
    total: number
    inflow_count: number
    outflow_count: number
    is_sample?: boolean
    top_inflow: MoneyFlowItem[]
    top_outflow: MoneyFlowItem[]
  }
  items: MoneyFlowItem[]
}

const SCOPE_OPTIONS = [
  ['curated', '核心 34 概念'],
  ['concept', '全市场概念 Top/Bottom'],
  ['industry', '全市场行业 Top/Bottom'],
] as const

const DAYS_OPTIONS = [
  [1, '单日'],
  [3, '近 3 日'],
  [5, '近 5 日'],
  [10, '近 10 日'],
] as const

function fmtFlowYi(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '—'
  const rounded = Math.round(v * 100) / 100
  return rounded > 0 ? `+${rounded.toFixed(2)}` : rounded.toFixed(2)
}

function fmtBarLabel(v: number): string {
  const rounded = Math.round(v * 100) / 100
  return String(rounded)
}

export function SectorMoneyFlowPanel({
  onSelectBoard,
}: {
  onSelectBoard: (bkCode: string, boardName: string) => void
}) {
  const { theme, openStock } = useApp()
  const navigate = useNavigate()
  const [urlParams] = useSearchParams()
  const initQ = (urlParams.get('q') || '').trim()
  const initScopeParam = urlParams.get('scope')
  const initScope: 'curated' | 'concept' | 'industry' =
    initScopeParam === 'industry' || initScopeParam === 'concept' || initScopeParam === 'curated'
      ? initScopeParam
      : initQ
      ? 'concept'
      : 'curated'
  const [scope, setScope] = useState<'curated' | 'concept' | 'industry'>(initScope)
  const [days, setDays] = useState<1 | 3 | 5 | 10>(1)
  const [selectedDate, setSelectedDate] = useState<string>('latest')
  const [searchText, setSearchText] = useState(initQ)
  const [serverQuery, setServerQuery] = useState(initScope !== 'curated' ? initQ : '')
  const [data, setData] = useState<MoneyFlowPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    const qParam = (urlParams.get('q') || '').trim()
    const sParam = urlParams.get('scope')
    if (sParam === 'industry' || sParam === 'concept' || sParam === 'curated') {
      setScope(sParam)
    } else if (qParam) {
      setScope('concept')
    }
    if (qParam) {
      setSearchText(qParam)
      setServerQuery(qParam)
    }
  }, [urlParams])

  useEffect(() => {
    if (scope === 'curated') {
      if (serverQuery) setServerQuery('')
      return
    }
    const timer = window.setTimeout(() => {
      setServerQuery(searchText.trim())
    }, 240)
    return () => window.clearTimeout(timer)
  }, [searchText, scope, serverQuery])

  const loadData = useCallback(
    (force = false) => {
      setLoading(true)
      setError('')
      const qs = new URLSearchParams()
      qs.set('scope', scope)
      qs.set('days', String(days))
      if (selectedDate && selectedDate !== 'latest') qs.set('date', selectedDate)
      if (scope !== 'curated' && serverQuery) qs.set('q', serverQuery)
      if (force) qs.set('refresh', '1')
      apiGet<MoneyFlowPayload>(`/api/v2/market/sector-moneyflow?${qs.toString()}`)
        .then((res) => {
          setData(res)
          if (!res?.ok && !serverQuery) {
            setError('暂未获取到该交易日的主力资金数据，请切换其他日期或稍后重试。')
          }
        })
        .catch((ex: any) => {
          setError(ex?.message || '板块资金流向加载失败')
        })
        .finally(() => setLoading(false))
    },
    [scope, days, selectedDate, serverQuery]
  )

  useEffect(() => {
    loadData(false)
  }, [loadData])

  const availableDates = data?.available_dates || []
  const activeDateStr = selectedDate === 'latest' ? data?.trade_date || availableDates[0] || '' : selectedDate
  const dateIdx = availableDates.indexOf(activeDateStr)
  const canPrevDate = dateIdx >= 0 && dateIdx < availableDates.length - 1
  const canNextDate = dateIdx > 0

  const filteredItems = useMemo(() => {
    const raw = data?.items || []
    const q = searchText.trim().toLowerCase()
    if (!q) return raw
    return raw.filter(
      (r) =>
        r.name.toLowerCase().includes(q) ||
        r.em_name.toLowerCase().includes(q) ||
        r.code.toLowerCase().includes(q) ||
        (r.lead_stock || '').toLowerCase().includes(q)
    )
  }, [data, searchText])

  const chartHeight = useMemo(() => Math.max(360, filteredItems.length * 30 + 64), [filteredItems.length])

  const chartOption = useMemo(() => {
    if (!filteredItems.length) return null
    const isDark = theme === 'dark'
    const labelColor = isDark ? '#cbd5e1' : '#334155'
    const splitColor = isDark ? 'rgba(148,163,184,0.12)' : 'rgba(148,163,184,0.18)'
    const axisLabelColor = isDark ? '#94a3b8' : '#64748b'
    const upColor = '#c93b44'
    const downColor = '#3d8c6e'

    const vals = filteredItems.map((r) => r.net_yi)
    const rawMax = Math.max(0, ...vals)
    const rawMin = Math.min(0, ...vals)
    const span = Math.max(rawMax - rawMin, 10)
    // Ensure generous space on both sides of zero so labels beside 0 never clip
    const xMax = Math.ceil((Math.max(rawMax, span * 0.18) * 1.15) / 5) * 5
    const xMin = -Math.ceil((Math.max(Math.abs(rawMin), span * 0.18) * 1.15) / 5) * 5

    return {
      animation: false,
      grid: { left: 108, right: 28, top: 14, bottom: 32 },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow', shadowStyle: { color: isDark ? 'rgba(255,255,255,0.04)' : 'rgba(15,23,42,0.04)' } },
        formatter: (params: any) => {
          const p = Array.isArray(params) ? params[0] : params
          const item: MoneyFlowItem | undefined = filteredItems[p?.dataIndex]
          if (!item) return ''
          const color = item.net_yi >= 0 ? upColor : downColor
          return [
            `<div style="font-weight:700;margin-bottom:4px;">${item.name} <span style="opacity:.65;font-weight:400;font-size:11px;">${item.code}</span></div>`,
            `<div>主力净流入：<b style="color:${color}">${fmtFlowYi(item.net_yi)} 亿</b>${item.net_rate !== null ? `（占比 ${fmtPct(item.net_rate)}）` : ''}</div>`,
            item.elg_yi !== null ? `<div>超大单 / 大单：${fmtFlowYi(item.elg_yi)} 亿 / ${fmtFlowYi(item.lg_yi)} 亿</div>` : '',
            item.pct_chg !== null ? `<div>当日涨跌：<b>${fmtPct(item.pct_chg)}</b></div>` : '',
            item.lead_stock ? `<div>领涨股：${item.lead_stock}</div>` : '',
            days > 1 && item.days_covered ? `<div>统计区间：${item.days_covered} 个交易日（其中 ${item.inflow_days ?? 0} 日净流入）</div>` : '',
            `<div style="opacity:.6;font-size:11px;margin-top:4px;">点击柱条查看成分股明细</div>`,
          ]
            .filter(Boolean)
            .join('')
        },
      },
      xAxis: {
        type: 'value',
        min: xMin,
        max: xMax,
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: axisLabelColor, fontSize: 11 },
        splitLine: { lineStyle: { color: splitColor, type: 'dashed' } },
      },
      yAxis: {
        type: 'category',
        inverse: true,
        data: filteredItems.map((r) => r.name),
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: labelColor, fontSize: 12, fontWeight: 500, margin: 12 },
      },
      series: [
        {
          name: '主力净流入(亿)',
          type: 'bar',
          barWidth: 14,
          data: filteredItems.map((r) => {
            const isPos = r.net_yi >= 0
            return {
              value: r.net_yi,
              itemStyle: {
                color: isPos ? upColor : downColor,
                borderRadius: isPos ? [0, 7, 7, 0] : [7, 0, 0, 7],
              },
              label: {
                show: true,
                position: isPos ? 'left' : 'right',
                distance: 8,
                formatter: fmtBarLabel(r.net_yi),
                color: isPos ? upColor : downColor,
                fontSize: 12,
                fontWeight: 600,
              },
            }
          }),
          markLine: {
            silent: true,
            symbol: 'none',
            lineStyle: { color: isDark ? 'rgba(148,163,184,0.35)' : 'rgba(100,116,139,0.3)', width: 1, type: 'solid' },
            label: { show: false },
            data: [{ xAxis: 0 }],
          },
        },
      ],
    }
  }, [filteredItems, theme, days])

  const handleBarClick = useCallback(
    (params: any) => {
      const item = filteredItems[params?.dataIndex]
      if (item) onSelectBoard(item.code, item.name)
    },
    [filteredItems, onSelectBoard]
  )

  const chartTitle =
    scope === 'curated'
      ? '各概念资金流向'
      : scope === 'concept'
        ? '全市场概念资金流向（Top 20 流入 / 流出）'
        : '全市场行业资金流向（Top 20 流入 / 流出）'

  return (
    <div className="space-y-4">
      {/* Filter & Date Toolbar */}
      <div className="card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {SCOPE_OPTIONS.map(([sk, label]) => (
              <button
                key={sk}
                type="button"
                onClick={() => setScope(sk)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  scope === sk
                    ? 'bg-[var(--accent)] text-white shadow-xs'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-subtle)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex items-center gap-0.5 p-0.5 rounded-lg bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-xs">
              {DAYS_OPTIONS.map(([dVal, dLabel]) => (
                <button
                  key={dVal}
                  type="button"
                  onClick={() => setDays(dVal)}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer ${
                    days === dVal ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {dLabel}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => loadData(true)}
              disabled={loading}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-semibold hover:border-[var(--accent)] cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> 刷新
            </button>
          </div>
        </div>

        {/* Historical Date Stepper + Search */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-2 border-t border-[var(--border-subtle)]">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            <Calendar className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            <span className="text-[var(--text-muted)]">交易日：</span>
            <button
              type="button"
              disabled={!canPrevDate || loading}
              onClick={() => canPrevDate && setSelectedDate(availableDates[dateIdx + 1])}
              className="inline-flex items-center gap-0.5 px-2 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)] hover:border-[var(--accent)] disabled:opacity-40 cursor-pointer"
              title="查看前一交易日"
            >
              <ChevronLeft className="w-3.5 h-3.5" /> 前一日
            </button>
            <select
              value={activeDateStr}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="px-2.5 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-mono font-semibold outline-none focus:border-[var(--accent)]"
            >
              {availableDates.map((d, i) => (
                <option key={d} value={d}>
                  {d}
                  {i === 0 ? '（最新）' : ''}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!canNextDate || loading}
              onClick={() => canNextDate && setSelectedDate(availableDates[dateIdx - 1])}
              className="inline-flex items-center gap-0.5 px-2 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)] hover:border-[var(--accent)] disabled:opacity-40 cursor-pointer"
              title="查看后一交易日"
            >
              后一日 <ChevronRight className="w-3.5 h-3.5" />
            </button>
            {selectedDate !== 'latest' && availableDates[0] && selectedDate !== availableDates[0] && (
              <button
                type="button"
                onClick={() => setSelectedDate('latest')}
                className="px-2 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] font-semibold cursor-pointer"
              >
                回到最新
              </button>
            )}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[var(--text-faint)] absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              placeholder="筛选概念 / 行业 / 领涨股…"
              className="pl-8 pr-3 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)] text-xs w-48 outline-none focus:border-[var(--accent)]"
            />
          </div>
        </div>

        {/* Data Provenance Line */}
        {data && (
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
            <div className="flex items-center gap-2 flex-wrap">
              {data.is_live ? (
                <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 font-semibold">
                  ● 盘中实时
                </span>
              ) : (
                <span className="px-1.5 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-secondary)] font-semibold">
                  官方收盘归档
                </span>
              )}
              <span>统计区间：<strong className="text-[var(--text-primary)]">{data.date_range}</strong></span>
              <span>· {data.source_label}</span>
            </div>
            {data.updated_at && <span className="font-mono text-[var(--text-faint)]">更新：{data.updated_at}</span>}
          </div>
        )}
      </div>

      {/* Summary KPI Strip */}
      {data?.summary && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 tabular-nums">
          <div className="card p-3.5">
            <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
              <TrendingUp className="w-3.5 h-3.5 text-up" />
              <span>净流入前 3（亿）</span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(data.summary.top_inflow || []).map((r) => (
                <button
                  key={r.code}
                  type="button"
                  onClick={() => onSelectBoard(r.code, r.name)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--up-soft)] text-up text-xs font-semibold hover:opacity-85 cursor-pointer"
                >
                  <span>{r.name}</span>
                  <span>{fmtFlowYi(r.net_yi)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="card p-3.5">
            <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
              <TrendingDown className="w-3.5 h-3.5 text-down" />
              <span>净流出前 3（亿）</span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(data.summary.top_outflow || []).map((r) => (
                <button
                  key={r.code}
                  type="button"
                  onClick={() => onSelectBoard(r.code, r.name)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--down-soft)] text-down text-xs font-semibold hover:opacity-85 cursor-pointer"
                >
                  <span>{r.name}</span>
                  <span>{fmtFlowYi(r.net_yi)}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="card p-3.5">
            <div className="flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
              <ArrowLeftRight className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>板块资金广度</span>
            </div>
            <div className="mt-2 flex items-baseline gap-3 text-sm font-bold">
              {data.summary.is_sample ? (
                <>
                  <span className="text-up">流入榜 Top 20</span>
                  <span className="text-[var(--text-faint)]">/</span>
                  <span className="text-down">流出榜 Top 20</span>
                  <span className="text-xs font-normal text-[var(--text-muted)] ml-auto">全市场 {data.summary.total} 个</span>
                </>
              ) : (
                <>
                  <span className="text-up">净流入 {data.summary.inflow_count}</span>
                  <span className="text-[var(--text-faint)]">/</span>
                  <span className="text-down">净流出 {data.summary.outflow_count}</span>
                  <span className="text-xs font-normal text-[var(--text-muted)] ml-auto">共 {data.summary.total} 个板块</span>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {error && <div className="card p-4 text-xs text-up bg-[var(--up-soft)]">{error}</div>}

      {/* Main Diverging Horizontal Bar Chart (Reference Style) */}
      <div className="card p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <div className="flex items-baseline gap-2">
            <h2 className="text-base sm:text-lg font-bold tracking-tight">{chartTitle}</h2>
            <span className="text-xs text-[var(--text-muted)]">(单位: 亿)</span>
          </div>
          <div className="flex items-center gap-4 text-xs font-semibold">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-sm bg-[#c93b44] inline-block" /> 净流入
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-sm bg-[#3d8c6e] inline-block" /> 净流出
            </span>
          </div>
        </div>

        {loading && !chartOption ? (
          <div className="h-[460px] rounded-xl bg-[var(--bg-subtle)] animate-pulse" />
        ) : chartOption ? (
          <div className={loading ? 'opacity-60 transition-opacity' : ''}>
            <EChart option={chartOption} height={chartHeight} onPointClick={handleBarClick} />
          </div>
        ) : (
          <div className="py-12 text-center text-xs text-[var(--text-muted)]">暂无匹配的板块资金流向记录。</div>
        )}
      </div>

      {/* Precision Detail Table */}
      {filteredItems.length > 0 && (
        <div className="card p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-bold text-sm">板块资金明细表（点击任意行或上方柱条钻取成分股）</h3>
            <span className="text-[11px] text-[var(--text-muted)]">显示 {filteredItems.length} 项 · 按主力净流入排序</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs tabular-nums">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                  <th className="py-2 pr-2">板块 / 东财代码</th>
                  <th className="py-2 pr-2 text-right">主力净流入(亿)</th>
                  <th className="py-2 pr-2 text-right">主力净占比</th>
                  <th className="py-2 pr-2 text-right">超大单(亿)</th>
                  <th className="py-2 pr-2 text-right">大单(亿)</th>
                  <th className="py-2 pr-2 text-right">当日涨跌</th>
                  <th className="py-2 pr-2">领涨股</th>
                  <th className="py-2 text-right">成分股</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {filteredItems.map((r) => (
                  <tr
                    key={r.code}
                    onClick={() => onSelectBoard(r.code, r.name)}
                    className="hover:bg-[var(--bg-subtle)] cursor-pointer transition-colors"
                  >
                    <td className="py-2 pr-2">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-[var(--text-primary)]">{r.name}</span>
                        {r.em_name && r.em_name !== r.name && (
                          <span className="text-[10px] text-[var(--text-faint)]">({r.em_name})</span>
                        )}
                        <span className="text-[10px] font-mono text-[var(--text-faint)]">{r.code}</span>
                      </div>
                    </td>
                    <td className={`py-2 pr-2 text-right font-bold ${r.net_yi >= 0 ? 'text-up' : 'text-down'}`}>
                      {fmtFlowYi(r.net_yi)}
                    </td>
                    <td className={`py-2 pr-2 text-right ${pctColorClass(r.net_rate)}`}>{fmtPct(r.net_rate)}</td>
                    <td className={`py-2 pr-2 text-right ${(r.elg_yi ?? 0) >= 0 ? 'text-up' : 'text-down'}`}>
                      {fmtFlowYi(r.elg_yi)}
                    </td>
                    <td className={`py-2 pr-2 text-right ${(r.lg_yi ?? 0) >= 0 ? 'text-up' : 'text-down'}`}>
                      {fmtFlowYi(r.lg_yi)}
                    </td>
                    <td className={`py-2 pr-2 text-right font-semibold ${pctColorClass(r.pct_chg)}`}>{fmtPct(r.pct_chg)}</td>
                    <td className="py-2 pr-2 text-[var(--text-secondary)]">
                      {r.lead_stock ? (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            openStock(r.lead_code || r.lead_stock)
                          }}
                          title="点击查看领涨股研究抽屉"
                          className="hover:text-[var(--accent)] hover:underline font-medium cursor-pointer"
                        >
                          {r.lead_stock}
                        </button>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td className="py-2 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            const targetName = r.em_name || r.name
                            navigate(`/stocks?tab=screener&concept=${encodeURIComponent(targetName)}`)
                          }}
                          title="带入条件选股器继续叠加条件筛选"
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--border-subtle)] hover:border-[var(--accent)] hover:text-[var(--accent)] text-[var(--text-secondary)] font-medium cursor-pointer"
                        >
                          <Filter className="w-3 h-3" /> 选股
                        </button>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] font-semibold">
                          <Layers className="w-3 h-3" /> 钻取
                        </span>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
