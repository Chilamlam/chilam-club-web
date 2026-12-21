import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  ShieldAlert,
  SlidersHorizontal,
} from 'lucide-react'
import { apiGet, apiSend } from '../lib/api'
import { fmtNum, fmtPct, pctColorClass } from '../lib/format'
import { useAutoRefresh } from '../lib/useAutoRefresh'
import { useApp } from '../context/AppContext'
import { EChart } from './EChart'

function lsiBarColor(score: number): string {
  if (score >= 75) return 'bg-red-500'
  if (score >= 55) return 'bg-amber-500'
  if (score >= 30) return 'bg-sky-500'
  return 'bg-emerald-500'
}

interface Props {
  mode?: 'compact' | 'full'
}

const INDEX_OPTIONS = [
  { code: '000300.SH', label: '沪深300' },
  { code: '000905.SH', label: '中证500' },
  { code: '000852.SH', label: '中证1000' },
  { code: '000016.SH', label: '上证50' },
]

function levelBadgeClass(level: string): string {
  switch (level) {
    case 'extreme':
    case 'danger':
      return 'bg-red-500/15 text-red-600 dark:text-red-400 border-red-500/30'
    case 'strong_inflow':
    case 'guard':
      return 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border-emerald-500/30'
    case 'stress':
    case 'watch':
    case 'warning':
    case 'elevated':
      return 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
    case 'outflow':
      return 'bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/30'
    default:
      return 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)]'
  }
}

