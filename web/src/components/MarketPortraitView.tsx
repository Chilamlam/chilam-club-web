import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Circle,
  Compass,
  Flame,
  Layers,
  Plus,
  Radar,
  RefreshCw,
  Scale,
  ShieldAlert,
  Sparkles,
  Star,
  TrendingDown,
  TrendingUp,
  Users,
} from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet } from '../lib/api'
import { fmtNum, fmtPct, fmtYi, pctColorClass, toneClass } from '../lib/format'
import { EChart } from './EChart'

interface MarketPortraitViewProps {
  headerRight?: React.ReactNode
  session?: any
  thermometer?: any
  aucBanner?: any
  isLiveSession?: boolean
  embedded?: boolean
}

function fmtDateCN(raw?: string): string {
  if (!raw) return '—'
  const s = String(raw).replace(/\D/g, '')
  if (s.length === 8) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}`
  return raw
}

function heatBg(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'bg-[var(--bg-subtle)]'
  if (val >= 5) return 'bg-[var(--up)]/20 border-[var(--up)]/40'
  if (val >= 1.5) return 'bg-[var(--up)]/10 border-[var(--up)]/25'
  if (val <= -5) return 'bg-[var(--down)]/20 border-[var(--down)]/40'
  if (val <= -1.5) return 'bg-[var(--down)]/10 border-[var(--down)]/25'
  return 'bg-[var(--bg-subtle)] border-[var(--border-subtle)]'
}

export function MarketPortraitView({
  headerRight,
  session,
  thermometer,
  aucBanner,
  isLiveSession,
  embedded = false,
}: MarketPortraitViewProps) {
  const { watchlist, toggleWatchlist, openStock, setSearchOpen } = useApp()
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedAxisKey, setSelectedAxisKey] = useState<string>('momentum_reversal_axis')
  const [gridHorizon, setGridHorizon] = useState<'ret_5d' | 'ret_20d' | 'ret_60d'>('ret_5d')
  const [styleSubTab, setStyleSubTab] = useState<'axes' | 'box_quant' | 'paradigms'>('axes')

  const load = async (forceRefresh = false) => {
    setLoading(true)
    setError('')
    try {
      const sp = new URLSearchParams()
      sp.set('history', '0')
      if (!embedded && !session && !thermometer) sp.set('header', '1')
      if (watchlist.length) sp.set('watchlist', watchlist.join(','))
      if (forceRefresh) sp.set('refresh', '1')
      const qs = sp.toString() ? `?${sp.toString()}` : ''
      const res = await apiGet(`/api/v2/portrait${qs}`)
      setData(res)
      const axes: any[] = res?.style_genome?.style_axes || []
      if (axes.length && !axes.some((a) => a.key === selectedAxisKey)) {
        setSelectedAxisKey(axes[0].key)
      }
    } catch (e: any) {
      setError(e?.message || '市场形象数据加载失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchlist.join(',')])

  const styleGenome = data?.style_genome || {}
  const styleAxes: any[] = styleGenome?.style_axes || []
  const selectedAxis = useMemo(
    () => styleAxes.find((a) => a.key === selectedAxisKey) || styleAxes[0] || null,
    [styleAxes, selectedAxisKey]
  )

  const axisChartOption = useMemo(() => {
    const pts: any[] = selectedAxis?.series || []
    if (!pts.length) return null
    return {
      animation: false,
      grid: { left: 46, right: 20, top: 28, bottom: 26 },
      tooltip: {
        trigger: 'axis',
        valueFormatter: (v: any) => (v != null ? `${Number(v).toFixed(2)} (基期=100)` : '—'),
      },
      xAxis: {
        type: 'category',
        data: pts.map((p) => fmtDateCN(p.date).slice(5)),
        axisLabel: { fontSize: 10, color: '#66758f' },
      },
      yAxis: {
        type: 'value',
        scale: true,
        axisLabel: { fontSize: 10, color: '#66758f' },
        splitLine: { lineStyle: { color: 'rgba(148,163,184,0.16)' } },
      },
      series: [
        {
          name: `${selectedAxis.left_label} / ${selectedAxis.right_label}`,
          type: 'line',
          data: pts.map((p) => p.val),
          showSymbol: false,
          lineStyle: { width: 2.2, color: '#2563eb' },
          areaStyle: { color: 'rgba(37,99,235,0.09)' },
          markLine: {
            silent: true,
            symbol: 'none',
            label: {
              position: 'insideEndTop',
              formatter: '基期 100',
              fontSize: 10,
              color: '#94a3b8',
            },
            data: [{ yAxis: 100, lineStyle: { color: '#94a3b8', type: 'dashed' } }],
          },
        },
      ],
    }
  }, [selectedAxis])

  const lhbChartOption = useMemo(() => {
    const series: any[] = data?.lhb_actors?.series || []
    if (!series.length) return null
    const tail = series.slice(-25)
    return {
      animation: false,
      grid: { left: 44, right: 16, top: 30, bottom: 24 },
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { fontSize: 11, color: '#66758f' } },
      xAxis: {
        type: 'category',
        data: tail.map((r) => fmtDateCN(r.date).slice(5)),
        axisLabel: { fontSize: 10, color: '#66758f' },
      },
      yAxis: {
        type: 'value',
        name: '亿',
        nameTextStyle: { fontSize: 10, color: '#66758f' },
        axisLabel: { fontSize: 10, color: '#66758f' },
        splitLine: { lineStyle: { color: 'rgba(148,163,184,0.16)' } },
      },
      series: [
        {
          name: '机构专用净买',
          type: 'bar',
          data: tail.map((r) => r.inst_net_yi),
          itemStyle: { color: '#2563eb', borderRadius: [2, 2, 0, 0] },
        },
        {
          name: '沪深股通净买',
          type: 'bar',
          data: tail.map((r) => r.nb_net_yi),
          itemStyle: { color: '#d97706', borderRadius: [2, 2, 0, 0] },
        },
      ],
    }
  }, [data])

  if (loading && !data) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-44 card" />
        <div className="grid md:grid-cols-3 gap-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-32 card" />
          ))}
        </div>
        <div className="grid lg:grid-cols-2 gap-4">
          <div className="h-72 card" />
          <div className="h-72 card" />
        </div>
      </div>
    )
  }

  if (error && !data) {
    return (
      <div className="card p-8 text-center space-y-3">
        <div className="text-sm text-up font-medium">{error}</div>
        <button
          onClick={() => load(true)}
          className="px-4 py-2 rounded-xl bg-[var(--accent)] text-white text-xs font-semibold"
        >
          重试加载
        </button>
      </div>
    )
  }

  const regime = data?.regime_summary || {}
  const paradigms = data?.paradigms || {}
  const consensus = data?.consensus_and_blindspots || {}
  const conc = consensus?.concentration || {}
  const deltas = data?.environment_deltas || {}
  const anchors = data?.contextual_anchors || {}
  const lhb = data?.lhb_actors || {}
  const wlAudit = data?.watchlist_audit || {}
  const hdr = data?.header || {}
  const effSession = session || hdr.session
  const effThermometer = thermometer || hdr.thermometer
  const effAucBanner = aucBanner || hdr.auction_banner
  const effIsLive = isLiveSession ?? (effSession?.mode === 'intraday' || effSession?.mode === 'auction')
  const t = effThermometer || {}
  const dateWarnings: string[] = data?.date_warnings || []
  const missingList: string[] = data?.missing || []

  const sectorEtf = consensus?.sector_etf_summary || {}
  const marginChg = consensus?.margin_changes || {}
  const rotPers = consensus?.rotation_persistence || {}

  return (
    <div className="space-y-5">
      {/* Auction Morning Quick-Jump Banner (preserved for intraday traders) */}
      {effAucBanner && (effAucBanner.state === 'waiting' || effAucBanner.prominent) && (
        <Link
          to="/auction"
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl border border-amber-400/50 bg-amber-500/10 hover:bg-amber-500/15 transition-colors text-xs sm:text-sm"
        >
          <div className="flex items-center gap-2 font-semibold text-amber-800 dark:text-amber-200">
            <Flame className="w-4 h-4 text-amber-500 shrink-0" />
            {effAucBanner.state === 'waiting' ? (
              <span>{effAucBanner.message} · 点击进入集合竞价台预热</span>
            ) : (
              <span>
                今日 {effAucBanner.trade_date} 09:25 竞价快照已定格（成交 {fmtYi(effAucBanner.amount_yi, 1)} · 红盘{' '}
                {fmtPct(effAucBanner.breadth_pct, 1, false)} · 一字涨停 {effAucBanner.limit_up} / 跌停 {effAucBanner.limit_down}）
              </span>
            )}
          </div>
          <span className="inline-flex items-center gap-1 font-bold text-amber-700 dark:text-amber-300 shrink-0">
            进入集合竞价全景台 <ArrowRight className="w-3.5 h-3.5" />
          </span>
        </Link>
      )}

      {/* ================================================================= */}
      {/* HERO: 市场形象总定调 + 客观观察边界核对清单                          */}
      {/* ================================================================= */}
      <section className="card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[var(--border-subtle)]">
          <div className="flex items-center gap-2.5 flex-wrap">
            {!embedded && (
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ${
                  effSession?.mode === 'intraday'
                    ? 'badge-up'
                    : effSession?.mode === 'auction'
                    ? 'badge-signal'
                    : 'badge-accent'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full bg-current ${effIsLive ? 'animate-pulse' : ''}`} />
                {effSession?.label || '市场形象台'}
              </span>
            )}
            <h1 className={`${embedded ? 'text-base sm:text-lg' : 'text-xl sm:text-2xl'} font-bold tracking-tight flex items-center gap-2`}>
              <Compass className="w-5 h-5 text-[var(--accent)]" />
              {embedded ? '盘后市场形象与共识定调' : '市场形象与共识推演'}
            </h1>
            <span className="text-xs text-[var(--text-muted)] tabular-nums">
              收盘快照 <strong className="text-[var(--text-secondary)]">{fmtDateCN(data?.date)}</strong>
              <span className="ml-1 text-[11px] text-[var(--text-faint)]">（交易日 18:37 起更新，盘中展示上一完整交易日结构）</span>
              {t?.amount_yi != null && (
                <>
                  {' '}· {t?.is_live ? '盘中实时' : '两市'}成交 <strong className="text-[var(--text-primary)]">{fmtYi(t.amount_yi, 0)}</strong>
                </>
              )}
              {t?.up_ratio != null && (
                <>
                  {' '}· 上涨占比 <strong className={pctColorClass(t.up_ratio - 50)}>{fmtPct(t.up_ratio, 1, false)}</strong>
                </>
              )}
            </span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {headerRight}
            <button
              onClick={() => load(true)}
              disabled={loading}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] text-xs font-semibold"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
          </div>
        </div>

        <div className="grid lg:grid-cols-12 gap-4 items-start">
          {/* Left 7 Cols: Regime Status + Style Headline + Core Verifiable Facts */}
          <div className="lg:col-span-7 space-y-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className={`px-3 py-1 rounded-full text-sm font-bold ${toneClass(regime.tone)}`}>
                {regime.label || '状态计算中'}
              </span>
              <span className="text-sm font-semibold text-[var(--text-primary)]">{regime.posture_note}</span>
            </div>

            {/* Style Genome Headline Strip */}
            {styleGenome?.style_headline && (
              <div className="p-3 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--accent)]">
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>当前市场风格基因</span>
                </div>
                <div className="text-xs sm:text-sm font-medium text-[var(--text-primary)] leading-relaxed tabular-nums">
                  {styleGenome.style_headline}
                </div>
                {(styleGenome.turning_signals || []).length > 0 && (
                  <div className="flex flex-wrap gap-1.5 pt-0.5">
                    {styleGenome.turning_signals.map((sig: string, idx: number) => (
                      <span
                        key={idx}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md badge-signal text-[11px] font-semibold"
                      >
                        拐点 · {sig}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Verifiable Evidence Facts */}
            <ul className="space-y-1.5 text-xs sm:text-sm text-[var(--text-secondary)] leading-relaxed">
              {(regime.facts || []).map((fact: string, i: number) => (
                <li key={i} className="flex items-start gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] mt-2 shrink-0" />
                  <span className="tabular-nums">{fact}</span>
                </li>
              ))}
            </ul>
          </div>

          {/* Right 5 Cols: Objective Action Boundary Checklist */}
          <div className="lg:col-span-5 card-subtle p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                <Scale className="w-4 h-4 text-[var(--accent)]" />
                客观观察边界核对（观察 / 试错 / 参与）
              </div>
              <span className="px-2 py-0.5 rounded-full badge-accent text-[11px] font-bold tabular-nums">
                满足 {regime.met_count ?? 0} / {regime.total_checks ?? 0}
              </span>
            </div>
            <div className="space-y-2">
              {(regime.checklist || []).map((chk: any, idx: number) => (
                <div key={idx} className="flex items-start justify-between gap-2 text-xs">
                  <div className="flex items-start gap-1.5 min-w-0">
                    {chk.met ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-down shrink-0 mt-0.5" />
                    ) : (
                      <Circle className="w-3.5 h-3.5 text-[var(--text-faint)] shrink-0 mt-0.5" />
                    )}
                    <span className={chk.met ? 'text-[var(--text-primary)] font-medium' : 'text-[var(--text-muted)]'}>
                      {chk.item}
                    </span>
                  </div>
                  <span className="text-[11px] font-mono text-[var(--text-muted)] shrink-0 tabular-nums">
                    {chk.detail}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Transparent Cross-Date / Missing Data Disclosure */}
        {(dateWarnings.length > 0 || missingList.length > 0) && (
          <div className="px-3 py-2 rounded-lg bg-[var(--signal-soft)]/70 border border-[var(--signal)]/25 text-[11px] text-[var(--text-secondary)] flex flex-wrap items-center gap-x-4 gap-y-1">
            <span className="inline-flex items-center gap-1 font-semibold text-signal">
              <AlertTriangle className="w-3.5 h-3.5" />
              口径透明提示：
            </span>
            {dateWarnings.length > 0 && (
              <span>跨日模块（晚间全量跑批后自动对齐）：{dateWarnings.join('、')}</span>
            )}
            {missingList.length > 0 && <span>当前缺失段：{missingList.join('、')}</span>}
          </div>
        )}
      </section>

      {/* ================================================================= */}
      {/* ① 市场风格基因图谱 & 赚钱范式归因（前一阶段什么最赚钱 & 何时变破绽）   */}
      {/* ================================================================= */}
      <section className="card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-md badge-accent text-[11px] font-bold">① 风格与范式</span>
              <h2 className="text-base sm:text-lg font-bold">前一阶段什么最赚钱？过去有效的认知何时变成破绽？</h2>
            </div>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              融合 19 只官方风格指数、16 只申万风格指数与 6 大零前视偏差量化多空因子，区分 20 日主方向、近 5 日拐点与历史分位。
              <span className="ml-2 text-[11px] text-[var(--text-faint)] tabular-nums">
                更新口径：风格/因子 {fmtDateCN(data?.source_dates?.style_factors)} · 全市场宽表 {fmtDateCN(data?.source_dates?.screener)}（交易日 18:37 收盘日更）
              </span>
            </p>
          </div>

          <div className="flex items-center p-1 rounded-xl bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-xs">
            {(
              [
                ['axes', '6 轴风格基因'],
                ['box_quant', '六宫格 & 量化因子'],
                ['paradigms', '7 大赚钱范式衰减'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                onClick={() => setStyleSubTab(k)}
                className={`px-3 py-1 rounded-lg font-semibold transition-colors ${
                  styleSubTab === k
                    ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        {/* Sub-tab 1: 6 Orthogonal Style Axes + Interactive 60d Curve */}
        {styleSubTab === 'axes' && (
          <div className="space-y-4">
            <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">
              {styleAxes.map((ax: any) => {
                const isSelected = selectedAxis?.key === ax.key
                const pct = ax.pct_rank != null ? Math.min(100, Math.max(0, Number(ax.pct_rank))) : 50
                const isTurning = String(ax.momentum_tag || '').includes('回摆')
                return (
                  <button
                    key={ax.key}
                    type="button"
                    onClick={() => setSelectedAxisKey(ax.key)}
                    className={`text-left p-3.5 rounded-xl border transition-all tabular-nums space-y-2.5 ${
                      isSelected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]/35 shadow-xs'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:border-[var(--border-strong)]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-xs sm:text-sm text-[var(--text-primary)]">{ax.title}</span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                          isTurning
                            ? 'badge-signal'
                            : ax.bias_side === 'left'
                            ? 'badge-up'
                            : ax.bias_side === 'right'
                            ? 'badge-down'
                            : 'badge-neutral'
                        }`}
                      >
                        {ax.leaning}
                      </span>
                    </div>

                    {/* Bipolar Percentile Track */}
                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] text-[var(--text-muted)]">
                        <span className="font-medium text-[var(--text-secondary)]">{ax.right_label} (0%)</span>
                        <span className="font-mono text-[10px]">
                          {ax.window_days}日分位 {ax.pct_rank != null ? `${ax.pct_rank}%` : '—'}
                        </span>
                        <span className="font-medium text-[var(--text-secondary)]">{ax.left_label} (100%)</span>
                      </div>
                      <div className="relative h-2 rounded-full bg-[var(--bg-muted)] overflow-hidden">
                        <div className="absolute inset-y-0 left-1/2 w-px bg-[var(--border-strong)]" />
                        <div
                          className="absolute top-1/2 -translate-y-1/2 w-3 h-3 rounded-full bg-[var(--accent)] border-2 border-[var(--bg-surface)] shadow-xs"
                          style={{ left: `calc(${pct}% - 6px)` }}
                        />
                      </div>
                    </div>

                    {/* 5d / 20d / 60d Relative Returns */}
                    <div className="grid grid-cols-3 gap-1.5 text-[11px] pt-0.5">
                      <div className="px-2 py-1 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                        <div className="text-[10px] text-[var(--text-muted)]">近5日</div>
                        <div className={`font-bold ${pctColorClass(ax.ret_5d)}`}>{fmtPct(ax.ret_5d)}</div>
                      </div>
                      <div className="px-2 py-1 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                        <div className="text-[10px] text-[var(--text-muted)]">近20日</div>
                        <div className={`font-bold ${pctColorClass(ax.ret_20d)}`}>{fmtPct(ax.ret_20d)}</div>
                      </div>
                      <div className="px-2 py-1 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                        <div className="text-[10px] text-[var(--text-muted)]">近60日</div>
                        <div className={`font-bold ${pctColorClass(ax.ret_60d)}`}>{fmtPct(ax.ret_60d)}</div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className={isTurning ? 'text-signal font-semibold' : 'text-[var(--text-muted)]'}>
                        边际：{ax.momentum_tag}
                      </span>
                      <span className="text-[10px] text-[var(--accent)]">{isSelected ? '查看走势中' : '点击看走势'}</span>
                    </div>
                  </button>
                )
              })}
            </div>

            {/* Interactive 60-Day Style Curve for Selected Axis */}
            {selectedAxis && axisChartOption && (
              <div className="card-subtle p-4 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs sm:text-sm font-bold text-[var(--text-primary)]">
                      近 60 日相对强弱走势：{selectedAxis.title}（↑ 偏向{selectedAxis.left_label} / ↓ 偏向{selectedAxis.right_label}）
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      口径：{selectedAxis.basis_note} · 起点标准化为 100
                    </div>
                  </div>
                  <div className="text-xs tabular-nums text-[var(--text-secondary)]">
                    今日 <strong className={pctColorClass(selectedAxis.ret_1d)}>{fmtPct(selectedAxis.ret_1d)}</strong>
                  </div>
                </div>
                <EChart option={axisChartOption} height={210} />
              </div>
            )}
          </div>
        )}

        {/* Sub-tab 2: 3x2 Style Box + 6 Pure Quant Long-Short Factors */}
        {styleSubTab === 'box_quant' && (
          <div className="grid lg:grid-cols-12 gap-4 items-start">
            {/* Left 5 Cols: Morningstar/CNI 6-Box Style Grid */}
            <div className="lg:col-span-5 card-subtle p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold">规模 × 成长价值 六宫格</h3>
                  <p className="text-[11px] text-[var(--text-muted)]">国证官方大/中/小盘成长与价值指数</p>
                </div>
                <div className="flex gap-1 p-0.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[11px]">
                  {(
                    [
                      ['ret_5d', '5日'],
                      ['ret_20d', '20日'],
                      ['ret_60d', '60日'],
                    ] as const
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      onClick={() => setGridHorizon(k)}
                      className={`px-2 py-0.5 rounded font-semibold ${
                        gridHorizon === k ? 'bg-[var(--accent)] text-white' : 'text-[var(--text-secondary)]'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 text-center text-xs tabular-nums">
                <div />
                <div className="font-bold text-[var(--text-secondary)] py-1">成长</div>
                <div className="font-bold text-[var(--text-secondary)] py-1">价值</div>

                {(styleGenome.style_box || []).map((row: any) => (
                  <div key={row.row} className="contents">
                    <div className="flex items-center justify-center font-bold text-[var(--text-secondary)]">
                      {row.row}
                    </div>
                    {[row.growth, row.value].map((cell: any, cIdx: number) => {
                      const val = cell?.[gridHorizon]
                      return (
                        <div
                          key={cIdx}
                          className={`p-3 rounded-xl border space-y-1 ${heatBg(val)}`}
                        >
                          <div className="text-[11px] text-[var(--text-muted)]">{cell?.name || '—'}</div>
                          <div className={`text-base font-bold ${pctColorClass(val)}`}>{fmtPct(val)}</div>
                          <div className="text-[10px] text-[var(--text-muted)]">
                            250日位置 {cell?.pos_250_pct != null ? `${cell.pos_250_pct}%` : '—'}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ))}
              </div>
            </div>

            {/* Right 7 Cols: 6 Pure Quant Long-Short Factors */}
            <div className="lg:col-span-7 card-subtle p-4 space-y-2.5 overflow-x-auto">
              <div>
                <h3 className="text-sm font-bold">6 大纯量化多空因子（T-1 分组，零前视偏差）</h3>
                <p className="text-[11px] text-[var(--text-muted)]">
                  直接回答：动量/反转/抱团/小微盘/低波/高换手 哪个因子近期正在赚钱，哪个因子开始回撤。
                </p>
              </div>
              <table className="w-full text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                    <th className="py-2 pr-2">量化因子</th>
                    <th className="py-2 px-2 text-right">今日</th>
                    <th className="py-2 px-2 text-right">近5日</th>
                    <th className="py-2 px-2 text-right">近20日</th>
                    <th className="py-2 px-2 text-right">近60日</th>
                    <th className="py-2 pl-2 text-right">净值分位</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]/70">
                  {(styleGenome.quant_factors || []).map((q: any) => (
                    <tr key={q.key} className="hover:bg-[var(--bg-surface)]/70">
                      <td className="py-2 pr-2">
                        <div className="font-semibold text-[var(--text-primary)]">{q.label}</div>
                        <div className="text-[10px] text-[var(--text-muted)]">{q.definition}</div>
                      </td>
                      <td className={`py-2 px-2 text-right font-semibold ${pctColorClass(q.ret_1d)}`}>{fmtPct(q.ret_1d)}</td>
                      <td className={`py-2 px-2 text-right font-bold ${pctColorClass(q.ret_5d)}`}>{fmtPct(q.ret_5d)}</td>
                      <td className={`py-2 px-2 text-right font-bold ${pctColorClass(q.ret_20d)}`}>{fmtPct(q.ret_20d)}</td>
                      <td className={`py-2 px-2 text-right font-semibold ${pctColorClass(q.ret_60d)}`}>{fmtPct(q.ret_60d)}</td>
                      <td className="py-2 pl-2 text-right font-mono text-[var(--text-secondary)]">
                        {q.nav_pct_rank != null ? `${q.nav_pct_rank}%` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Sub-tab 3: 7 Earning Paradigms & Decay Slope */}
        {styleSubTab === 'paradigms' && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs tabular-nums min-w-[640px]">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left whitespace-nowrap">
                  <th className="py-2 pr-3">赚钱范式（全市场 5500+ 股非重叠分组）</th>
                  <th className="py-2 px-2 text-right">样本</th>
                  <th className="py-2 px-2 text-right">近10日中位</th>
                  <th className="py-2 px-2 text-right">近3日中位</th>
                  <th className="py-2 px-2 text-right">5日正收益占比</th>
                  <th className="py-2 px-2 text-right">衰减斜率</th>
                  <th className="py-2 pl-2 text-right">当前状态</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]/70">
                {(paradigms.items || []).map((p: any) => (
                  <tr key={p.key} className="hover:bg-[var(--bg-subtle)]">
                    <td className="py-2.5 pr-3">
                      <div className="font-semibold text-[var(--text-primary)]">{p.label}</div>
                      <div className="text-[11px] text-[var(--text-muted)]">{p.description}</div>
                    </td>
                    <td className="py-2.5 px-2 text-right text-[var(--text-muted)] whitespace-nowrap">{p.sample_count}</td>
                    <td className={`py-2.5 px-2 text-right font-bold whitespace-nowrap ${pctColorClass(p.ret_10d_med)}`}>
                      {fmtPct(p.ret_10d_med)}
                    </td>
                    <td className={`py-2.5 px-2 text-right font-bold whitespace-nowrap ${pctColorClass(p.ret_3d_med)}`}>
                      {fmtPct(p.ret_3d_med)}
                    </td>
                    <td className="py-2.5 px-2 text-right text-[var(--text-secondary)] whitespace-nowrap">
                      {p.pos_ratio_5d != null ? `${p.pos_ratio_5d}%` : '—'}
                    </td>
                    <td className={`py-2.5 px-2 text-right font-mono font-semibold whitespace-nowrap ${pctColorClass(p.decay_slope)}`}>
                      {p.decay_slope != null ? `${p.decay_slope > 0 ? '+' : ''}${p.decay_slope.toFixed(2)}` : '—'}
                    </td>
                    <td className="py-2.5 pl-2 text-right whitespace-nowrap">
                      <span className={`inline-block whitespace-nowrap px-2 py-0.5 rounded-full text-[11px] font-semibold ${toneClass(p.tone)}`}>
                        {p.status_label}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ================================================================= */}
      {/* ② 共识拥挤度 × 盲区地图 + 行业ETF申赎与融资变动                       */}
      {/* ================================================================= */}
      <section className="card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-md badge-signal text-[11px] font-bold">② 拥挤与盲区</span>
              <h2 className="text-base sm:text-lg font-bold">大家形成了什么共识和持仓？造成了什么拥挤与盲区？</h2>
            </div>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              以 124 个申万二级行业近 250 日成交占比分位刻画拥挤度，叠加行业 ETF 申赎与行业融资余额变动。
              <span className="ml-2 text-[11px] text-[var(--text-faint)] tabular-nums">
                申万行业 {fmtDateCN(consensus.date)}（18:37 日更） · 行业 ETF / 融资明细按交易所次日早间披露
              </span>
            </p>
          </div>
          <Link to="/market?tab=industry" className="text-xs font-semibold text-[var(--accent)] hover:underline">
            进入行业信号全景 →
          </Link>
        </div>

        {/* Concentration KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
          <div className="card-subtle p-3">
            <div className="text-[11px] text-[var(--text-muted)]">前 5 大成交行业占比 (CR5)</div>
            <div className="text-lg font-bold mt-0.5">
              {conc.cr5_amt_share != null ? `${conc.cr5_amt_share}%` : '—'}
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              近{conc.window_days || 250}日 <strong className="text-signal">{conc.cr5_pct_250 ?? '—'}% 分位</strong>
            </div>
          </div>
          <div className="card-subtle p-3">
            <div className="text-[11px] text-[var(--text-muted)]">前 10 大成交行业占比 (CR10)</div>
            <div className="text-lg font-bold mt-0.5">
              {conc.cr10_amt_share != null ? `${conc.cr10_amt_share}%` : '—'}
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              近{conc.window_days || 250}日 <strong>{conc.cr10_pct_250 ?? '—'}% 分位</strong>
            </div>
          </div>
          <div className="card-subtle p-3">
            <div className="text-[11px] text-[var(--text-muted)]">核心抱团成交占比 (Top50 股)</div>
            <div className="text-lg font-bold mt-0.5">
              {styleGenome?.huddle_crowding?.top50_amt_share != null
                ? `${styleGenome.huddle_crowding.top50_amt_share}%`
                : '—'}
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">
              近{styleGenome?.huddle_crowding?.window_days || 75}日{' '}
              <strong>{styleGenome?.huddle_crowding?.top50_pct_rank ?? '—'}% 分位</strong>
            </div>
          </div>
          <div className="card-subtle p-3">
            <div className="text-[11px] text-[var(--text-muted)]">主线 10 日概念跨日重合度</div>
            <div className="text-lg font-bold mt-0.5">
              {rotPers.overlap_count != null ? `${rotPers.overlap_count} / ${rotPers.overlap_denominator || 10}` : '—'}
            </div>
            <div className="text-[11px] text-[var(--text-muted)]">{rotPers.verdict_label || '观察轮动速度'}</div>
          </div>
        </div>

        {/* Crowded Consensus vs Blindspots Side-by-Side */}
        <div className="grid lg:grid-cols-2 gap-4">
          {/* Crowded Consensus */}
          <div className="card-subtle p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-bold text-sm text-up">
                <Flame className="w-4 h-4" />
                高拥挤共识方向（成交占比 ≥ 250 日 75% 分位）
              </div>
              <span className="text-[11px] text-[var(--text-muted)]">
                {fmtDateCN(consensus.date)}
              </span>
            </div>
            <div className="divide-y divide-[var(--border-subtle)]/70 text-xs tabular-nums">
              {(consensus.crowded_consensus || []).map((ind: any) => (
                <div key={ind.code} className="py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <Link
                      to={`/market?tab=industry&drill=${encodeURIComponent(ind.code)}`}
                      className="font-semibold text-[var(--text-primary)] hover:text-[var(--accent)]"
                    >
                      {ind.name}
                    </Link>
                    <span className="ml-1.5 text-[10px] text-[var(--text-muted)]">{ind.l1_name}</span>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0 whitespace-nowrap">
                    <span className="px-1.5 py-0.5 rounded badge-up text-[10px] font-bold whitespace-nowrap">
                      拥挤 {ind.amt_pct_250}%
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)] text-right whitespace-nowrap">
                      20d <strong className={pctColorClass(ind.ret_20d)}>{fmtPct(ind.ret_20d, 1)}</strong>
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)] text-right whitespace-nowrap">
                      乖离 <strong className={pctColorClass(ind.ma20_bias)}>{fmtPct(ind.ma20_bias, 1)}</strong>
                    </span>
                  </div>
                </div>
              ))}
              {!(consensus.crowded_consensus || []).length && (
                <div className="py-6 text-center text-xs text-[var(--text-muted)]">当前无显著高拥挤行业。</div>
              )}
            </div>
          </div>

          {/* Blindspots Wake-up */}
          <div className="card-subtle p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-bold text-sm text-[var(--accent)]">
                <Layers className="w-4 h-4" />
                低拥挤盲区异动（250 日低分位 + 近期边际唤醒）
              </div>
              <span className="text-[11px] text-[var(--text-muted)]">筹码轻 / 刚开始放量</span>
            </div>
            <div className="divide-y divide-[var(--border-subtle)]/70 text-xs tabular-nums">
              {(consensus.blindspots || []).map((ind: any) => (
                <div key={ind.code} className="py-2 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <Link
                      to={`/market?tab=industry&drill=${encodeURIComponent(ind.code)}`}
                      className="font-semibold text-[var(--text-primary)] hover:text-[var(--accent)]"
                    >
                      {ind.name}
                    </Link>
                    <span className="ml-1.5 text-[10px] text-[var(--text-muted)]">{ind.l1_name}</span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <span className="px-1.5 py-0.5 rounded badge-accent text-[10px] font-bold">
                      250d {ind.amt_pct_250}% → 20d {ind.amt_pct_20}%
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)] w-16 text-right">
                      5d <strong className={pctColorClass(ind.ret_5d)}>{fmtPct(ind.ret_5d, 1)}</strong>
                    </span>
                  </div>
                </div>
              ))}
              {!(consensus.blindspots || []).length && (
                <div className="py-6 text-center text-xs text-[var(--text-muted)]">当前无符合条件的盲区唤醒行业。</div>
              )}
            </div>
          </div>
        </div>

        {/* Real Holdings & Flows: Sector ETF 5d Creations/Redemptions + Industry Margin 5d Delta */}
        <div className="grid lg:grid-cols-2 gap-4">
          <div className="card-subtle p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs sm:text-sm font-bold">20 只行业 ETF 近 5 日份额申赎（真实被动配置流向）</div>
              <span className="text-[11px] text-[var(--text-muted)] tabular-nums">截至 {fmtDateCN(sectorEtf.date)} · 交易所 T+1 披露</span>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs tabular-nums">
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-up">净申购前排（亿）</div>
                {(sectorEtf.top_inflow_5d || []).map((it: any) => (
                  <div key={it.symbol} className="flex justify-between gap-1">
                    <span className="truncate text-[var(--text-primary)]">{it.name}</span>
                    <span className="font-bold text-up shrink-0">+{fmtNum(it.flow_5d_yi, 2)}</span>
                  </div>
                ))}
              </div>
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-down">净赎回前排（亿）</div>
                {(sectorEtf.top_outflow_5d || []).map((it: any) => (
                  <div key={it.symbol} className="flex justify-between gap-1">
                    <span className="truncate text-[var(--text-primary)]">{it.name}</span>
                    <span className="font-bold text-down shrink-0">{fmtNum(it.flow_5d_yi, 2)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="card-subtle p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs sm:text-sm font-bold">行业融资余额近 {marginChg.window_days || 5} 日变动（杠杆资金共识）</div>
              <span className="text-[11px] text-[var(--text-muted)] tabular-nums">截至 {fmtDateCN(marginChg.date)} · 交易所 T+1 披露</span>
            </div>
            <div className="grid grid-cols-2 gap-3 text-xs tabular-nums">
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-up">加杠杆前排（亿）</div>
                {(marginChg.top_increase || []).slice(0, 5).map((it: any) => (
                  <div key={it.industry} className="flex justify-between gap-1">
                    <span className="truncate text-[var(--text-primary)]">{it.industry}</span>
                    <span className="font-bold text-up shrink-0">+{fmtNum(it.change_yi, 1)}</span>
                  </div>
                ))}
              </div>
              <div className="space-y-1.5">
                <div className="text-[11px] font-semibold text-down">降杠杆前排（亿）</div>
                {(marginChg.top_decrease || []).slice(0, 5).map((it: any) => (
                  <div key={it.industry} className="flex justify-between gap-1">
                    <span className="truncate text-[var(--text-primary)]">{it.industry}</span>
                    <span className="font-bold text-down shrink-0">{fmtNum(it.change_yi, 1)}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* ③ 环境边际变化雷达 & 龙虎榜推手（谁推动了变化？什么偏离了基线？）       */}
      {/* ================================================================= */}
      <section className="card p-5 space-y-4">
        <div>
          <div className="flex items-center gap-2">
            <span className="px-2 py-0.5 rounded-md badge-accent text-[11px] font-bold">③ 环境边际与推手</span>
            <h2 className="text-base sm:text-lg font-bold">当前环境发生了什么变化？谁推动了变化？</h2>
          </div>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            不堆静态数字，只高亮相对前 20 日基线显著偏离的环境变量，并用龙虎榜公开席位透视机构与北向推手。
          </p>
        </div>

        {/* Delta Cards Grid */}
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
          {(deltas.items || []).map((d: any) => (
            <div
              key={d.key}
              className={`p-3 rounded-xl border space-y-1 ${
                d.is_significant
                  ? 'border-[var(--signal)]/50 bg-[var(--signal-soft)]/35'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]'
              }`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-semibold text-[var(--text-secondary)] truncate">{d.label}</span>
                {d.is_significant && (
                  <span className="px-1.5 py-0.5 rounded badge-signal text-[10px] font-bold shrink-0">显著偏离</span>
                )}
              </div>
              <div className="text-base font-bold text-[var(--text-primary)]">
                {d.current != null ? `${d.current} ${d.unit || ''}` : '—'}
              </div>
              <div className="text-[11px] text-[var(--text-muted)] leading-snug">{d.delta_text}</div>
            </div>
          ))}
        </div>

        {/* LHB Disclosed Seat Actors Panel */}
        {lhb?.status === 'ok' && (
          <div className="grid lg:grid-cols-12 gap-4 items-start pt-1">
            <div className="lg:col-span-7 card-subtle p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs sm:text-sm font-bold">
                  <Users className="w-4 h-4 text-[var(--accent)]" />
                  龙虎榜公开席位近 25 日净买卖（机构专用 vs 沪深股通）
                </div>
                <span className="text-[11px] text-[var(--text-muted)] tabular-nums">截至 {fmtDateCN(lhb.date)} · 交易所 17:30 后披露 / 18:37 入库</span>
              </div>
              {lhbChartOption && <EChart option={lhbChartOption} height={200} />}
            </div>

            <div className="lg:col-span-5 card-subtle p-4 space-y-3 text-xs tabular-nums">
              <div className="font-bold text-sm">最新一日公开席位净额（{fmtDateCN(lhb.date)}）</div>
              <div className="grid grid-cols-2 gap-2">
                {(['institution', 'northbound', 'eastmoney_lasa', 'other_broker'] as const).map((k) => {
                  const a = lhb?.latest?.actors?.[k]
                  if (!a) return null
                  return (
                    <div key={k} className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                      <div className="text-[11px] text-[var(--text-muted)]">{a.label}</div>
                      <div className={`text-sm font-bold mt-0.5 ${pctColorClass(a.net_yi)}`}>
                        {a.net_yi != null ? `${a.net_yi > 0 ? '+' : ''}${fmtNum(a.net_yi, 2)} 亿` : '—'}
                      </div>
                    </div>
                  )
                })}
              </div>

              {(lhb?.latest?.inst_top_buy || []).length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <div className="text-[11px] font-semibold text-[var(--text-secondary)]">当日机构专用净买入前排</div>
                  <div className="flex flex-wrap gap-1.5">
                    {lhb.latest.inst_top_buy.slice(0, 5).map((st: any) => (
                      <button
                        key={st.ts_code}
                        onClick={() => openStock(st.ts_code)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--accent)] text-[11px]"
                      >
                        <span className="font-semibold text-[var(--text-primary)]">{st.name}</span>
                        <span className="text-up font-bold">+{fmtNum(st.net_yi, 2)}亿</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </section>

      {/* ================================================================= */}
      {/* ④ 语境化强弱 & 核心锚定标的（哪个标的的反馈说明旧共识可能被打破？）    */}
      {/* ================================================================= */}
      <section className="card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-md badge-up text-[11px] font-bold">④ 语境强弱与锚定标的</span>
              <h2 className="text-base sm:text-lg font-bold">哪个标的的反馈说明旧共识正在松动或新共识在破冰？</h2>
            </div>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              强和弱不是绝对涨跌，而是价格动作相对于大盘环境（当日中位{' '}
              <strong className={pctColorClass(anchors.market_median_pct)}>{fmtPct(anchors.market_median_pct)}</strong>
              ）、所属行业、20 日位置与成交量价的意义。点击标的查看详情与分时。
              <span className="ml-2 text-[11px] text-[var(--text-faint)] tabular-nums">
                快照口径：{fmtDateCN(data?.source_dates?.screener)} 收盘（18:37 日更）
              </span>
            </p>
          </div>
        </div>

        <div className="grid lg:grid-cols-2 gap-4">
          {/* Falsification Anchors: 该强不强 */}
          <div className="card-subtle p-4 space-y-2.5 border-l-4 border-l-[var(--down)]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-bold text-sm text-down">
                <TrendingDown className="w-4 h-4" />
                旧共识松动 / 该强不强（证伪锚）
              </div>
              <span className="text-[11px] text-[var(--text-muted)]">高位拥挤 · 负超额或炸板</span>
            </div>

            <div className="space-y-2">
              {(anchors.falsification_anchors || []).map((st: any) => (
                <div
                  key={st.ts_code}
                  onClick={() => openStock(st.ts_code)}
                  className="p-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--accent)] cursor-pointer transition-colors space-y-1 tabular-nums"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-bold text-sm text-[var(--text-primary)]">{st.name}</span>
                      <span className="text-[11px] text-[var(--text-muted)]">{st.sw_l2}</span>
                      <span className="px-1.5 py-0.5 rounded badge-down text-[10px] font-semibold shrink-0">
                        {st.signal_tag}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[11px] text-[var(--text-muted)]">{fmtYi(st.amount_yi, 1)}</span>
                      <span className={`font-bold text-sm ${pctColorClass(st.pct_chg)}`}>{fmtPct(st.pct_chg)}</span>
                    </div>
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)] leading-relaxed">{st.context_note}</div>
                </div>
              ))}
              {!(anchors.falsification_anchors || []).length && (
                <div className="py-6 text-center text-xs text-[var(--text-muted)]">今日未检测到明显的高位证伪松动锚。</div>
              )}
            </div>
          </div>

          {/* Icebreaker Anchors: 该弱不弱 */}
          <div className="card-subtle p-4 space-y-2.5 border-l-4 border-l-[var(--up)]">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 font-bold text-sm text-up">
                <TrendingUp className="w-4 h-4" />
                新共识破冰 / 该弱不弱（破局锚）
              </div>
              <span className="text-[11px] text-[var(--text-muted)]">逆势放量 · 盲区领涨或抗压</span>
            </div>

            <div className="space-y-2">
              {(anchors.icebreaker_anchors || []).map((st: any) => (
                <div
                  key={st.ts_code}
                  onClick={() => openStock(st.ts_code)}
                  className="p-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--accent)] cursor-pointer transition-colors space-y-1 tabular-nums"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-bold text-sm text-[var(--text-primary)]">{st.name}</span>
                      <span className="text-[11px] text-[var(--text-muted)]">{st.sw_l2}</span>
                      <span className="px-1.5 py-0.5 rounded badge-up text-[10px] font-semibold shrink-0">
                        {st.signal_tag}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[11px] text-[var(--text-muted)]">{fmtYi(st.amount_yi, 1)}</span>
                      <span className={`font-bold text-sm ${pctColorClass(st.pct_chg)}`}>{fmtPct(st.pct_chg)}</span>
                    </div>
                  </div>
                  <div className="text-[11px] text-[var(--text-secondary)] leading-relaxed">{st.context_note}</div>
                </div>
              ))}
              {!(anchors.icebreaker_anchors || []).length && (
                <div className="py-6 text-center text-xs text-[var(--text-muted)]">今日未检测到明显的放量破冰锚定标的。</div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ================================================================= */}
      {/* ⑤ 反身性自检（联动自选池：我是在利用错误，还是自己也正在犯这个错误？） */}
      {/* ================================================================= */}
      <section className="card p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-md badge-neutral text-[11px] font-bold">⑤ 反身性自检</span>
              <h2 className="text-base sm:text-lg font-bold flex items-center gap-1.5">
                <Star className="w-4 h-4 text-amber-500 fill-amber-500" />
                我应该利用这个共识错误，还是我自己也正在犯这个错误？
              </h2>
            </div>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              自动扫描你的自选池在「高拥挤共识行业 / 低拥挤盲区 / 20 日高位区」的真实暴露比例。
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setSearchOpen(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] text-xs font-semibold hover:border-[var(--accent)]"
            >
              <Plus className="w-3.5 h-3.5" /> 添加自选
            </button>
            <Link to="/review" className="text-xs font-semibold text-[var(--accent)] hover:underline">
              进入盘后复盘台 →
            </Link>
          </div>
        </div>

        {wlAudit?.status === 'ok' ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
              <div className="card-subtle p-3">
                <div className="text-[11px] text-[var(--text-muted)]">高拥挤共识行业暴露</div>
                <div className={`text-lg font-bold mt-0.5 ${wlAudit.crowded_ratio_pct >= 50 ? 'text-signal' : ''}`}>
                  {wlAudit.crowded_ratio_pct}%
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {wlAudit.crowded_count} / {wlAudit.matched} 只命中
                </div>
              </div>
              <div className="card-subtle p-3">
                <div className="text-[11px] text-[var(--text-muted)]">低拥挤盲区分布</div>
                <div className="text-lg font-bold mt-0.5 text-[var(--accent)]">{wlAudit.blindspot_ratio_pct}%</div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {wlAudit.blindspot_count} / {wlAudit.matched} 只命中
                </div>
              </div>
              <div className="card-subtle p-3">
                <div className="text-[11px] text-[var(--text-muted)]">20 日高位区间占比</div>
                <div className={`text-lg font-bold mt-0.5 ${wlAudit.high_pos_ratio_pct >= 50 ? 'text-up' : ''}`}>
                  {wlAudit.high_pos_ratio_pct}%
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">20日累计涨幅 ≥ +20%</div>
              </div>
              <div className="card-subtle p-3">
                <div className="text-[11px] text-[var(--text-muted)]">自选 vs 全市场 20日位置</div>
                <div className={`text-lg font-bold mt-0.5 ${pctColorClass(wlAudit.watchlist_med_20d)}`}>
                  {fmtPct(wlAudit.watchlist_med_20d)}
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">全市场中位 {fmtPct(wlAudit.market_med_20d)}</div>
              </div>
            </div>

            <div className="p-3 rounded-xl bg-[var(--accent-soft)]/40 border border-[var(--accent)]/25 text-xs sm:text-sm font-medium text-[var(--text-primary)]">
              {wlAudit.reflection_note}
            </div>

            <div className="flex flex-wrap gap-2">
              {(wlAudit.items || []).map((it: any) => (
                <button
                  key={it.ts_code}
                  onClick={() => openStock(it.ts_code)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] hover:border-[var(--accent)] text-xs tabular-nums"
                >
                  <span className="font-semibold text-[var(--text-primary)]">{it.name}</span>
                  <span className={`font-bold ${pctColorClass(it.ret_20d)}`}>20d {fmtPct(it.ret_20d, 1)}</span>
                  {(it.tags || []).map((tg: string) => (
                    <span
                      key={tg}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                        tg.includes('拥挤') || tg.includes('高位')
                          ? 'badge-signal'
                          : tg.includes('盲区') || tg.includes('破冰')
                          ? 'badge-accent'
                          : 'badge-down'
                      }`}
                    >
                      {tg}
                    </span>
                  ))}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="card-subtle p-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-muted)]">
            <span>
              当前自选池为空，添加你正在持仓或关注的标的，系统将即时计算你的持仓共识拥挤度与盲区分布。
            </span>
            <div className="flex items-center gap-1.5 flex-wrap">
              {['600519.SH', '300750.SZ', '000158.SZ'].map((c) => (
                <button
                  key={c}
                  onClick={() => toggleWatchlist(c)}
                  className="px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-strong)] hover:border-[var(--accent)] text-[var(--text-primary)] font-mono"
                >
                  + {c}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="pt-2 border-t border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)] flex items-start gap-1.5">
          <ShieldAlert className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          <span>{data?.disclaimer || styleGenome?.disclaimer}</span>
        </div>
      </section>
    </div>
  )
}
