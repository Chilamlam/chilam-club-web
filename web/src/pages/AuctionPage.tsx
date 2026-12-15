import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  Sunrise,
  RefreshCw,
  Clock,
  Sparkles,
  Flame,
  AlertTriangle,
  Star,
  Calendar,
  TrendingUp,
  ShieldCheck,
  BarChart3,
  ArrowRight,
  Zap,
  ChevronRight,
  X,
  Search,
} from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet } from '../lib/api'
import { fmtInt, fmtNum, fmtPct, fmtYi, pctColorClass, toneClass } from '../lib/format'
import { useAutoRefresh } from '../lib/useAutoRefresh'
import { EChart } from '../components/EChart'

type RadarKey = 'rush_buy' | 'one_word_up' | 'weak_to_strong' | 'nuke_down'
type DrillSortKey = 'auction_pct' | 'auction_amount_yi' | 'auction_prev_ratio' | 'live_pct' | 'delta_vs_auction'
type DrillFilterKey = 'all' | 'up' | 'up3' | 'down3'
type IndSortKey = 'avg_pct' | 'amount_yi' | 'up_ratio'

export function AuctionPage() {
  const [params, setParams] = useSearchParams()
  const { watchlist, isWatched, toggleWatchlist, openStock, setSearchOpen } = useApp()

  const initDate = params.get('date') || ''
  const [selectedDate, setSelectedDate] = useState(initDate)
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [radarTab, setRadarTab] = useState<RadarKey>('rush_buy')
  const [showHistoryChart, setShowHistoryChart] = useState(false)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [countdown, setCountdown] = useState<number>(0)

  // Industry matrix view & constituent drilldown drawer state
  const [showAllIndustries, setShowAllIndustries] = useState(false)
  const [indSearch, setIndSearch] = useState('')
  const [indSort, setIndSort] = useState<IndSortKey>('avg_pct')
  const [drillIndustry, setDrillIndustry] = useState<string | null>(null)
  const [drillData, setDrillData] = useState<any>(null)
  const [drillLoading, setDrillLoading] = useState(false)
  const [drillError, setDrillError] = useState('')
  const [drillSort, setDrillSort] = useState<DrillSortKey>('auction_pct')
  const [drillFilter, setDrillFilter] = useState<DrillFilterKey>('all')
  const [drillQuery, setDrillQuery] = useState('')

  const load = useCallback(
    async (forceRefresh = false, silent = false) => {
      if (!silent) setLoading(true)
      setError('')
      try {
        const sp = new URLSearchParams()
        if (selectedDate) sp.set('date', selectedDate)
        if (watchlist.length) sp.set('watchlist', watchlist.join(','))
        if (forceRefresh) sp.set('refresh', '1')
        const qs = sp.toString() ? `?${sp.toString()}` : ''
        const res = await apiGet(`/api/v2/auction${qs}`)
        setData(res)
        if (res?.waiting_for_0925 && res?.countdown_sec > 0) {
          setCountdown(res.countdown_sec)
        } else {
          setCountdown(0)
        }
      } catch (e: any) {
        if (!silent) setError(e?.message || '集合竞价数据加载失败')
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [selectedDate, watchlist]
  )

  useEffect(() => {
    load(false, false)
  }, [load])

  // 09:15~09:25 live countdown ticker, auto-triggers refresh when 09:25:08 arrives
  useEffect(() => {
    if (countdown <= 0) return
    const t = window.setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          void load(true, false)
          return 0
        }
        return prev - 1
      })
    }, 1000)
    return () => window.clearInterval(t)
  }, [countdown > 0, load])

  const isLiveWatch =
    !selectedDate &&
    (data?.session?.mode === 'auction' || data?.session?.mode === 'intraday' || Boolean(data?.meta?.can_compare_live))

  useAutoRefresh(() => load(false, true), 30_000, autoRefresh && isLiveWatch)

  const handleDateChange = (nextRaw: string) => {
    setSelectedDate(nextRaw)
    setDrillIndustry(null)
    setDrillData(null)
    if (nextRaw) setParams({ date: nextRaw }, { replace: true })
    else setParams({}, { replace: true })
  }

  const openIndustryDrill = useCallback(
    async (industryName: string, forceRefresh = false) => {
      if (!industryName) return
      setDrillIndustry(industryName)
      setDrillLoading(true)
      setDrillError('')
      setDrillFilter('all')
      setDrillQuery('')
      setDrillSort('auction_pct')
      try {
        const sp = new URLSearchParams()
        const targetDate = selectedDate || data?.meta?.trade_date_raw || ''
        if (targetDate) sp.set('date', targetDate)
        if (forceRefresh) sp.set('refresh', '1')
        const qs = sp.toString() ? `?${sp.toString()}` : ''
        const res = await apiGet(`/api/v2/auction/industry/${encodeURIComponent(industryName)}${qs}`)
        if (res?.ok === false) {
          setDrillError(res?.error || '未找到该行业竞价成分股')
          setDrillData(null)
        } else {
          setDrillData(res)
        }
      } catch (e: any) {
        setDrillError(e?.message || '行业成分股加载失败')
        setDrillData(null)
      } finally {
        setDrillLoading(false)
      }
    },
    [selectedDate, data?.meta?.trade_date_raw]
  )

  const closeIndustryDrill = useCallback(() => {
    setDrillIndustry(null)
  }, [])

  useEffect(() => {
    if (!drillIndustry) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDrillIndustry(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drillIndustry])

  const filteredAllIndustries = useMemo(() => {
    const raw: any[] = data?.industries?.all || []
    const q = indSearch.trim().toLowerCase()
    const list = q ? raw.filter((x) => String(x.industry || '').toLowerCase().includes(q)) : [...raw]
    list.sort((a, b) => {
      if (indSort === 'amount_yi') return (b.amount_yi ?? -999) - (a.amount_yi ?? -999)
      if (indSort === 'up_ratio') return (b.up_ratio ?? -999) - (a.up_ratio ?? -999)
      return (b.avg_pct ?? -999) - (a.avg_pct ?? -999)
    })
    return list
  }, [data?.industries?.all, indSearch, indSort])

  const drillStocks = useMemo(() => {
    const raw: any[] = drillData?.stocks || []
    const q = drillQuery.trim().toLowerCase()
    const filtered = raw.filter((row) => {
      if (q) {
        const hay = `${row.name || ''} ${row.code || ''} ${row.theme || ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      if (drillFilter === 'up') return (row.auction_pct ?? -999) > 0
      if (drillFilter === 'up3') return (row.auction_pct ?? -999) >= 3
      if (drillFilter === 'down3') return (row.auction_pct ?? 999) <= -3
      return true
    })
    const numVal = (r: any, k: DrillSortKey): number => {
      const v = r?.[k]
      if (v === null || v === undefined || Number.isNaN(Number(v))) return -999999
      return Number(v)
    }
    filtered.sort((a, b) => {
      if (a.trading !== b.trading) return a.trading ? -1 : 1
      const diff = numVal(b, drillSort) - numVal(a, drillSort)
      if (diff !== 0) return diff
      return (b.auction_amount_yi ?? 0) - (a.auction_amount_yi ?? 0)
    })
    return filtered
  }, [drillData?.stocks, drillFilter, drillQuery, drillSort])

  const historyOption = useMemo(() => {
    const list: any[] = data?.history_series || []
    if (list.length < 3) return null
    return {
      animation: false,
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { fontSize: 11 } },
      grid: { left: 48, right: 48, top: 30, bottom: 28 },
      xAxis: { type: 'category', data: list.map((x) => x.date), axisLabel: { fontSize: 10 } },
      yAxis: [
        { type: 'value', name: '竞价额(亿)', axisLabel: { fontSize: 10 }, splitLine: { lineStyle: { color: 'rgba(148,163,184,0.15)' } } },
        { type: 'value', name: '红盘率(%)', min: 0, max: 100, axisLabel: { fontSize: 10 }, splitLine: { show: false } },
      ],
      series: [
        {
          name: '09:25 竞价成交额(亿)',
          type: 'bar',
          data: list.map((x) => x.amount_yi),
          itemStyle: { color: 'rgba(37, 99, 235, 0.45)', borderRadius: [2, 2, 0, 0] },
        },
        {
          name: '竞价上涨占比(%)',
          type: 'line',
          yAxisIndex: 1,
          data: list.map((x) => x.breadth_pct),
          showSymbol: false,
          lineStyle: { width: 1.8, color: '#d83a52' },
        },
      ],
    }
  }, [data?.history_series])

  if (loading && !data) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-28 card" />
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          {Array.from({ length: 5 }).map((_, i) => <div key={i} className="h-24 card" />)}
        </div>
        <div className="h-72 card" />
      </div>
    )
  }

  if (error && !data) {
    return (
      <div className="card p-8 text-center space-y-3">
        <div className="text-sm text-up font-medium">{error}</div>
        <button onClick={() => load(true, false)} className="px-4 py-2 rounded-xl bg-[var(--accent)] text-white text-xs font-semibold">
          重试加载
        </button>
      </div>
    )
  }

  const meta = data?.meta || {}
  const s = data?.summary || {}
  const verdict = data?.verdict || {}
  const exam: any[] = data?.prev_ladder_exam || []
  const firstSum = data?.prev_first_summary
  const radars = data?.radars || {}
  const radarRows: any[] = radars[radarTab] || []
  const strongInds: any[] = data?.industries?.strong || []
  const weakInds: any[] = data?.industries?.weak || []
  const allIndsCount: number = (data?.industries?.all || []).length
  const wlRows: any[] = data?.personal?.watchlist_auction || []
  const abnRows: any[] = data?.personal?.abnormal_alerts || []
  const availDates: { raw: string; label: string }[] = data?.available_dates || []
  const canCompare = Boolean(meta.can_compare_live)
  const upPct = Math.min(100, Math.max(0, s.breadth_pct ?? 50))

  return (
    <div className="space-y-5">
      {/* 09:15 ~ 09:25 Pre-Auction Countdown Banner */}
      {data?.waiting_for_0925 && (
        <div className="rounded-xl border border-amber-400/50 bg-amber-500/10 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Sunrise className="w-5 h-5 text-amber-500 shrink-0" />
            <div>
              <div className="text-sm font-bold text-amber-700 dark:text-amber-300">
                09:15~09:25 集合竞价撮合中 · 距 09:25 定格快照还有 {Math.floor(countdown / 60)} 分 {String(countdown % 60).padStart(2, '0')} 秒
              </div>
              <div className="text-xs text-[var(--text-secondary)] mt-0.5">
                9:15~9:20 允许撤单（假单多），09:25:08 真实撮合定格后页面将自动切换为今日竞价全景；下方先展示上一交易日竞价归档供预热。
              </div>
            </div>
          </div>
          <button
            onClick={() => load(true, false)}
            className="px-3 py-1.5 rounded-lg bg-amber-500 text-white text-xs font-semibold hover:opacity-90"
          >
            立即检查
          </button>
        </div>
      )}

      {/* Top Hero & Perspective 1: Market Auction Verdict */}
      <section className="card p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold badge-signal">
              <Sunrise className="w-3.5 h-3.5" />
              {canCompare ? '竞价定格 · 盘中对照' : meta.is_today ? '今日 09:25 定格' : '历史竞价回放'}
            </span>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight">集合竞价台</h1>
            <span className="text-xs px-2 py-0.5 rounded-md bg-[var(--down-soft)] text-down font-semibold">全免费开放</span>
            {meta.trade_date && (
              <span className="text-xs sm:text-sm text-[var(--text-muted)] inline-flex items-center gap-1 tabular-nums">
                <Clock className="w-3.5 h-3.5" />
                {meta.trade_date} 09:25
                {canCompare && meta.live_quote_time ? ` · 对照现价 ${meta.live_quote_time.slice(11, 16)}` : ''}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {availDates.length > 0 && (
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-xs">
                <Calendar className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                <select
                  value={selectedDate || meta.trade_date_raw || ''}
                  onChange={(e) => handleDateChange(e.target.value === availDates[0]?.raw ? '' : e.target.value)}
                  className="bg-transparent outline-none font-mono text-xs text-[var(--text-primary)]"
                >
                  {availDates.map((d, idx) => (
                    <option key={d.raw} value={d.raw}>
                      {d.label}{idx === 0 ? ' (最新)' : ''}
                    </option>
                  ))}
                </select>
                <span className="text-[10px] text-[var(--text-faint)]">({availDates.length}日归档)</span>
              </div>
            )}

            {data?.history_series?.length >= 3 && (
              <button
                onClick={() => setShowHistoryChart((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-medium ${
                  showHistoryChart ? 'border-[var(--accent)] text-[var(--accent)] bg-[var(--accent-soft)]/30' : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                }`}
              >
                <BarChart3 className="w-3.5 h-3.5" />
                {showHistoryChart ? '收起历史走势' : `近${data.history_series.length}日竞价走势`}
              </button>
            )}

            {isLiveWatch && (
              <button
                onClick={() => setAutoRefresh((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium ${
                  autoRefresh ? 'border-[var(--down)]/40 bg-[var(--down-soft)] text-down' : 'border-[var(--border-subtle)] text-[var(--text-muted)]'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full bg-current ${autoRefresh ? 'animate-pulse' : ''}`} />
                {autoRefresh ? '30秒对照同步' : '已暂停'}
              </button>
            )}

            <button
              onClick={() => load(true, false)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] text-xs font-semibold"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
          </div>
        </div>

        {/* Verdict Readout */}
        {data?.ready && (
          <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1 text-xs font-bold text-[var(--accent)]">
                <Sparkles className="w-3.5 h-3.5" /> 10 秒竞价定调
              </span>
              {(verdict.tags || []).map((tag: any) => (
                <span key={tag.text} className={`text-[11px] px-2 py-0.5 rounded-md font-semibold ${toneClass(tag.tone)}`}>
                  {tag.text}
                </span>
              ))}
            </div>
            <p className="text-sm sm:text-[15px] font-medium text-[var(--text-primary)] leading-relaxed">{verdict.headline}</p>
            <div className="flex items-center justify-between gap-2 flex-wrap text-xs text-[var(--text-muted)]">
              <span>口径：{meta.source} · 09:25 定格数据永久保留，09:30 后自动叠加盘中现价对照真伪强弱。</span>
              <span className="inline-flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-[var(--down)]" />
                {verdict.disclaimer}
              </span>
            </div>
          </div>
        )}

        {/* Collapsible 1-Year Auction History Chart */}
        {showHistoryChart && historyOption && (
          <div className="pt-2">
            <div className="text-xs font-semibold text-[var(--text-secondary)] mb-1">
              近 {data.history_series.length} 个交易日 09:25 竞价成交额与红盘率历史轨迹（可框选/悬停核对）
            </div>
            <div className="h-64 w-full">
              <EChart option={historyOption} height={256} />
            </div>
          </div>
        )}

        {/* Indices Auction Strip */}
        {data?.indices?.length > 0 && (
          <div className="flex items-center gap-2.5 overflow-x-auto pb-0.5 pt-0.5 tabular-nums">
            {data.indices.map((idx: any) => (
              <div
                key={idx.code || idx.name}
                className="shrink-0 px-3 py-1.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] flex items-center gap-2 text-xs sm:text-[13px]"
              >
                <span className="font-medium text-[var(--text-secondary)]">{idx.name}</span>
                <span className="font-semibold text-[var(--text-primary)]">{fmtNum(idx.price, 2)}</span>
                <span className={`font-bold ${pctColorClass(idx.pct_chg)}`}>{fmtPct(idx.pct_chg)}</span>
              </div>
            ))}
          </div>
        )}
      </section>

      {!data?.ready ? (
        <div className="card p-10 text-center space-y-2">
          <div className="text-sm font-semibold">{data?.message || '暂无竞价归档'}</div>
          <p className="text-xs text-[var(--text-muted)]">每个交易日 09:25:08 自动定格归档。</p>
        </div>
      ) : (
        <>
          {/* 5 Core Auction KPI Cards */}
          <section className="grid grid-cols-2 lg:grid-cols-5 gap-3.5 tabular-nums">
            <div className="card p-4">
              <div className="text-xs text-[var(--text-muted)] font-medium">09:25 竞价总成交</div>
              <div className="mt-1.5 text-xl sm:text-2xl font-bold">{fmtYi(s.amount_yi, 1)}</div>
              <div className="mt-2 text-xs text-[var(--text-muted)] flex flex-wrap gap-x-2">
                <span>
                  较5日：
                  <strong className={s.vol_ratio_5d && s.vol_ratio_5d >= 1.1 ? 'text-up' : 'text-[var(--text-primary)]'}>
                    {s.vol_ratio_5d ? `${fmtNum(s.vol_ratio_5d, 2)}x` : '—'}
                  </strong>
                </span>
                {s.vol_ratio_20d && (
                  <span>
                    20日：<strong>{fmtNum(s.vol_ratio_20d, 2)}x</strong>
                  </span>
                )}
              </div>
            </div>

            <div className="card p-4">
              <div className="text-xs text-[var(--text-muted)] font-medium">竞价涨跌广度</div>
              <div className="mt-1.5 flex items-baseline gap-1.5 whitespace-nowrap">
                <span className="text-xl sm:text-2xl font-bold text-up">{fmtInt(s.up)}</span>
                <span className="text-sm text-[var(--text-faint)]">/</span>
                <span className="text-xl sm:text-2xl font-bold text-down">{fmtInt(s.down)}</span>
              </div>
              <div className="mt-2 h-1.5 rounded-full bg-[var(--down)]/25 overflow-hidden">
                <div className="h-full bg-[var(--up)] rounded-full" style={{ width: `${upPct}%` }} />
              </div>
              <div className="mt-1.5 text-xs text-[var(--text-muted)] flex justify-between">
                <span>红盘 {fmtPct(s.breadth_pct, 1, false)}</span>
                <span>中位 {fmtPct(s.median_pct)}</span>
              </div>
            </div>

            <div className="card p-4">
              <div className="text-xs text-[var(--text-muted)] font-medium">一字涨停 / 一字跌停</div>
              <div className="mt-1.5 flex items-baseline gap-2 whitespace-nowrap">
                <span className="text-xl sm:text-2xl font-bold text-up">{fmtInt(s.limit_up)}</span>
                <span className="text-sm text-[var(--text-faint)]">/</span>
                <span className="text-xl sm:text-2xl font-bold text-down">{fmtInt(s.limit_down)}</span>
              </div>
              <div className="mt-2 text-xs text-[var(--text-muted)]">
                竞价最高顶板：<strong className="text-up">{s.high_board || 0} 连板</strong>
              </div>
            </div>

            <div className="card p-4">
              <div className="text-xs text-[var(--text-muted)] font-medium">高开 ≥5% / 深水 ≤-5%</div>
              <div className="mt-1.5 flex items-baseline gap-2 whitespace-nowrap">
                <span className="text-xl sm:text-2xl font-bold text-up">{fmtInt(s.up5)}</span>
                <span className="text-sm text-[var(--text-faint)]">/</span>
                <span className="text-xl sm:text-2xl font-bold text-down">{fmtInt(s.down5)}</span>
              </div>
              <div className="mt-2 text-xs text-[var(--text-muted)]">
                竞价平盘：{fmtInt(s.flat)} 只
              </div>
            </div>

            <div className="card p-4 col-span-2 lg:col-span-1">
              <div className="text-xs text-[var(--text-muted)] font-medium">昨日首板今日竞价</div>
              {firstSum ? (
                <>
                  <div className="mt-1.5 flex items-baseline gap-2 whitespace-nowrap">
                    <span className={`text-xl sm:text-2xl font-bold ${pctColorClass(firstSum.median_pct)}`}>
                      {fmtPct(firstSum.median_pct)}
                    </span>
                    <span className="text-xs text-[var(--text-muted)]">中位</span>
                  </div>
                  <div className="mt-2 text-xs text-[var(--text-muted)]">
                    顶一字 <strong className="text-up">{firstSum.one_word_up}</strong> · 核按钮 <strong className="text-down">{firstSum.nuke}</strong> / {firstSum.total}
                  </div>
                </>
              ) : (
                <div className="mt-2 text-xs text-[var(--text-muted)]">历史回放未含首板明细</div>
              )}
            </div>
          </section>

          {/* Perspective 2: Yesterday's Multi-Board Ladder Auction Exam */}
          <section className="card p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <Flame className="w-4 h-4 text-up" />
                <h2 className="font-bold text-base">视角二 · 昨日连板梯队「09:25 竞价大考」</h2>
                <span className="text-xs text-[var(--text-muted)]">
                  共 {exam.length} 只昨日 ≥2 板高标（按高度降序）{canCompare ? ' · 已叠加盘中现价对照真伪强弱' : ''}
                </span>
              </div>
              <Link to="/stocks?tab=ladder" className="text-xs font-semibold text-[var(--accent)] hover:underline inline-flex items-center gap-0.5">
                完整连板天梯 <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>

            {exam.length === 0 ? (
              <div className="py-6 text-center text-xs text-[var(--text-muted)]">
                该交易日无昨日 ≥2 板高标竞价对照记录（历史早于近 35 日的归档仅保留竞价资金雷达与行业矩阵）。
              </div>
            ) : (
              <div className="overflow-x-auto -mx-2 px-2">
                <table className="w-full text-xs sm:text-[13px] tabular-nums">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                      <th className="py-2 pr-2">标的</th>
                      <th className="py-2 pr-2">昨高度</th>
                      <th className="py-2 pr-2">归因 / 行业</th>
                      <th className="py-2 pr-2 text-right">09:25 竞价</th>
                      <th className="py-2 pr-2 text-right">竞价额 / 竞昨比</th>
                      <th className="py-2 pr-2">竞价定性</th>
                      {canCompare && <th className="py-2 pr-2 text-right">现价 / 竞→现差</th>}
                      <th className="py-2 text-right">自选</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {exam.map((row) => {
                      const watched = isWatched(row.code)
                      return (
                        <tr key={row.code} onClick={() => openStock(row.code)} className="hover:bg-[var(--bg-subtle)] cursor-pointer">
                          <td className="py-2.5 pr-2 whitespace-nowrap">
                            <div className="font-bold text-[var(--text-primary)]">{row.name}</div>
                            <div className="text-[11px] font-mono text-[var(--text-muted)]">{row.code}</div>
                          </td>
                          <td className="py-2.5 pr-2 whitespace-nowrap">
                            <span className={`px-2 py-0.5 rounded font-bold text-xs ${row.prev_boards >= 4 ? 'badge-up' : 'badge-neutral'}`}>
                              昨{row.prev_boards}板
                            </span>
                          </td>
                          <td className="py-2.5 pr-2 max-w-[200px] truncate text-[var(--text-secondary)]" title={row.theme}>
                            {row.theme || row.industry || '—'}
                          </td>
                          <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                            <span className={`font-bold text-sm ${pctColorClass(row.auction_pct)}`}>{fmtPct(row.auction_pct)}</span>
                            <div className="text-[11px] text-[var(--text-muted)]">{fmtNum(row.auction_price, 2)}</div>
                          </td>
                          <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                            <div className="font-semibold">{row.auction_amount_yi != null ? `${fmtNum(row.auction_amount_yi, 2)}亿` : '—'}</div>
                            <div className="text-[11px] text-[var(--text-muted)]">
                              {row.auction_prev_ratio != null
                                ? `竞昨 ${fmtNum(row.auction_prev_ratio, 1)}%`
                                : row.volume_ratio != null
                                  ? `量比 ${fmtNum(row.volume_ratio, 1)}`
                                  : '—'}
                            </div>
                          </td>
                          <td className="py-2.5 pr-2 whitespace-nowrap">
                            <span className={`text-[11px] px-2 py-0.5 rounded font-semibold ${toneClass(row.status_tone)}`}>
                              {row.status_label}
                            </span>
                          </td>
                          {canCompare && (
                            <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                              <div className="flex items-center justify-end gap-1.5">
                                <span className={`font-bold ${pctColorClass(row.live_pct)}`}>{fmtPct(row.live_pct)}</span>
                                {row.live_tag && (
                                  <span className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${toneClass(row.live_tone)}`}>
                                    {row.live_tag}
                                  </span>
                                )}
                              </div>
                              {row.delta_vs_auction != null && (
                                <div className={`text-[11px] ${pctColorClass(row.delta_vs_auction)}`}>
                                  较竞价 {fmtPct(row.delta_vs_auction)}
                                </div>
                              )}
                            </td>
                          )}
                          <td className="py-2.5 text-right">
                            <button
                              onClick={(e) => { e.stopPropagation(); toggleWatchlist(row.code) }}
                              className="p-1 rounded-md hover:bg-[var(--bg-muted)]"
                            >
                              <Star className={`w-4 h-4 ${watched ? 'fill-amber-500 text-amber-500' : 'text-[var(--text-faint)]'}`} />
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Perspective 3: 4 Structured Attack & Risk Radars */}
          <section className="card p-4 sm:p-5 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Zap className="w-4 h-4 text-signal" />
                <h2 className="font-bold text-base">视角三 · 资金攻击与雷区雷达</h2>
              </div>
              <div className="flex flex-wrap gap-1 p-1 rounded-xl bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-xs font-semibold">
                {([
                  ['rush_buy', `🔥 爆量抢筹 (${(radars.rush_buy || []).length})`],
                  ['one_word_up', `🚀 一字涨停 (${(radars.one_word_up || []).length})`],
                  ['weak_to_strong', `♻️ 弱转强 (${(radars.weak_to_strong || []).length})`],
                  ['nuke_down', `☢️ 核按钮雷区 (${(radars.nuke_down || []).length})`],
                ] as const).map(([k, lbl]) => (
                  <button
                    key={k}
                    onClick={() => setRadarTab(k)}
                    className={`px-2.5 py-1 rounded-lg transition-colors ${
                      radarTab === k ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="text-xs text-[var(--text-muted)]">
              {radarTab === 'rush_buy' && '筛选 09:25 非一字板、高开 +2% 以上且竞价成交额 ≥ 500 万的标的，按「竞昨比 / 量比」降序，聚焦真正买得到的资金抢筹方向。'}
              {radarTab === 'one_word_up' && '09:25 直接顶一字涨停的标的，按连板高度与竞价成交额排序，观察资金硬顶的核心主线。'}
              {radarTab === 'weak_to_strong' && '昨日炸板/回落或强势涨停股今日竞价红盘承接的标的（高辨识度弱转强信号）。'}
              {radarTab === 'nuke_down' && '09:25 一字跌停或深水低开 ≤ -5% 的雷区标的，第一时间避开资金集体出逃的方向。'}
            </div>

            {radarRows.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--text-muted)]">当前条件下暂无命中标的。</div>
            ) : (
              <div className="overflow-x-auto -mx-2 px-2">
                <table className="w-full text-xs sm:text-[13px] tabular-nums">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                      <th className="py-2 pr-2">标的</th>
                      <th className="py-2 pr-2">行业 / 题材</th>
                      <th className="py-2 pr-2 text-right">09:25 竞价</th>
                      <th className="py-2 pr-2 text-right">竞价额</th>
                      <th className="py-2 pr-2 text-right">竞昨比 / 量比</th>
                      {canCompare && <th className="py-2 pr-2 text-right">现价 / 较竞价</th>}
                      <th className="py-2 text-right">自选</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {radarRows.map((row) => {
                      const watched = isWatched(row.code)
                      return (
                        <tr key={row.code} onClick={() => openStock(row.code)} className="hover:bg-[var(--bg-subtle)] cursor-pointer">
                          <td className="py-2.5 pr-2 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span className="font-bold text-[var(--text-primary)]">{row.name}</span>
                              {row.boards && row.boards >= 2 && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded badge-up font-bold">{row.boards}板</span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono text-[var(--text-muted)]">{row.code}</div>
                          </td>
                          <td className="py-2.5 pr-2 max-w-[180px] truncate text-[var(--text-secondary)]">
                            {row.theme || row.industry || '—'}
                          </td>
                          <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                            <span className={`font-bold ${pctColorClass(row.auction_pct)}`}>{fmtPct(row.auction_pct)}</span>
                            <span className="ml-1.5 text-[11px] text-[var(--text-muted)]">{fmtNum(row.auction_price, 2)}</span>
                          </td>
                          <td className="py-2.5 pr-2 text-right font-semibold whitespace-nowrap">
                            {row.auction_amount_yi != null ? `${fmtNum(row.auction_amount_yi, 2)}亿` : '—'}
                          </td>
                          <td className="py-2.5 pr-2 text-right whitespace-nowrap text-[var(--text-secondary)]">
                            {row.auction_prev_ratio != null ? (
                              <span className={row.auction_prev_ratio >= 10 ? 'text-up font-bold' : ''}>
                                竞昨 {fmtNum(row.auction_prev_ratio, 1)}%
                              </span>
                            ) : row.volume_ratio != null ? (
                              <span>量比 {fmtNum(row.volume_ratio, 1)}</span>
                            ) : (
                              '—'
                            )}
                          </td>
                          {canCompare && (
                            <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                              <span className={`font-bold ${pctColorClass(row.live_pct)}`}>{fmtPct(row.live_pct)}</span>
                              {row.delta_vs_auction != null && (
                                <span className={`ml-1.5 text-[11px] ${pctColorClass(row.delta_vs_auction)}`}>
                                  ({fmtPct(row.delta_vs_auction)})
                                </span>
                              )}
                            </td>
                          )}
                          <td className="py-2.5 text-right">
                            <button
                              onClick={(e) => { e.stopPropagation(); toggleWatchlist(row.code) }}
                              className="p-1 rounded-md hover:bg-[var(--bg-muted)]"
                            >
                              <Star className={`w-4 h-4 ${watched ? 'fill-amber-500 text-amber-500' : 'text-[var(--text-faint)]'}`} />
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Bottom Grid: Perspective 4 (Industry Strength Matrix) + Perspective 5 (Watchlist & Abnormal Redline) */}
          <section className="grid lg:grid-cols-2 gap-4">
            {/* Perspective 4: Industry Auction Strength Matrix */}
            <div className="card p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <TrendingUp className="w-4 h-4 text-[var(--accent)]" />
                  <h2 className="font-bold text-base">视角四 · 行业竞价强弱矩阵</h2>
                  <span className="text-[11px] text-[var(--text-muted)]">点击行业看成分股</span>
                </div>
                <div className="flex items-center gap-2.5">
                  {allIndsCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowAllIndustries((v) => !v)}
                      className={`text-xs px-2 py-0.5 rounded-lg border font-medium transition-colors ${
                        showAllIndustries
                          ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                          : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--accent)] hover:text-[var(--accent)]'
                      }`}
                    >
                      {showAllIndustries ? '返回强弱 Top 6' : `全部行业 (${allIndsCount})`}
                    </button>
                  )}
                  <Link to="/market?tab=industry" className="text-xs text-[var(--accent)] hover:underline">
                    申万行业象限 →
                  </Link>
                </div>
              </div>

              {showAllIndustries ? (
                <div className="space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative flex-1 min-w-[150px]">
                      <Search className="w-3.5 h-3.5 text-[var(--text-faint)] absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={indSearch}
                        onChange={(e) => setIndSearch(e.target.value)}
                        placeholder="搜索行业名称（如 软件服务 / 旅游）"
                        className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs focus:outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                    <div className="flex gap-1 p-0.5 rounded-lg bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-[11px] font-semibold">
                      {([
                        ['avg_pct', '按竞价均涨'],
                        ['amount_yi', '按竞价额'],
                        ['up_ratio', '按红盘率'],
                      ] as const).map(([k, lbl]) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() => setIndSort(k)}
                          className={`px-2 py-1 rounded-md transition-colors ${
                            indSort === k ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-secondary)]'
                          }`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="max-h-[420px] overflow-y-auto pr-1 grid sm:grid-cols-2 gap-2 tabular-nums">
                    {filteredAllIndustries.map((ind) => (
                      <button
                        type="button"
                        key={ind.industry}
                        onClick={() => openIndustryDrill(ind.industry)}
                        className="w-full text-left p-2.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] hover:border-[var(--accent)] hover:bg-[var(--bg-surface)] transition-colors cursor-pointer group flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)] truncate flex items-center gap-1">
                            <span className="truncate">{ind.industry}</span>
                            <span className="text-[10px] font-normal text-[var(--text-faint)] shrink-0">({ind.count})</span>
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)]">
                            红盘 {fmtPct(ind.up_ratio, 0, false)} · 额 {fmtNum(ind.amount_yi, 1)}亿
                            {ind.limit_up > 0 ? ` · ${ind.limit_up}一字` : ''}
                            {ind.limit_down > 0 ? ` · ${ind.limit_down}跌停` : ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <span className={`font-bold text-sm ${pctColorClass(ind.avg_pct)}`}>{fmtPct(ind.avg_pct)}</span>
                          <ChevronRight className="w-3.5 h-3.5 text-[var(--text-faint)] group-hover:text-[var(--accent)] transition-transform group-hover:translate-x-0.5" />
                        </div>
                      </button>
                    ))}
                    {filteredAllIndustries.length === 0 && (
                      <div className="col-span-2 py-8 text-center text-xs text-[var(--text-muted)]">未匹配到对应行业。</div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="grid sm:grid-cols-2 gap-3 tabular-nums">
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-up">竞价领涨 Top 6 行业</div>
                    {strongInds.map((ind) => (
                      <button
                        type="button"
                        key={ind.industry}
                        onClick={() => openIndustryDrill(ind.industry)}
                        className="w-full text-left p-2.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] hover:border-[var(--accent)] hover:bg-[var(--bg-surface)] transition-colors cursor-pointer group flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)] truncate flex items-center gap-1">
                            <span className="truncate">{ind.industry}</span>
                            <span className="text-[10px] font-normal text-[var(--text-faint)] shrink-0">({ind.count})</span>
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)]">
                            红盘 {fmtPct(ind.up_ratio, 0, false)} · 额 {fmtNum(ind.amount_yi, 1)}亿{ind.limit_up > 0 ? ` · ${ind.limit_up}一字` : ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <span className={`font-bold text-sm ${pctColorClass(ind.avg_pct)}`}>{fmtPct(ind.avg_pct)}</span>
                          <ChevronRight className="w-3.5 h-3.5 text-[var(--text-faint)] group-hover:text-[var(--accent)] transition-transform group-hover:translate-x-0.5" />
                        </div>
                      </button>
                    ))}
                  </div>

                  <div className="space-y-2">
                    <div className="text-xs font-bold text-down">竞价领跌 / 核按钮集中 Top 6</div>
                    {weakInds.map((ind) => (
                      <button
                        type="button"
                        key={ind.industry}
                        onClick={() => openIndustryDrill(ind.industry)}
                        className="w-full text-left p-2.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] hover:border-[var(--accent)] hover:bg-[var(--bg-surface)] transition-colors cursor-pointer group flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)] truncate flex items-center gap-1">
                            <span className="truncate">{ind.industry}</span>
                            <span className="text-[10px] font-normal text-[var(--text-faint)] shrink-0">({ind.count})</span>
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)]">
                            红盘 {fmtPct(ind.up_ratio, 0, false)} · 额 {fmtNum(ind.amount_yi, 1)}亿{ind.limit_down > 0 ? ` · ${ind.limit_down}跌停` : ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <span className={`font-bold text-sm ${pctColorClass(ind.avg_pct)}`}>{fmtPct(ind.avg_pct)}</span>
                          <ChevronRight className="w-3.5 h-3.5 text-[var(--text-faint)] group-hover:text-[var(--accent)] transition-transform group-hover:translate-x-0.5" />
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Perspective 5: Watchlist Auction Health + Severe Abnormal Redline Check */}
            <div className="card p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-signal" />
                  <h2 className="font-bold text-base">视角五 · 自选竞价体检 & 异动红线</h2>
                </div>
                <Link to="/stocks?tab=abnormal" className="text-xs text-[var(--accent)] hover:underline">
                  异动雷达 →
                </Link>
              </div>

              {/* Severe Abnormal Monitor Auction Check */}
              {abnRows.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-bold text-signal">严重异动红线股 09:25 竞价距触发价</div>
                  <div className="space-y-1.5 tabular-nums">
                    {abnRows.map((a) => (
                      <div
                        key={a.code}
                        onClick={() => openStock(a.code)}
                        className="p-2.5 rounded-xl bg-amber-500/8 border border-amber-400/30 hover:border-amber-400 cursor-pointer flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <span className="font-bold text-[var(--text-primary)]">{a.name}</span>
                          <span className="ml-1.5 font-mono text-[11px] text-[var(--text-muted)]">{a.code}</span>
                          <div className="text-[11px] text-[var(--text-secondary)]">
                            {a.rule_label} · 触发价 <strong>{fmtNum(a.trigger_price, 2)}</strong>
                            {a.gap_to_trigger_pct != null && (
                              <> · 竞价距触发 <strong className={a.gap_to_trigger_pct <= 3 ? 'text-up' : ''}>{fmtPct(a.gap_to_trigger_pct)}</strong></>
                            )}
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className={`font-bold ${pctColorClass(a.auction_pct)}`}>{fmtPct(a.auction_pct)}</div>
                          <div className="text-[11px] text-[var(--text-muted)]">{fmtNum(a.auction_price, 2)}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Personal Watchlist Auction Check */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[var(--text-primary)]">我的自选股 09:25 竞价体检 ({wlRows.length})</span>
                  <button onClick={() => setSearchOpen(true)} className="text-[11px] text-[var(--accent)] hover:underline font-medium">
                    + 添加自选
                  </button>
                </div>
                {wlRows.length === 0 ? (
                  <div className="p-5 rounded-xl bg-[var(--bg-subtle)] text-center text-xs text-[var(--text-muted)]">
                    暂未添加自选股，按 Ctrl+K 搜索添加后，每天 09:25 在此自动体检高开/低开与竞价放量情况。
                  </div>
                ) : (
                  <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-hidden text-xs tabular-nums">
                    {wlRows.map((w) => (
                      <div
                        key={w.code}
                        onClick={() => openStock(w.code)}
                        className="px-3 py-2 hover:bg-[var(--bg-subtle)] cursor-pointer flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0 flex items-center gap-2">
                          <div>
                            <div className="font-semibold text-[var(--text-primary)]">{w.name}</div>
                            <div className="text-[10px] font-mono text-[var(--text-muted)]">{w.code}</div>
                          </div>
                          {w.alert_tag && (
                            <span className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${toneClass(w.alert_tone)}`}>
                              {w.alert_tag}
                            </span>
                          )}
                        </div>
                        <div className="text-right shrink-0">
                          <div>
                            <span className="text-[var(--text-muted)] mr-1">竞价</span>
                            <span className={`font-bold ${pctColorClass(w.auction_pct)}`}>{fmtPct(w.auction_pct)}</span>
                            {canCompare && w.live_pct != null && (
                              <>
                                <span className="mx-1 text-[var(--text-faint)]">→</span>
                                <span className={`font-bold ${pctColorClass(w.live_pct)}`}>{fmtPct(w.live_pct)}</span>
                              </>
                            )}
                          </div>
                          <div className="text-[10px] text-[var(--text-muted)]">
                            {w.auction_amount_yi != null ? `竞价额 ${fmtNum(w.auction_amount_yi, 2)}亿` : ''}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </section>
        </>
      )}

      {/* Industry Auction Constituent Drilldown Drawer */}
      {drillIndustry && (
        <div
          className="fixed inset-0 z-[80] bg-black/40 backdrop-blur-[1px] flex justify-end"
          onClick={closeIndustryDrill}
        >
          <aside
            className="w-full max-w-2xl h-full bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-lg font-bold text-[var(--text-primary)] truncate">{drillIndustry}</h3>
                  <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[var(--text-secondary)] font-medium">
                    09:25 行业竞价成分股
                  </span>
                  {drillData?.trade_date && (
                    <span className="text-xs text-[var(--text-muted)] tabular-nums">
                      {drillData.trade_date}
                      {drillData.can_compare_live && drillData.live_quote_time
                        ? ` · 实时对照 ${String(drillData.live_quote_time).slice(11, 16)}`
                        : ''}
                    </span>
                  )}
                </div>
                {drillData?.summary && (
                  <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-secondary)] tabular-nums">
                    <span>
                      均涨{' '}
                      <strong className={pctColorClass(drillData.summary.avg_pct)}>
                        {fmtPct(drillData.summary.avg_pct)}
                      </strong>
                    </span>
                    <span>
                      红盘 <strong className="text-up">{drillData.summary.up}</strong> / 绿盘{' '}
                      <strong className="text-down">{drillData.summary.down}</strong>（
                      {fmtPct(drillData.summary.up_ratio, 0, false)}）
                    </span>
                    <span>
                      竞价额 <strong>{fmtNum(drillData.summary.amount_yi, 2)}亿</strong>
                    </span>
                    {drillData.summary.limit_up > 0 && (
                      <span className="text-up font-semibold">一字涨停 {drillData.summary.limit_up} 只</span>
                    )}
                    {drillData.summary.limit_down > 0 && (
                      <span className="text-down font-semibold">一字跌停 {drillData.summary.limit_down} 只</span>
                    )}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => openIndustryDrill(drillIndustry, true)}
                  className="p-1.5 rounded-lg hover:bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                  title="刷新该行业竞价明细"
                >
                  <RefreshCw className={`w-4 h-4 ${drillLoading ? 'animate-spin' : ''}`} />
                </button>
                <button
                  type="button"
                  onClick={closeIndustryDrill}
                  className="p-1.5 rounded-lg hover:bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                  title="关闭 (Esc)"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Filter & Sort Controls */}
            <div className="px-5 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative flex-1 min-w-[160px]">
                  <Search className="w-3.5 h-3.5 text-[var(--text-faint)] absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={drillQuery}
                    onChange={(e) => setDrillQuery(e.target.value)}
                    placeholder="过滤成分股名称或代码..."
                    className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs focus:outline-none focus:border-[var(--accent)]"
                  />
                </div>
                <div className="flex flex-wrap gap-1 text-[11px] font-semibold">
                  {([
                    ['all', '全部'],
                    ['up', '红盘'],
                    ['up3', '高开≥3%'],
                    ['down3', '深跌≤-3%'],
                  ] as const).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setDrillFilter(k)}
                      className={`px-2 py-1 rounded-lg border transition-colors ${
                        drillFilter === k
                          ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                          : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--accent)]'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                <div className="flex flex-wrap items-center gap-1">
                  <span className="text-[var(--text-muted)] mr-1">排序：</span>
                  {(
                    [
                      ['auction_pct', '竞价涨幅'],
                      ['auction_amount_yi', '竞价额'],
                      ['auction_prev_ratio', '竞昨比'],
                      ...(drillData?.can_compare_live
                        ? ([
                            ['live_pct', '现价涨幅'],
                            ['delta_vs_auction', '较竞价差'],
                          ] as const)
                        : []),
                    ] as readonly [DrillSortKey, string][]
                  ).map(([k, lbl]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setDrillSort(k)}
                      className={`px-2 py-0.5 rounded-md font-semibold transition-colors ${
                        drillSort === k
                          ? 'bg-[var(--accent)]/12 text-[var(--accent)]'
                          : 'text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                <span className="text-[var(--text-muted)] tabular-nums">
                  显示 {drillStocks.length} / {drillData?.stocks?.length || 0} 只 · 点击任意标的看 K 线
                </span>
              </div>
            </div>

            {/* Constituent Table */}
            <div className="flex-1 overflow-y-auto px-5 py-2">
              {drillLoading && !drillData ? (
                <div className="py-16 text-center text-xs text-[var(--text-muted)]">正在加载 {drillIndustry} 成分股竞价明细...</div>
              ) : drillError ? (
                <div className="py-12 text-center space-y-2">
                  <div className="text-xs text-up">{drillError}</div>
                  <button
                    type="button"
                    onClick={() => openIndustryDrill(drillIndustry, true)}
                    className="px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white text-xs font-semibold"
                  >
                    重试
                  </button>
                </div>
              ) : drillStocks.length === 0 ? (
                <div className="py-16 text-center text-xs text-[var(--text-muted)]">当前筛选条件下暂无成分股。</div>
              ) : (
                <table className="w-full text-xs sm:text-[13px] tabular-nums">
                  <thead className="sticky top-0 bg-[var(--bg-surface)] z-10">
                    <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                      <th className="py-2 pr-2">标的</th>
                      <th className="py-2 pr-2 text-right">09:25 竞价</th>
                      <th className="py-2 pr-2 text-right">竞价额</th>
                      <th className="py-2 pr-2 text-right">竞昨比 / 量比</th>
                      {drillData?.can_compare_live && <th className="py-2 pr-2 text-right">现价 / 较竞价</th>}
                      <th className="py-2 text-right">自选</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {drillStocks.map((row) => {
                      const watched = isWatched(row.code)
                      return (
                        <tr
                          key={row.code}
                          onClick={() => openStock(row.code)}
                          className="hover:bg-[var(--bg-subtle)] cursor-pointer"
                        >
                          <td className="py-2.5 pr-2 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span className="font-bold text-[var(--text-primary)]">{row.name}</span>
                              {row.limit_status === 'U' && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded badge-up font-bold">一字涨停</span>
                              )}
                              {row.limit_status === 'D' && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded badge-down font-bold">一字跌停</span>
                              )}
                              {row.boards && row.boards >= 2 && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded badge-up font-bold">{row.boards}板</span>
                              )}
                              {!row.trading && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded badge-neutral">停牌</span>
                              )}
                            </div>
                            <div className="text-[11px] font-mono text-[var(--text-muted)]">
                              {row.code}
                              {row.prev_boards >= 1 ? ` · 昨${row.prev_boards}板` : ''}
                            </div>
                          </td>
                          <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                            <div className={`font-bold ${pctColorClass(row.auction_pct)}`}>{fmtPct(row.auction_pct)}</div>
                            <div className="text-[11px] text-[var(--text-muted)]">{fmtNum(row.auction_price, 2)}</div>
                          </td>
                          <td className="py-2.5 pr-2 text-right font-semibold whitespace-nowrap">
                            {row.auction_amount_yi != null ? `${fmtNum(row.auction_amount_yi, 2)}亿` : '—'}
                          </td>
                          <td className="py-2.5 pr-2 text-right whitespace-nowrap text-[var(--text-secondary)]">
                            {row.auction_prev_ratio != null ? (
                              <span className={row.auction_prev_ratio >= 10 ? 'text-up font-bold' : ''}>
                                竞昨 {fmtNum(row.auction_prev_ratio, 1)}%
                              </span>
                            ) : row.volume_ratio != null ? (
                              <span>量比 {fmtNum(row.volume_ratio, 1)}</span>
                            ) : (
                              '—'
                            )}
                          </td>
                          {drillData?.can_compare_live && (
                            <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                              <div className="flex items-center justify-end gap-1">
                                <span className={`font-bold ${pctColorClass(row.live_pct)}`}>{fmtPct(row.live_pct)}</span>
                                {row.live_tag && (
                                  <span className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${toneClass(row.live_tone)}`}>
                                    {row.live_tag}
                                  </span>
                                )}
                              </div>
                              {row.delta_vs_auction != null && (
                                <div className={`text-[11px] ${pctColorClass(row.delta_vs_auction)}`}>
                                  较竞价 {fmtPct(row.delta_vs_auction)}
                                </div>
                              )}
                            </td>
                          )}
                          <td className="py-2.5 text-right">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                toggleWatchlist(row.code)
                              }}
                              className="p-1 rounded-md hover:bg-[var(--bg-muted)]"
                            >
                              <Star className={`w-4 h-4 ${watched ? 'fill-amber-500 text-amber-500' : 'text-[var(--text-faint)]'}`} />
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  )
}