export function InstitutionRadarPanel({ mode = 'compact' }: Props) {
  const { openStock } = useApp()
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [expanded, setExpanded] = useState(mode === 'full')

  // Rebalance calculator state (used in full mode)
  const [rebalIndex, setRebalIndex] = useState('000300.SH')
  const [rebalData, setRebalData] = useState<any>(null)
  const [rebalLoading, setRebalLoading] = useState(false)
  const [customText, setCustomText] = useState('')
  const [defaultPassiveYi, setDefaultPassiveYi] = useState('12')

  const loadRadar = (force = false, silent = false) => {
    if (!silent) setLoading(true)
    apiGet(`/api/v2/radar/institution${force ? '?refresh=1' : ''}`)
      .then((res) => {
        setData(res)
        if (!silent && mode === 'compact' && res?.overall?.level && res.overall.level !== 'normal') {
          setExpanded(true)
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!silent) setLoading(false)
      })
  }

  const loadRebalanceTail = (idxCode: string) => {
    setRebalLoading(true)
    apiGet(`/api/v2/toolbox/rebalance-impact?index=${encodeURIComponent(idxCode)}`)
      .then(setRebalData)
      .catch(() => {})
      .finally(() => setRebalLoading(false))
  }

  const runCustomRebalance = async () => {
    const lines = customText
      .split(/[\n,;，；]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (!lines.length) {
      loadRebalanceTail(rebalIndex)
      return
    }
    const defYi = Number(defaultPassiveYi) || 12
    const items = lines.map((line) => {
      const parts = line.split(/[\s:：=]+/).filter(Boolean)
      const code = parts[0]
      const amt = parts[1] ? Number(parts[1]) : defYi
      const dir = parts[2]?.toLowerCase() === 'in' ? 'in' : 'out'
      return { code, passive_yi: Number.isFinite(amt) && amt > 0 ? amt : defYi, direction: dir }
    })
    setRebalLoading(true)
    try {
      const res = await apiSend('/api/v2/toolbox/rebalance-impact', 'POST', {
        items,
        index_code: rebalIndex,
        default_passive_yi: defYi,
      })
      setRebalData(res)
    } finally {
      setRebalLoading(false)
    }
  }

  useEffect(() => {
    loadRadar(false, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const isAnyLive = Boolean(data?.etf_guard?.is_live || data?.liquidity_stress?.is_live)
  useAutoRefresh(() => loadRadar(false, true), 30_000, isAnyLive)

  useEffect(() => {
    if (mode === 'full') {
      loadRebalanceTail(rebalIndex)
    }
  }, [mode, rebalIndex])

  const imChartOption = useMemo(() => {
    const hist: any[] = data?.liquidity_stress?.im_history || []
    if (!hist.length) return null
    return {
      animation: false,
      grid: { left: 42, right: 16, top: 24, bottom: 24 },
      tooltip: { trigger: 'axis' },
      xAxis: {
        type: 'category',
        data: hist.map((x) => x.date.slice(5)),
        axisLabel: { fontSize: 10, color: '#66758f' },
      },
      yAxis: {
        type: 'value',
        name: '年化贴水%',
        nameTextStyle: { fontSize: 10, color: '#66758f' },
        splitLine: { lineStyle: { color: 'rgba(148,163,184,0.16)' } },
        axisLabel: { fontSize: 10, color: '#66758f' },
      },
      series: [
        {
          name: 'IM年化贴水率(%)',
          type: 'line',
          data: hist.map((x) => x.annual_pct),
          showSymbol: false,
          lineStyle: { width: 2, color: '#f59e0b' },
          areaStyle: { color: 'rgba(245,158,11,0.12)' },
          markLine: {
            silent: true,
            symbol: 'none',
            data: [{ yAxis: 15, name: '警戒线 15%' }],
            lineStyle: { type: 'dashed', color: '#ef4444' },
            label: { fontSize: 10, formatter: '15% 深贴水参考' },
          },
        },
      ],
    }
  }, [data])

  if (loading && !data) {
    return <div className="card p-4 animate-pulse h-20" />
  }
  if (!data?.ok) return null

  const eg = data.etf_guard || {}
  const egSum = eg.summary || {}
  const ls = data.liquidity_stress || {}
  const lsSum = ls.summary || {}
  const nextRebal = data.next_rebalance

  if (mode === 'compact') {
    return (
      <div className="card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <Activity className="w-4 h-4 text-[var(--accent)]" />
            <span className="font-bold text-sm">机构行为与极端流动性雷达</span>
            <span className={`text-[11px] px-2 py-0.5 rounded-full border font-semibold ${levelBadgeClass(data.overall?.level)}`}>
              {data.overall?.badge || '常态'}
            </span>
            <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
              大盘宽基量比 <strong className="text-[var(--text-primary)]">{fmtNum(egSum.large_cap_vol_ratio, 2)}x</strong>
              {' · '}IM({lsSum.im_contract || '—'}) 贴水{' '}
              <strong className={Number(lsSum.im_annual_pct) >= 15 ? 'text-up' : 'text-[var(--text-primary)]'}>
                {lsSum.im_annual_pct != null ? `${fmtNum(lsSum.im_annual_pct, 2)}%` : '—'}
              </strong>
              {' · '}LSI <strong className={Number(ls.lsi_score) >= 55 ? 'text-up' : 'text-emerald-600 dark:text-emerald-400'}>{ls.lsi_score != null ? Math.round(ls.lsi_score) : '—'}/100</strong>
            </span>
          </div>
          <div className="flex items-center gap-2 text-xs">
            {nextRebal && (
              <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[var(--bg-subtle)] text-[11px] text-[var(--text-secondary)]">
                <CalendarClock className="w-3 h-3" />
                距 {nextRebal.name} {nextRebal.days_left >= 0 ? `${nextRebal.days_left}天` : '近期已过'}
              </span>
            )}
            <button
              onClick={() => setExpanded((v) => !v)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-subtle)] text-[11px] font-medium"
            >
              {expanded ? '收起' : '展开详情'}
              {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            <Link
              to="/toolbox?tab=radar"
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline"
            >
              完整工具 <ArrowRight className="w-3 h-3" />
            </Link>
          </div>
        </div>

        {expanded && (
          <div className="grid md:grid-cols-2 gap-3 pt-2 border-t border-[var(--border-subtle)] text-xs">
            {/* Compact ETF Guard */}
            <div className="p-3 rounded-xl bg-[var(--bg-subtle)] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="font-semibold">宽基 ETF 放量与份额净申购</span>
                  {eg.is_live && (
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                      实时{eg.pace_pct && eg.pace_pct < 100 ? `·进度${eg.pace_pct}%` : ''}
                    </span>
                  )}
                </div>
                <span className={`text-[10px] px-2 py-0.5 rounded-full border font-semibold ${levelBadgeClass(eg.level)}`}>
                  {eg.label}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 tabular-nums">
                <div>
                  <div className="text-[10px] text-[var(--text-muted)]">300/50 实时成交</div>
                  <div className="font-bold">{fmtNum(egSum.large_cap_amount_yi, 1)} 亿</div>
                </div>
                <div>
                  <div className="text-[10px] text-[var(--text-muted)]">
                    {eg.is_live && eg.pace_pct < 100 ? '折算全天量比' : '相对20日量比'}
                  </div>
                  <div className="font-bold">{fmtNum(egSum.large_cap_vol_ratio, 2)}x</div>
                </div>
                <div>
                  <div className="text-[10px] text-[var(--text-muted)]">T-1 1日/3日净申购</div>
                  <div className="font-bold">
                    {egSum.large_cap_flow_1d_yi != null ? `${egSum.large_cap_flow_1d_yi >= 0 ? '+' : ''}${fmtNum(egSum.large_cap_flow_1d_yi, 1)}` : '—'}
                    {' / '}
                    {egSum.large_cap_flow_3d_yi != null ? `${egSum.large_cap_flow_3d_yi >= 0 ? '+' : ''}${fmtNum(egSum.large_cap_flow_3d_yi, 1)}亿` : '—'}
                  </div>
                </div>
              </div>
              <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">{eg.hint}</p>
            </div>

            {/* Compact Liquidity Stress (LSI 0-100) */}
            <div className="p-3 rounded-xl bg-[var(--bg-subtle)] space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="font-semibold">流动性压力指数 (LSI)</span>
                  {ls.is_live && (
                    <span className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                      实时
                    </span>
                  )}
                </div>
                <span className={`text-[10px] px-2 py-0.5 rounded-full border font-semibold tabular-nums ${levelBadgeClass(ls.level)}`}>
                  {ls.label}
                </span>
              </div>
              {/* LSI 0-100 progress bar */}
              <div className="w-full h-1.5 rounded-full bg-[var(--bg-muted)] overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all ${lsiBarColor(Number(ls.lsi_score || 0))}`}
                  style={{ width: `${Math.max(4, Math.min(100, Number(ls.lsi_score || 0)))}%` }}
                />
              </div>
              <div className="grid grid-cols-2 gap-1.5 tabular-nums">
                {(ls.checks || []).map((c: any) => (
                  <div key={c.key} className="px-2 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-1">
                    <div className="flex items-center justify-between gap-1 text-[11px]">
                      <span className="truncate text-[var(--text-secondary)]">{c.label.split('（')[0]}</span>
                      <span className={c.hit ? 'text-up font-bold shrink-0' : c.warn ? 'text-amber-600 font-semibold shrink-0' : 'text-[var(--text-primary)] font-semibold shrink-0'}>
                        {c.current}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-1.5 text-[10px] text-[var(--text-muted)]">
                      <span className="truncate">{c.sub_label || ''}</span>
                      <div className="w-10 h-1 rounded-full bg-[var(--bg-muted)] overflow-hidden shrink-0">
                        <div
                          className={`h-full rounded-full ${lsiBarColor(Number(c.score || 0))}`}
                          style={{ width: `${Math.max(6, Math.min(100, Number(c.score || 0)))}%` }}
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-[var(--text-muted)] leading-relaxed">{ls.hint}</p>
            </div>
          </div>
        )}
      </div>
    )
  }

  // ==================== FULL MODE (Toolbox Tab) ====================
  return (
    <div className="space-y-5">
      {/* Top Banner */}
      <div className="card p-5 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Activity className="w-5 h-5 text-[var(--accent)]" />
            <h2 className="text-base font-bold">机构机械行为与极端流动性监测台</h2>
            <span className={`text-xs px-2.5 py-0.5 rounded-full border font-semibold ${levelBadgeClass(data.overall?.level)}`}>
              {data.overall?.badge}
            </span>
          </div>
          <p className="text-xs text-[var(--text-muted)]">{data.disclaimer}</p>
        </div>
        <button
          onClick={() => loadRadar(true)}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:border-[var(--accent)] text-xs font-semibold"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          刷新数据 ({data.trade_date || '最新'})
        </button>
      </div>

      {/* Section 1: ETF Guard Radar */}
      <div className="card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-bold text-sm flex items-center gap-2">
              一、宽基 ETF 异常放量与份额净申购监测
              <span className={`text-[11px] px-2 py-0.5 rounded-full border font-semibold ${levelBadgeClass(eg.level)}`}>
                {eg.label}
              </span>
            </h3>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">{eg.hint}</p>
          </div>
          <span className="text-[11px] text-[var(--text-muted)]">份额口径：{eg.flow_date || '—'}</span>
        </div>

        {/* Index family summary cards */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5 tabular-nums">
          {(eg.index_summary || []).map((idx: any) => (
            <div
              key={idx.index}
              className={`p-3 rounded-xl border ${idx.is_large_cap ? 'border-[var(--accent)]/30 bg-[var(--bg-subtle)]' : 'border-[var(--border-subtle)] bg-[var(--bg-surface)]'}`}
            >
              <div className="text-[11px] font-semibold flex items-center justify-between">
                <span>{idx.index}</span>
                {idx.vol_ratio_20d >= 2.0 && <span className="text-[10px] text-amber-600 font-bold">放量</span>}
              </div>
              <div className="text-base font-bold mt-1">{fmtNum(idx.vol_ratio_20d, 2)}x</div>
              <div className="text-[10px] text-[var(--text-muted)] mt-0.5">
                成交 {fmtNum(idx.total_amount_yi, 1)}亿
              </div>
              <div className="text-[10px] text-[var(--text-secondary)]">
                1日申购 {idx.flow_1d_yi != null ? `${idx.flow_1d_yi >= 0 ? '+' : ''}${fmtNum(idx.flow_1d_yi, 1)}亿` : '—'}
              </div>
            </div>
          ))}
        </div>

        {/* Detailed ETF table */}
        <div className="overflow-x-auto">
          <table className="w-full text-xs tabular-nums">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                <th className="py-2 pr-3">ETF</th>
                <th className="py-2 pr-3">跟踪指数</th>
                <th className="py-2 pr-3 text-right">涨跌幅</th>
                <th className="py-2 pr-3 text-right">成交额(亿)</th>
                <th className="py-2 pr-3 text-right">20日均额(亿)</th>
                <th className="py-2 pr-3 text-right">20日量比</th>
                <th className="py-2 pr-3 text-right">连放≥2x</th>
                <th className="py-2 pr-3 text-right">1日净申购(亿)</th>
                <th className="py-2 text-right">3日净申购(亿)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {(eg.etfs || []).slice(0, 12).map((r: any) => (
                <tr key={r.symbol} className="hover:bg-[var(--bg-subtle)]">
                  <td className="py-2 pr-3 font-medium">
                    <span className="text-[var(--text-primary)]">{r.name}</span>
                    <span className="ml-1.5 text-[10px] text-[var(--text-muted)]">{r.code}</span>
                  </td>
                  <td className="py-2 pr-3 text-[var(--text-secondary)]">{r.index}</td>
                  <td className={`py-2 pr-3 text-right font-semibold ${pctColorClass(r.change_pct)}`}>{fmtPct(r.change_pct)}</td>
                  <td className="py-2 pr-3 text-right">{fmtNum(r.amount_yi, 2)}</td>
                  <td className="py-2 pr-3 text-right text-[var(--text-muted)]">{fmtNum(r.avg20_amount_yi, 2)}</td>
                  <td className={`py-2 pr-3 text-right font-bold ${r.vol_ratio_20d >= 3 ? 'text-up' : r.vol_ratio_20d >= 2 ? 'text-amber-600' : ''}`}>
                    {fmtNum(r.vol_ratio_20d, 2)}x
                  </td>
                  <td className="py-2 pr-3 text-right">{r.consec_2x_days > 0 ? `${r.consec_2x_days}天` : '—'}</td>
                  <td className={`py-2 pr-3 text-right ${pctColorClass(r.flow_1d_yi)}`}>
                    {r.flow_1d_yi != null ? `${r.flow_1d_yi >= 0 ? '+' : ''}${fmtNum(r.flow_1d_yi, 2)}` : '—'}
                  </td>
                  <td className={`py-2 text-right ${pctColorClass(r.flow_3d_yi)}`}>
                    {r.flow_3d_yi != null ? `${r.flow_3d_yi >= 0 ? '+' : ''}${fmtNum(r.flow_3d_yi, 2)}` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Section 2: Liquidity Stress Radar */}
      <div className="card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-bold text-sm flex items-center gap-2">
              二、极端流动性压力雷达（IM 贴水 × 全市场跌停广度）
              <span className={`text-[11px] px-2 py-0.5 rounded-full border font-semibold ${levelBadgeClass(ls.level)}`}>
                {ls.label}
              </span>
            </h3>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">{ls.hint}</p>
          </div>
          <span className="text-[11px] text-[var(--text-muted)]">期货基差日期：{ls.futures_date || '—'}</span>
        </div>

        <div className="grid lg:grid-cols-12 gap-4">
          <div className="lg:col-span-7 space-y-3">
            <div className="grid sm:grid-cols-2 gap-2.5 tabular-nums">
              {(ls.checks || []).map((c: any) => (
                <div key={c.key} className="p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      {c.hit ? (
                        <ShieldAlert className="w-4 h-4 text-up shrink-0" />
                      ) : c.warn ? (
                        <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                      ) : (
                        <CheckCircle2 className="w-4 h-4 text-emerald-500 shrink-0" />
                      )}
                      <span className="text-xs font-medium truncate">{c.label}</span>
                    </div>
                    <span className={`text-xs font-bold shrink-0 ${c.hit ? 'text-up' : c.warn ? 'text-amber-600' : ''}`}>
                      {c.current}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                    <span className="truncate">{c.sub_label || ''}</span>
                    <span className="shrink-0 font-mono text-[10px]">压力 {Math.round(Number(c.score || 0))}/100</span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-[var(--bg-muted)] overflow-hidden">
                    <div
                      className={`h-full rounded-full ${lsiBarColor(Number(c.score || 0))}`}
                      style={{ width: `${Math.max(4, Math.min(100, Number(c.score || 0)))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                    <th className="py-1.5 pr-3">品种 / 合约</th>
                    <th className="py-1.5 pr-3 text-right">现货</th>
                    <th className="py-1.5 pr-3 text-right">期货</th>
                    <th className="py-1.5 pr-3 text-right">贴水点</th>
                    <th className="py-1.5 pr-3 text-right">贴水率</th>
                    <th className="py-1.5 pr-3 text-right">年化贴水率</th>
                    <th className="py-1.5 text-right">剩余天数</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {(ls.futures || []).map((f: any) => (
                    <tr key={f.prefix} className="hover:bg-[var(--bg-subtle)]">
                      <td className="py-1.5 pr-3 font-semibold">{f.index} <span className="text-[var(--text-muted)] font-normal">{f.contract}</span></td>
                      <td className="py-1.5 pr-3 text-right">{fmtNum(f.spot, 2)}</td>
                      <td className="py-1.5 pr-3 text-right">{fmtNum(f.future, 2)}</td>
                      <td className="py-1.5 pr-3 text-right">{fmtNum(f.discount, 2)}</td>
                      <td className="py-1.5 pr-3 text-right">{f.discount_pct != null ? `${fmtNum(f.discount_pct, 2)}%` : '—'}</td>
                      <td className={`py-1.5 pr-3 text-right font-bold ${Number(f.annual_pct) >= 15 ? 'text-up' : Number(f.annual_pct) >= 10 ? 'text-amber-600' : ''}`}>
                        {f.annual_pct != null ? `${fmtNum(f.annual_pct, 2)}%` : '—'}
                      </td>
                      <td className="py-1.5 text-right text-[var(--text-muted)]">{f.days}天</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="lg:col-span-5 p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]">
            <div className="text-xs font-semibold mb-1">IM（中证1000主力）近 20 日年化贴水率趋势</div>
            {imChartOption ? (
              <EChart option={imChartOption} height={195} />
            ) : (
              <div className="h-[195px] flex items-center justify-center text-xs text-[var(--text-muted)]">暂无历史序列</div>
            )}
          </div>
        </div>

        {/* Low-PB high-dividend small-cap reference list */}
        {(ls.cash_cow_samples || []).length > 0 && (
          <div className="pt-2 border-t border-[var(--border-subtle)] space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold">破净高股息低估小盘参考样本（非ST · 流通市值≤80亿 · PB&lt;1 · PE≤20 · 股息率≥3%）</span>
              <span className="text-[11px] text-[var(--text-muted)]">客观财务初筛，仍需人工核查商誉与现金流真实性</span>
            </div>
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2 tabular-nums text-xs">
              {(ls.cash_cow_samples || []).slice(0, 8).map((s: any) => (
                <button
                  key={s.code}
                  onClick={() => openStock(s.code)}
                  className="p-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent)] text-left transition-colors"
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-semibold truncate">{s.name}</span>
                    <span className={`font-semibold ${pctColorClass(s.pct)}`}>{fmtPct(s.pct)}</span>
                  </div>
                  <div className="text-[10px] text-[var(--text-muted)] mt-0.5 flex items-center justify-between">
                    <span>{s.code} · {s.sw_l2}</span>
                    <span>PB {fmtNum(s.pb, 2)} · 息 {fmtNum(s.dv_ttm, 1)}%</span>
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Section 3: Index Rebalance Impact Calculator */}
      <div className="card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-bold text-sm flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-[var(--accent)]" />
              三、指数机械调仓冲击测算与基本面排雷
            </h3>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              测算估算被动资金规模相对近 20 日日均成交额的冲击天数（Impact Days），并自动挂载站内财务亏损 / ST / 异动红线排雷标签。
            </p>
          </div>
        </div>

        {/* Annual 6-window calendar */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
          {(data.rebalance_calendar || []).map((ev: any) => (
            <div
              key={`${ev.date}-${ev.name}`}
              className={`p-2.5 rounded-xl border ${
                ev.status === 'window_open'
                  ? 'border-amber-500/50 bg-amber-500/10'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]'
              }`}
            >
              <div className="font-semibold truncate">{ev.name}</div>
              <div className="text-[11px] text-[var(--text-muted)] mt-0.5 tabular-nums">{ev.date}</div>
              <div className="text-[11px] font-bold mt-1 tabular-nums">
                {ev.days_left > 0 ? `${ev.days_left} 天后` : ev.days_left === 0 ? '今日生效窗口' : `${Math.abs(ev.days_left)} 天前`}
              </div>
            </div>
          ))}
        </div>

        {/* Controls: Tail preview OR Custom list */}
        <div className="grid lg:grid-cols-12 gap-3 items-start">
          <div className="lg:col-span-5 space-y-2">
            <div className="text-xs font-semibold">方式 A：按指数成分股最小市值尾部预览（潜在边缘股）</div>
            <div className="flex flex-wrap gap-1.5">
              {INDEX_OPTIONS.map((opt) => (
                <button
                  key={opt.code}
                  onClick={() => {
                    setCustomText('')
                    setRebalIndex(opt.code)
                  }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                    rebalIndex === opt.code && !customText
                      ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                      : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--accent)]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="lg:col-span-7 space-y-2">
            <div className="text-xs font-semibold">方式 B：粘贴官方剔除/纳入名单测算冲击天数（每行：代码或名称 [空格 估算被动亿元]）</div>
            <div className="flex flex-col sm:flex-row gap-2">
              <textarea
                rows={2}
                value={customText}
                onChange={(e) => setCustomText(e.target.value)}
                placeholder="例如：&#10;600519 25&#10;000001 10"
                className="flex-1 px-3 py-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-mono"
              />
              <div className="flex sm:flex-col gap-2 shrink-0">
                <div className="flex items-center gap-1.5 text-xs">
                  <span className="text-[var(--text-muted)]">默认(亿)</span>
                  <input
                    type="number"
                    value={defaultPassiveYi}
                    onChange={(e) => setDefaultPassiveYi(e.target.value)}
                    className="w-16 px-2 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs tabular-nums"
                  />
                </div>
                <button
                  onClick={runCustomRebalance}
                  disabled={rebalLoading}
                  className="px-3 py-1.5 rounded-xl bg-[var(--accent)] text-white text-xs font-semibold hover:opacity-95"
                >
                  {rebalLoading ? '测算中…' : '开始测算'}
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* Rebalance result table */}
        <div className="overflow-x-auto">
          <table className="w-full text-xs tabular-nums">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                <th className="py-2 pr-3">标的</th>
                <th className="py-2 pr-3">行业</th>
                <th className="py-2 pr-3 text-right">总市值(亿)</th>
                <th className="py-2 pr-3 text-right">估算日均额(亿)</th>
                <th className="py-2 pr-3 text-right">估算被动(亿)</th>
                <th className="py-2 pr-3 text-right">冲击天数</th>
                <th className="py-2 pr-3 text-right">PE / PB</th>
                <th className="py-2">基本面排雷标签</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {(rebalData?.rows || []).map((r: any) => (
                <tr key={`${r.code}-${r.direction}`} className="hover:bg-[var(--bg-subtle)]">
                  <td className="py-2 pr-3">
                    <button onClick={() => openStock(r.code)} className="font-semibold hover:text-[var(--accent)] text-left">
                      {r.name} <span className="text-[10px] text-[var(--text-muted)] font-normal">{r.code}</span>
                    </button>
                  </td>
                  <td className="py-2 pr-3 text-[var(--text-secondary)]">{r.sw_l2 || '—'}</td>
                  <td className="py-2 pr-3 text-right">{fmtNum(r.total_mv_yi, 1)}</td>
                  <td className="py-2 pr-3 text-right">{fmtNum(r.est_avg20_yi, 2)}</td>
                  <td className="py-2 pr-3 text-right">{fmtNum(r.passive_yi, 1)}</td>
                  <td className={`py-2 pr-3 text-right font-bold ${r.impact_days >= 1.0 ? 'text-up' : 'text-[var(--text-primary)]'}`}>
                    {fmtNum(r.impact_days, 2)}x ({fmtNum(r.impact_pct, 0)}%)
                  </td>
                  <td className="py-2 pr-3 text-right text-[var(--text-secondary)]">
                    {r.pe_ttm != null ? fmtNum(r.pe_ttm, 1) : '亏'} / {r.pb != null ? fmtNum(r.pb, 2) : '—'}
                  </td>
                  <td className="py-2">
                    {r.clean_fundamental ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 text-[10px] font-semibold">
                        财务无硬伤
                      </span>
                    ) : (
                      <div className="flex flex-wrap gap-1">
                        {(r.risk_tags || []).map((tg: string) => (
                          <span key={tg} className="px-1.5 py-0.5 rounded-md bg-red-500/15 text-red-600 dark:text-red-400 text-[10px] font-semibold">
                            {tg}
                          </span>
                        ))}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {(!rebalData?.rows || rebalData.rows.length === 0) && (
                <tr>
                  <td colSpan={8} className="py-6 text-center text-[var(--text-muted)]">
                    暂无匹配的测算标的，请输入有效的 A 股代码或名称。
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}
