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
} from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet } from '../lib/api'
import { fmtInt, fmtNum, fmtPct, fmtYi, pctColorClass, toneClass } from '../lib/format'
import { useAutoRefresh } from '../lib/useAutoRefresh'
import { EChart } from '../components/EChart'

type RadarKey = 'rush_buy' | 'one_word_up' | 'weak_to_strong' | 'nuke_down'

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
    if (nextRaw) setParams({ date: nextRaw }, { replace: true })
    else setParams({}, { replace: true })
  }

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
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-[var(--accent)]" />
                  <h2 className="font-bold text-base">视角四 · 行业竞价强弱矩阵</h2>
                </div>
                <Link to="/market?tab=industry" className="text-xs text-[var(--accent)] hover:underline">
                  申万行业象限 →
                </Link>
              </div>

              <div className="grid sm:grid-cols-2 gap-3 tabular-nums">
                <div className="space-y-2">
                  <div className="text-xs font-bold text-up">竞价领涨 Top 6 行业</div>
                  {strongInds.map((ind) => (
                    <div key={ind.industry} className="p-2.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-semibold text-[var(--text-primary)] truncate">{ind.industry}</div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          红盘 {fmtPct(ind.up_ratio, 0, false)} · 额 {fmtNum(ind.amount_yi, 1)}亿{ind.limit_up > 0 ? ` · ${ind.limit_up}一字` : ''}
                        </div>
                      </div>
                      <span className={`font-bold text-sm shrink-0 ${pctColorClass(ind.avg_pct)}`}>{fmtPct(ind.avg_pct)}</span>
                    </div>
                  ))}
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-bold text-down">竞价领跌 / 核按钮集中 Top 6</div>
                  {weakInds.map((ind) => (
                    <div key={ind.industry} className="p-2.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <div className="font-semibold text-[var(--text-primary)] truncate">{ind.industry}</div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          红盘 {fmtPct(ind.up_ratio, 0, false)} · 额 {fmtNum(ind.amount_yi, 1)}亿{ind.limit_down > 0 ? ` · ${ind.limit_down}跌停` : ''}
                        </div>
                      </div>
                      <span className={`font-bold text-sm shrink-0 ${pctColorClass(ind.avg_pct)}`}>{fmtPct(ind.avg_pct)}</span>
                    </div>
                  ))}
                </div>
              </div>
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
    </div>
  )
}
