import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  RefreshCw,
  Flame,
  TrendingUp,
  Star,
  ArrowRight,
  Clock,
  ShieldCheck,
  Newspaper,
  Sparkles,
  Plus,
  Zap,
  Monitor,
  LayoutGrid,
  Compass,
} from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet } from '../lib/api'
import { fmtInt, fmtNum, fmtPct, fmtYi, pctColorClass, toneClass } from '../lib/format'
import { useAutoRefresh } from '../lib/useAutoRefresh'
import { MarketPortraitView } from '../components/MarketPortraitView'
import { useIntradayNews } from '../components/IntradayNewsWire'

const IndexResonancePanel = lazy(() =>
  import('../components/IndexResonancePanel').then((m) => ({ default: m.IndexResonancePanel }))
)
const InstitutionRadarPanel = lazy(() =>
  import('../components/InstitutionRadarPanel').then((m) => ({ default: m.InstitutionRadarPanel }))
)
const IntradayNewsFeedCard = lazy(() =>
  import('../components/IntradayNewsWire').then((m) => ({ default: m.IntradayNewsFeedCard }))
)
const IntradayNewsStrip = lazy(() =>
  import('../components/IntradayNewsWire').then((m) => ({ default: m.IntradayNewsStrip }))
)

const COCKPIT_VIEW_KEY = 'chilam_v2_cockpit_view_v2'

export function CockpitPage() {
  const { watchlist, isWatched, toggleWatchlist, openStock, setSearchOpen } = useApp()
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [trendTab, setTrendTab] = useState<'rps' | 'breakout' | 'etf'>('rps')
  const [ladderView, setLadderView] = useState<'today' | 'prev'>('today')
  const [showMethod, setShowMethod] = useState(false)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [newsFeedExpanded, setNewsFeedExpanded] = useState(true)
  const newsFeedRef = useRef<HTMLDivElement | null>(null)
  const [viewMode, setViewMode] = useState<'portrait' | 'desk' | 'overview'>(() => {
    try {
      const saved = localStorage.getItem(COCKPIT_VIEW_KEY)
      if (saved === 'portrait' || saved === 'desk' || saved === 'overview') return saved
    } catch {}
    return 'portrait'
  })

  const switchViewMode = (m: 'portrait' | 'desk' | 'overview') => {
    setViewMode(m)
    try {
      localStorage.setItem(COCKPIT_VIEW_KEY, m)
    } catch {}
  }

  const renderModeSwitcher = (active: 'portrait' | 'desk' | 'overview') => (
    <div className="flex items-center p-0.5 rounded-lg bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-xs">
      <button
        onClick={() => switchViewMode('portrait')}
        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md transition-colors ${
          active === 'portrait'
            ? 'bg-[var(--bg-surface)] text-[var(--accent)] font-semibold shadow-xs'
            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
        }`}
        title="市场形象与共识推演（默认首页：风格基因、拥挤盲区、语境锚定标的与反身性自检）"
      >
        <Compass className="w-3.5 h-3.5" />
        市场形象
      </button>
      <button
        onClick={() => switchViewMode('desk')}
        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md transition-colors ${
          active === 'desk'
            ? 'bg-[var(--bg-surface)] text-[var(--accent)] font-semibold shadow-xs'
            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
        }`}
        title="一屏高密度盘中交易副屏（含宽基指数共振脉冲雷达与实时电报）"
      >
        <Monitor className="w-3.5 h-3.5" />
        交易副屏
      </button>
      <button
        onClick={() => switchViewMode('overview')}
        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md transition-colors ${
          active === 'overview'
            ? 'bg-[var(--bg-surface)] text-[var(--accent)] font-semibold shadow-xs'
            : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] font-medium'
        }`}
        title="全站指标卡片、连板天梯与趋势榜纵览"
      >
        <LayoutGrid className="w-3.5 h-3.5" />
        全景纵览
      </button>
    </div>
  )

  const load = async (forceRefresh = false, silent = false) => {
    if (!silent) setLoading(true)
    setError('')
    try {
      const sp = new URLSearchParams()
      if (watchlist.length) sp.set('watchlist', watchlist.join(','))
      if (forceRefresh) sp.set('refresh', '1')
      const qs = sp.toString() ? `?${sp.toString()}` : ''
      const res = await apiGet(`/api/v2/cockpit${qs}`)
      setData(res)
      if (!silent) {
        if (res?.thermometer?.is_live) {
          setLadderView('prev')
        } else if (res?.short_term?.today_leaders?.length) {
          setLadderView('today')
        }
      }
    } catch (e: any) {
      if (!silent) setError(e.message || '加载失败')
    } finally {
      if (!silent) setLoading(false)
    }
  }

  const needsCockpitPayload = viewMode !== 'portrait'

  useEffect(() => {
    if (!needsCockpitPayload) {
      setLoading(false)
      return
    }
    load(false, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [watchlist.join(','), needsCockpitPayload])

  const isLiveSession = data?.session?.mode === 'intraday' || data?.session?.mode === 'auction'
  useAutoRefresh(() => load(false, true), 30_000, autoRefresh && isLiveSession && needsCockpitPayload)
  const wlItems: any[] = data?.watchlist_health || []
  const watchNames = useMemo(
    () => wlItems.map((x: any) => String(x.name || '')).filter((n: string) => n.length >= 2),
    [wlItems]
  )
  const newsWire = useIntradayNews(isLiveSession, autoRefresh, viewMode === 'desk')

  if (viewMode === 'portrait') {
    return (
      <MarketPortraitView
        session={data?.session}
        thermometer={data?.thermometer}
        aucBanner={data?.auction_banner}
        isLiveSession={isLiveSession}
        headerRight={
          <>
            {renderModeSwitcher('portrait')}
            <Link
              to="/auction"
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-[var(--border-subtle)] text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]/30"
            >
              <Zap className="w-3.5 h-3.5" /> 竞价
            </Link>
          </>
        }
      />
    )
  }

  if (loading && !data) {
    return (
      <div className="space-y-4 animate-pulse">
        <div className="h-28 card" />
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
          {Array.from({ length: 6 }).map((_, i) => <div key={i} className="h-24 card" />)}
        </div>
        <div className="grid lg:grid-cols-2 gap-4">
          <div className="h-80 card" />
          <div className="h-80 card" />
        </div>
      </div>
    )
  }

  if (error && !data) {
    return (
      <div className="card p-8 text-center space-y-3">
        <div className="text-sm text-up font-medium">{error}</div>
        <button onClick={() => load(true)} className="px-4 py-2 rounded-xl bg-[var(--accent)] text-white text-xs font-semibold">
          重试加载
        </button>
      </div>
    )
  }

  const t = data?.thermometer || {}
  const plain = data?.plain_read || {}
  const session = data?.session || {}
  const pub = data?.publication || {}
  const st = data?.short_term || {}
  const tr = data?.trend || {}
  const aucBanner = data?.auction_banner
  const upPct = Math.min(100, Math.max(0, t.up_ratio ?? 50))
  const deskThemes: any[] = (st.hot_themes || []).slice(0, 6)
  const deskLeaders: any[] = (t.is_live ? (st.prev_leaders || st.today_leaders || []) : (st.today_leaders || [])).slice(0, 6)

  if (viewMode === 'desk') {
    return (
      <div className="space-y-3.5">
        {/* Compact Single-Row Trading Secondary Screen Header */}
        <section className="card px-4 py-3 flex flex-wrap items-center justify-between gap-3 tabular-nums">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ${
                session.mode === 'intraday'
                  ? 'badge-up'
                  : session.mode === 'auction'
                  ? 'badge-signal'
                  : 'badge-accent'
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full bg-current ${isLiveSession ? 'animate-pulse' : ''}`} />
              {session.label || '交易副屏'}
            </span>
            <h1 className="text-base sm:text-lg font-bold tracking-tight">盘中交易副屏</h1>
            <span className="text-xs text-[var(--text-muted)] inline-flex items-center gap-1">
              <Clock className="w-3.5 h-3.5" />
              {t.is_live ? `30s 实时 ${t.quote_time}` : `口径 ${t.quote_time || pub.asof || '最新'}`}
            </span>
            <span className="hidden md:inline-flex items-center gap-2 pl-2 ml-1 border-l border-[var(--border-subtle)] text-xs">
              <span>
                涨跌 <strong className="text-up">{fmtInt(t.up_count)}</strong> / <strong className="text-down">{fmtInt(t.down_count)}</strong>
                <span className="text-[var(--text-muted)] ml-1">({fmtPct(upPct, 0, false)})</span>
              </span>
              <span className="text-[var(--border-strong)]">|</span>
              <span>两市 <strong>{fmtYi(t.amount_yi, 0)}</strong></span>
              <span className="text-[var(--border-strong)]">|</span>
              <span>
                涨停 <strong className="text-up">{fmtInt(t.limit_up)}</strong> · 跌停 <strong className="text-down">{fmtInt(t.limit_down)}</strong>
                {t.seal_rate != null && <span className="text-[var(--text-muted)] ml-1">封板 {fmtNum(t.seal_rate, 0)}%</span>}
              </span>
            </span>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            {renderModeSwitcher('desk')}
            {isLiveSession && (
              <button
                onClick={() => setAutoRefresh((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-xs font-medium ${
                  autoRefresh
                    ? 'border-[var(--down)]/40 bg-[var(--down-soft)] text-down'
                    : 'border-[var(--border-subtle)] text-[var(--text-muted)]'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full bg-current ${autoRefresh ? 'animate-pulse' : ''}`} />
                {autoRefresh ? '30s' : '暂停'}
              </button>
            )}
            <Link
              to="/auction"
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-subtle)] text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]/30"
            >
              <Zap className="w-3.5 h-3.5" /> 竞价
            </Link>
            <button
              onClick={() => load(true, false)}
              disabled={loading}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] text-xs font-semibold"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
          </div>
        </section>

        {/* Live 7x24 Breaking News Rotating Ticker Strip (Always visible, 1 line, zero collision) */}
        <Suspense fallback={<div className="h-10 card animate-pulse" />}>
          <IntradayNewsStrip
            items={newsWire.items}
            newIds={newsWire.newIds}
            watchNames={watchNames}
            onExpandFeed={() => {
              setNewsFeedExpanded(true)
              newsFeedRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
            }}
          />
        </Suspense>

        {/* Single-Screen High-Density 12-Col Workspace (Zero Tab Switching) */}
        <Suspense fallback={<div className="h-24 card animate-pulse" />}>
          <InstitutionRadarPanel mode="compact" />
        </Suspense>
        <section className="grid xl:grid-cols-12 gap-3.5 items-start">
          {/* Left 8 Cols: Index Resonance Pulse Radar + Independent Live News Telegraph Feed */}
          <div className="xl:col-span-8 min-w-0 space-y-3.5">
            <Suspense fallback={<div className="h-72 card animate-pulse" />}>
              <IndexResonancePanel
                mode="intraday"
                isLive={isLiveSession}
                autoRefresh={autoRefresh}
                compact
                watchlistItems={wlItems}
              />
            </Suspense>
            <div ref={newsFeedRef}>
              <Suspense fallback={null}>
                <IntradayNewsFeedCard
                  items={newsWire.items}
                  loading={newsWire.loading}
                  newIds={newsWire.newIds}
                  watchNames={watchNames}
                  onRefresh={() => newsWire.refresh(true, false)}
                  expanded={newsFeedExpanded}
                  onToggleExpand={() => setNewsFeedExpanded((v) => !v)}
                />
              </Suspense>
            </div>
          </div>

          {/* Right 4 Cols: Mainline Themes/Leaders + Live Watchlist */}
          <div className="xl:col-span-4 space-y-3.5 min-w-0">
            {/* Compact Mainline Themes & Leaders */}
            <div className="card p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Flame className="w-4 h-4 text-up" />
                  <h2 className="font-bold text-sm">盘面主线与连板焦点</h2>
                </div>
                <Link to="/market" className="text-[11px] font-semibold text-[var(--accent)] hover:underline">
                  盘面详情 →
                </Link>
              </div>

              {deskThemes.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {deskThemes.map((th: any) => (
                    <Link
                      key={th.name}
                      to={`/market?tab=themes`}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] border border-[var(--border-subtle)] hover:border-[var(--accent)] text-[11px]"
                    >
                      <span className="font-medium text-[var(--text-primary)]">{th.name}</span>
                      <span className="font-bold text-up tabular-nums">{th.count}板</span>
                    </Link>
                  ))}
                </div>
              )}

              {deskLeaders.length > 0 && (
                <div className="divide-y divide-[var(--border-subtle)]/70 text-xs tabular-nums">
                  {deskLeaders.map((row: any) => (
                    <div
                      key={row.code}
                      onClick={() => openStock(row.code)}
                      className="py-1.5 flex items-center justify-between gap-2 hover:bg-[var(--bg-subtle)] px-1 rounded cursor-pointer"
                    >
                      <div className="min-w-0 flex items-center gap-1.5">
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold badge-up shrink-0">
                          {row.boards || row.limit_times || 1}板
                        </span>
                        <span className="font-semibold text-[var(--text-primary)] truncate">{row.name}</span>
                        <span className="text-[10px] text-[var(--text-muted)] truncate">{row.theme || row.industry || ''}</span>
                      </div>
                      <span className={`font-bold shrink-0 ${pctColorClass(row.pct_chg)}`}>
                        {row.pct_chg != null ? fmtPct(row.pct_chg) : '—'}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Compact Live Watchlist Monitor */}
            <div className="card p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Star className="w-4 h-4 text-amber-500 fill-amber-500" />
                  <h2 className="font-bold text-sm">我的自选实时盯盘</h2>
                  <span className="text-[11px] text-[var(--text-muted)]">({wlItems.length})</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setSearchOpen(true)}
                    className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-[var(--accent)] hover:underline"
                  >
                    <Plus className="w-3 h-3" /> 添加
                  </button>
                  <Link to="/watchlist" className="text-[11px] text-[var(--text-muted)] hover:text-[var(--accent)]">
                    管理
                  </Link>
                </div>
              </div>

              {wlItems.length === 0 ? (
                <div className="p-3 rounded-lg bg-[var(--bg-subtle)] text-center text-xs text-[var(--text-muted)] space-y-2">
                  <div>暂无自选，点击脉冲标的旁的星标或右上角添加即可同屏盯盘。</div>
                  <div className="flex justify-center flex-wrap gap-1.5">
                    {['600519.SH', '300750.SZ', '000158.SZ'].map((c) => (
                      <button
                        key={c}
                        onClick={() => toggleWatchlist(c)}
                        className="px-2 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[11px] hover:border-[var(--accent)]"
                      >
                        + {c}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="divide-y divide-[var(--border-subtle)]/70 max-h-[290px] overflow-y-auto text-xs tabular-nums">
                  {wlItems.map((item) => (
                    <div
                      key={item.code}
                      onClick={() => openStock(item.code)}
                      className="py-1.5 px-1 flex items-center justify-between gap-2 hover:bg-[var(--bg-subtle)] rounded cursor-pointer"
                    >
                      <div className="min-w-0">
                        <span className="font-semibold text-[var(--text-primary)]">{item.name}</span>
                        <span className="ml-1.5 text-[10px] font-mono text-[var(--text-muted)]">{item.code}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[var(--text-secondary)]">{fmtNum(item.close)}</span>
                        <span className={`font-bold w-14 text-right ${pctColorClass(item.pct_chg)}`}>
                          {item.pct_chg != null ? fmtPct(item.pct_chg) : '—'}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>
      </div>
    )
  }

  return (
    <div className="space-y-5">
      {/* Morning 09:15~09:45 Prominent Auction Quick-Jump Banner */}
      {aucBanner && (aucBanner.state === 'waiting' || aucBanner.prominent) && (
        <Link
          to="/auction"
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-xl border border-amber-400/50 bg-amber-500/10 hover:bg-amber-500/15 transition-colors text-xs sm:text-sm"
        >
          <div className="flex items-center gap-2 font-semibold text-amber-800 dark:text-amber-200">
            <Zap className="w-4 h-4 text-amber-500 shrink-0" />
            {aucBanner.state === 'waiting' ? (
              <span>{aucBanner.message} · 点击进入集合竞价台预热</span>
            ) : (
              <span>
                ⚡ 今日 {aucBanner.trade_date} 09:25 竞价快照已定格（成交 {fmtYi(aucBanner.amount_yi, 1)} · 红盘 {fmtPct(aucBanner.breadth_pct, 1, false)} · 一字涨停 {aucBanner.limit_up} / 跌停 {aucBanner.limit_down}）
              </span>
            )}
          </div>
          <span className="inline-flex items-center gap-1 font-bold text-amber-700 dark:text-amber-300 shrink-0">
            进入集合竞价全景台 <ArrowRight className="w-3.5 h-3.5" />
          </span>
        </Link>
      )}

      {/* Top Session & Plain-Language Market Read Hero */}
      <section className="card p-5 space-y-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 flex-wrap">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold ${
                session.mode === 'intraday'
                  ? 'badge-up'
                  : session.mode === 'auction'
                  ? 'badge-signal'
                  : session.mode === 'premarket'
                  ? 'badge-signal'
                  : 'badge-accent'
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full bg-current ${isLiveSession ? 'animate-pulse' : ''}`} />
              {session.label || '盘后复盘'}
            </span>
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight">今日投资驾驶舱</h1>
            <span className="text-xs sm:text-sm text-[var(--text-muted)] inline-flex items-center gap-1 tabular-nums">
              <Clock className="w-3.5 h-3.5" />
              数据口径{' '}
              {t.is_auction
                ? `竞价快照 ${t.quote_time}`
                : t.is_live
                  ? `盘中 30s ${t.quote_time}`
                  : t.is_closing_snapshot
                    ? `今日收盘快报 ${t.quote_time}`
                    : `收盘 ${pub.asof || '最新'}`}
            </span>
            {t.is_closing_snapshot && (
              <span className="text-[11px] px-2 py-0.5 rounded-md badge-signal font-medium">
                全市场收盘行情与接力已更新 · 深度榜/RPS 18:37 跑批补齐
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {renderModeSwitcher('overview')}
            {isLiveSession && (
              <button
                onClick={() => setAutoRefresh((v) => !v)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors ${
                  autoRefresh
                    ? 'border-[var(--down)]/40 bg-[var(--down-soft)] text-down'
                    : 'border-[var(--border-subtle)] text-[var(--text-muted)]'
                }`}
                title="盘中全站 30 秒静默自动同步（切后台自动暂停）"
              >
                <span className={`w-1.5 h-1.5 rounded-full bg-current ${autoRefresh ? 'animate-pulse' : ''}`} />
                {autoRefresh ? '30秒自动同步中' : '已暂停自动同步'}
              </button>
            )}
            <Link
              to="/auction"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] text-xs font-medium text-[var(--accent)] hover:bg-[var(--accent-soft)]/30"
              title="查看 09:25 竞价快照与全天实时对照"
            >
              <Zap className="w-3.5 h-3.5" /> 09:25 竞价台
            </Link>
            <button
              onClick={() => setShowMethod((v) => !v)}
              className="px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
            >
              {showMethod ? '收起数据日期' : '核对各模块日期'}
            </button>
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

        {/* Plain-Language Readout */}
        <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-2">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1 text-xs font-bold text-[var(--accent)]">
              <Sparkles className="w-3.5 h-3.5" /> 10 秒盘面定调
            </span>
            {(plain.tags || []).map((tag: any) => (
              <span key={tag.text} className={`text-[11px] px-2 py-0.5 rounded-md font-semibold ${toneClass(tag.tone)}`}>
                {tag.text}
              </span>
            ))}
          </div>
          <p className="text-sm sm:text-[15px] font-medium text-[var(--text-primary)] leading-relaxed">{plain.headline}</p>
          <div className="flex items-center justify-between gap-2 flex-wrap text-xs text-[var(--text-muted)]">
            <span>{session.hint}</span>
            <span className="inline-flex items-center gap-1">
              <ShieldCheck className="w-3.5 h-3.5 text-[var(--down)]" />
              {plain.disclaimer}
            </span>
          </div>
        </div>

        {showMethod && pub.modules?.length > 0 && (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-2 pt-1 text-xs">
            {pub.modules.map((m: any) => (
              <div key={m.label} className="px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] flex items-center justify-between gap-1 tabular-nums">
                <span className="text-[var(--text-secondary)] truncate">{m.label}</span>
                <span className={m.stale ? 'text-signal font-semibold' : 'text-[var(--text-muted)]'}>{m.date || '—'}</span>
              </div>
            ))}
          </div>
        )}

        {/* Live Core Indices Ticker Strip */}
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

      {/* 6-Card Market Thermometer Grid (Never Truncates!) */}
      <section className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3.5 tabular-nums">
        <div className="card p-4">
          <div className="text-xs sm:text-[13px] text-[var(--text-muted)] font-medium">涨跌广度</div>
          <div className="mt-1.5 flex items-baseline gap-1.5 whitespace-nowrap">
            <span className="text-xl sm:text-2xl font-bold text-up">{fmtInt(t.up_count)}</span>
            <span className="text-sm text-[var(--text-faint)]">/</span>
            <span className="text-xl sm:text-2xl font-bold text-down">{fmtInt(t.down_count)}</span>
          </div>
          <div className="mt-2.5 h-1.5 rounded-full bg-[var(--down)]/25 overflow-hidden">
            <div className="h-full bg-[var(--up)] rounded-full" style={{ width: `${upPct}%` }} />
          </div>
          <div className="mt-1.5 text-xs text-[var(--text-muted)] flex justify-between">
            <span>上涨 {fmtPct(t.up_ratio, 1, false)}</span>
            <span>中位 {fmtPct(t.median_pct)}</span>
          </div>
        </div>

        <div className="card p-4">
          <div className="text-xs sm:text-[13px] text-[var(--text-muted)] font-medium">全市场成交</div>
          <div className="mt-1.5 text-xl sm:text-2xl font-bold whitespace-nowrap">{fmtYi(t.amount_yi, 0)}</div>
          <div className="mt-2.5 text-xs text-[var(--text-muted)]">
            较 20 日均量：
            <strong className={t.vol_ratio_20d && t.vol_ratio_20d >= 1 ? 'text-up' : 'text-[var(--text-primary)]'}>
              {t.vol_ratio_20d ? `${fmtNum(t.vol_ratio_20d, 2)}x` : '—'}
            </strong>
          </div>
        </div>

        <div className="card p-4">
          <div className="text-xs sm:text-[13px] text-[var(--text-muted)] font-medium">涨停 / 空间高度</div>
          <div className="mt-1.5 flex items-baseline gap-2 whitespace-nowrap">
            <span className="text-xl sm:text-2xl font-bold text-up">{fmtInt(t.limit_up)} 家</span>
            <span className="text-xs px-2 py-0.5 rounded badge-up font-bold">{t.max_height || 0} 连板</span>
          </div>
          <div className="mt-2.5 text-xs text-[var(--text-muted)]">
            {t.broken !== null && t.broken !== undefined ? `炸板 ${fmtInt(t.broken)} 家` : `统计日 ${st.date || '—'}`}
          </div>
        </div>

        {(() => {
          const rt = t.relay_temp?.status === 'ok' ? t.relay_temp : null
          const hr = rt?.components?.high_relay
          const lc = rt?.components?.loss_control
          const dv = rt?.components?.divergence
          const scoreTone =
            rt?.tone === 'hot' || rt?.tone === 'up'
              ? 'text-up'
              : rt?.tone === 'down'
                ? 'text-down'
                : 'text-signal'
          const barBg =
            rt?.tone === 'hot' || rt?.tone === 'up'
              ? 'bg-[var(--up)]'
              : rt?.tone === 'down'
                ? 'bg-[var(--down)]'
                : 'bg-[var(--signal)]'
          return (
            <Link
              to="/market?tab=sentiment"
              title={rt?.summary || '查看四维短线接力温度拆解'}
              className="card p-4 hover:border-[var(--accent)] transition-colors block"
            >
              <div className="flex items-center justify-between gap-1 text-xs sm:text-[13px] text-[var(--text-muted)] font-medium">
                <span>短线接力温度</span>
                <span className="text-[11px] text-[var(--accent)] font-semibold">拆解 →</span>
              </div>
              {rt ? (
                <>
                  <div className="mt-1.5 flex items-baseline gap-2 whitespace-nowrap">
                    <span className={`text-xl sm:text-2xl font-bold ${scoreTone}`}>{rt.score}℃</span>
                    <span className={`text-xs px-2 py-0.5 rounded font-bold ${toneClass(rt.tone)}`}>{rt.label}</span>
                  </div>
                  <div className="mt-2 h-1.5 rounded-full bg-[var(--bg-muted)] overflow-hidden">
                    <div className={`h-full rounded-full ${barBg}`} style={{ width: `${Math.max(4, Math.min(100, rt.score))}%` }} />
                  </div>
                  <div className="mt-1.5 text-xs text-[var(--text-muted)] flex items-center justify-between gap-1 whitespace-nowrap">
                    <span>
                      换手 <strong className="text-[var(--text-primary)]">{hr?.turnover_promoted ?? 0}/{hr?.turnover_pool ?? 0}</strong>
                      {hr?.multi_intraday_med !== null && hr?.multi_intraday_med !== undefined && (
                        <> · 日内 <strong className={pctColorClass(hr.multi_intraday_med)}>{fmtPct(hr.multi_intraday_med, 1)}</strong></>
                      )}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-[var(--text-muted)] flex items-center justify-between gap-1 whitespace-nowrap">
                    <span>
                      大面 <strong className={(lc?.all_big_loss_rate ?? 0) >= 25 ? 'text-down' : 'text-[var(--text-primary)]'}>{lc?.all_big_loss_rate ?? 0}%</strong>
                    </span>
                    <span>
                      昨涨停红 <strong className="text-[var(--text-primary)]">{dv?.all_red_rate ?? 0}%</strong>
                    </span>
                  </div>
                </>
              ) : (
                <>
                  <div className="mt-1.5 flex items-baseline gap-2 whitespace-nowrap">
                    <span className={`text-xl sm:text-2xl font-bold ${pctColorClass(t.premium_median)}`}>
                      {fmtPct(t.premium_median)}
                    </span>
                    <span className="text-xs text-[var(--text-muted)]">昨连板中位</span>
                  </div>
                  <div className="mt-2.5 text-xs text-[var(--text-muted)]">
                    统计档位：<strong className="text-[var(--text-primary)]">{t.phase || '—'}</strong>
                  </div>
                </>
              )}
            </Link>
          )
        })()}

        <div className="card p-4">
          <div className="text-xs sm:text-[13px] text-[var(--text-muted)] font-medium">主线延续度</div>
          <div className="mt-1.5 flex items-baseline gap-1.5 whitespace-nowrap">
            <span className="text-xl sm:text-2xl font-bold text-[var(--accent)]">
              {tr.overlap_count ?? '—'} / {tr.overlap_denominator ?? 10}
            </span>
          </div>
          <div className="mt-2.5 text-xs text-[var(--text-muted)] truncate">{tr.rotation_verdict || 'Top10 概念重合'}</div>
        </div>

        <div className="card p-4">
          <div className="text-xs sm:text-[13px] text-[var(--text-muted)] font-medium">行业低位高热</div>
          <div className="mt-1.5 flex items-baseline gap-1.5 whitespace-nowrap">
            <span className="text-xl sm:text-2xl font-bold text-signal">{fmtInt(tr.industry_hits_count)} 个</span>
            <span className="text-xs text-[var(--text-muted)]">命中</span>
          </div>
          <div className="mt-2.5 text-xs text-[var(--text-muted)] truncate">
            {(tr.industry_picks || []).slice(0, 2).map((p: any) => p.name).join(' · ') || '申万二级扫描'}
          </div>
        </div>
      </section>

      {/* Institution Behavior & Extreme Liquidity Compact Radar */}
      <Suspense fallback={<div className="h-24 card animate-pulse" />}>
        <InstitutionRadarPanel mode="compact" />
      </Suspense>

      {/* Dual-Track Main Desk: Short-Term Momentum (Left) + Trend & Rotation (Right) */}
      <section className="grid lg:grid-cols-2 gap-4">
        {/* Left: Short-Term Desk */}
        <div className="card p-4 sm:p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 flex-wrap">
              <Flame className="w-4 h-4 text-up" />
              <h2 className="font-bold text-base">短线焦点 · 连板梯队与主线题材</h2>
              {st.today_leaders?.length > 0 ? (
                <div className="inline-flex gap-1 p-0.5 rounded-lg bg-[var(--bg-muted)] text-[11px] font-semibold">
                  <button
                    onClick={() => setLadderView('today')}
                    className={`px-2 py-0.5 rounded-md transition-colors ${
                      ladderView === 'today' ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-muted)]'
                    }`}
                  >
                    今日涨停 ({st.today_date?.slice(5)} · {t.limit_up}家)
                  </button>
                  <button
                    onClick={() => setLadderView('prev')}
                    className={`px-2 py-0.5 rounded-md transition-colors ${
                      ladderView === 'prev' ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-muted)]'
                    }`}
                  >
                    昨板接力 ({st.date?.slice(5)}→今日)
                  </button>
                </div>
              ) : (
                <span className="text-[11px] text-[var(--text-muted)]">
                  {st.live_relay?.is_live ? `昨日 ${st.date} 梯队 · 今日实时追踪` : `数据日 ${st.date || '—'}`}
                </span>
              )}
            </div>
            <Link to="/stocks?tab=ladder" className="text-xs font-semibold text-[var(--accent)] hover:underline inline-flex items-center gap-0.5 shrink-0">
              全部梯队 <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          {/* Live Intraday / Closing Relay Pulse Strip */}
          {st.live_relay?.is_live && (
            <div className="p-3 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-2 tabular-nums">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`px-2 py-0.5 rounded-md text-xs font-bold ${toneClass(st.live_relay.mood_tone)}`}>
                    今日接力体感：{st.live_relay.mood_label}
                  </span>
                  <span className="text-xs text-[var(--text-secondary)]">
                    昨连板中位：
                    <strong className={`text-sm ${pctColorClass(st.live_relay.median_pct)}`}>
                      {fmtPct(st.live_relay.median_pct)}
                    </strong>
                  </span>
                </div>
                <span className="text-[10px] text-[var(--text-faint)] font-mono">
                  {st.live_relay.is_closing_snapshot ? `收盘 ${st.live_relay.quote_time?.slice(11, 16) || '15:05'}` : `实时 ${st.live_relay.quote_time?.slice(11, 16) || ''}`}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-[11px] text-[var(--text-secondary)]">
                <span>
                  晋级：<strong className="text-up">{fmtInt(st.live_relay.promoted)}</strong> / {fmtInt(st.live_relay.multi_total)} 只
                </span>
                <span>
                  红/绿：<strong className="text-up">{fmtInt(st.live_relay.red)}</strong> / <strong className="text-down">{fmtInt(st.live_relay.green)}</strong>
                </span>
                <span>
                  炸板：<strong className="text-signal">{fmtInt(st.live_relay.broken)}</strong>
                </span>
                <span>
                  大面(≤-5%)：<strong className="text-down">{fmtInt(st.live_relay.big_loss)}</strong>
                </span>
                {st.live_relay.first_rate != null && (
                  <span>
                    首板1进2：<strong>{fmtPct(st.live_relay.first_rate, 1, false)}</strong> ({st.live_relay.first_promoted}/{st.live_relay.first_total})
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Hot Limit-Up Themes / Today's Limit-Up Industries */}
          {((ladderView === 'today' && st.today_hot_industries?.length > 0) ? st.today_hot_industries : st.hot_limit_themes)?.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {((ladderView === 'today' && st.today_hot_industries?.length > 0) ? st.today_hot_industries : st.hot_limit_themes).map((item: any) => (
                <Link
                  key={item.theme}
                  to={`/market?tab=themes&concept=${encodeURIComponent(item.theme)}`}
                  title={`点击查看「${item.theme}」成分股`}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] hover:bg-[var(--accent-soft)] border border-[var(--border-subtle)] hover:border-[var(--accent)]/40 text-xs transition-colors"
                >
                  <span className="font-medium text-[var(--text-primary)]">{item.theme}</span>
                  <span className="text-[11px] font-bold text-up tabular-nums">{item.count}</span>
                </Link>
              ))}
            </div>
          )}

          {/* Top Ladder Stocks (Today's 15:05 Closing Ladder OR Yesterday's Relay Tracking) */}
          <div className="overflow-x-auto -mx-2 px-2">
            {ladderView === 'today' && st.today_leaders?.length > 0 ? (
              <table className="w-full text-[13px] sm:text-sm tabular-nums">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left text-xs">
                    <th className="py-2 font-medium">标的（今日 {st.today_date} 涨停）</th>
                    <th className="py-2 font-medium">今日高度</th>
                    <th className="py-2 font-medium">收盘 / 涨幅</th>
                    <th className="py-2 font-medium">行业 / 成交</th>
                    <th className="py-2 text-right font-medium">自选</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {st.today_leaders.map((row: any) => {
                    const watched = isWatched(row.code)
                    return (
                      <tr
                        key={row.code}
                        onClick={() => openStock(row.code)}
                        className="hover:bg-[var(--bg-subtle)] cursor-pointer transition-colors"
                      >
                        <td className="py-2.5 pr-2 whitespace-nowrap">
                          <div className="font-semibold text-[var(--text-primary)]">{row.name}</div>
                          <div className="text-xs font-mono text-[var(--text-muted)]">{row.code}</div>
                        </td>
                        <td className="py-2.5 pr-2 whitespace-nowrap">
                          <span className={`px-2 py-0.5 rounded-md text-xs font-bold tabular-nums ${row.limit_times >= 3 ? 'badge-up' : 'badge-neutral'}`}>
                            {row.limit_times}板
                          </span>
                        </td>
                        <td className="py-2.5 pr-2 whitespace-nowrap">
                          <span className="font-semibold text-[var(--text-primary)] mr-1.5">{fmtNum(row.price, 2)}</span>
                          <span className="font-bold text-up">{fmtPct(row.pct_chg)}</span>
                        </td>
                        <td className="py-2.5 pr-2 max-w-[220px] truncate text-xs sm:text-[13px] text-[var(--text-secondary)]">
                          {row.industry || '—'}
                          {row.amount_yi ? <span className="text-[var(--text-muted)] ml-1.5">· {fmtNum(row.amount_yi, 1)}亿</span> : null}
                        </td>
                        <td className="py-2.5 text-right">
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              toggleWatchlist(row.code)
                            }}
                            className="p-1 rounded-md hover:bg-[var(--bg-muted)]"
                            title={watched ? '移出自选' : '加自选'}
                          >
                            <Star className={`w-4 h-4 ${watched ? 'fill-amber-500 text-amber-500' : 'text-[var(--text-faint)]'}`} />
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            ) : (
            <table className="w-full text-[13px] sm:text-sm tabular-nums">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left text-xs">
                  <th className="py-2 font-medium">标的</th>
                  <th className="py-2 font-medium">{st.live_relay?.is_live ? '昨高度' : '高度'}</th>
                  {st.live_relay?.is_live ? (
                    <th className="py-2 font-medium">{st.live_relay.is_closing_snapshot ? '今日收盘 / 晋级' : '今日盘中 / 晋级'}</th>
                  ) : (
                    <th className="py-2 font-medium">首封</th>
                  )}
                  <th className="py-2 font-medium">归因 / 行业</th>
                  <th className="py-2 text-right font-medium">自选</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {(st.top_leaders || []).map((row: any) => {
                  const watched = isWatched(row.code)
                  return (
                    <tr
                      key={row.code}
                      onClick={() => openStock(row.code)}
                      className="hover:bg-[var(--bg-subtle)] cursor-pointer transition-colors"
                    >
                      <td className="py-2.5 pr-2 whitespace-nowrap">
                        <div className="font-semibold text-[var(--text-primary)]">{row.name}</div>
                        <div className="text-xs font-mono text-[var(--text-muted)]">{row.code}</div>
                      </td>
                      <td className="py-2.5 pr-2 whitespace-nowrap">
                        <span className="px-2 py-0.5 rounded-md badge-neutral text-xs font-bold tabular-nums">{row.limit_times}板</span>
                      </td>
                      {st.live_relay?.is_live ? (
                        <td className="py-2.5 pr-2 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <span className={`font-bold text-sm ${pctColorClass(row.live_pct)}`}>
                              {fmtPct(row.live_pct)}
                            </span>
                            {row.live_tag && (
                              <span className={`text-xs px-1.5 py-0.5 rounded font-semibold ${toneClass(row.live_tone)}`}>
                                {row.live_tag}
                              </span>
                            )}
                          </div>
                        </td>
                      ) : (
                        <td className="py-2.5 pr-2 font-mono text-xs sm:text-sm text-[var(--text-secondary)] whitespace-nowrap">{row.first_time || '—'}</td>
                      )}
                      <td className="py-2.5 pr-2 max-w-[240px] truncate text-xs sm:text-[13px] text-[var(--text-secondary)]" title={row.reason || row.theme}>
                        {row.theme || row.industry || '—'}
                      </td>
                      <td className="py-2.5 text-right">
                        <button
                          onClick={(e) => {
                            e.stopPropagation()
                            toggleWatchlist(row.code)
                          }}
                          className="p-1 rounded-md hover:bg-[var(--bg-muted)]"
                          title={watched ? '移出自选' : '加自选'}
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
        </div>

        {/* Right: Trend & Industry Rotation Desk */}
        <div className="card p-4 sm:p-5 flex flex-col gap-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <TrendingUp className="w-4 h-4 text-[var(--accent)]" />
              <h2 className="font-bold text-base">趋势焦点 · 行业信号与强势池</h2>
            </div>
            <Link to="/stocks?tab=screener" className="text-xs font-semibold text-[var(--accent)] hover:underline inline-flex items-center gap-0.5">
              选股实验室 <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          {/* Industry Low-MV / High-Heat Signal Strip */}
          {tr.industry_picks?.length > 0 && (
            <div className="p-3 rounded-xl bg-[var(--signal-soft)] border border-amber-500/20 space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-signal">申万二级「低位高热」今日精选（共命中 {tr.industry_hits_count} 个）</span>
                <Link to="/market?tab=industry" className="text-[11px] font-semibold text-signal hover:underline">
                  看象限图 →
                </Link>
              </div>
              <div className="flex flex-wrap gap-2">
                {tr.industry_picks.map((p: any) => (
                  <Link
                    key={p.code}
                    to={`/market?tab=industry&drill=${encodeURIComponent(p.code)}`}
                    title={`点击查看「${p.name}」成分股`}
                    className="px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] hover:border-[var(--signal)] border border-amber-500/25 text-xs flex items-center gap-2 tabular-nums transition-colors"
                  >
                    <span className="font-semibold text-[var(--text-primary)]">{p.name}</span>
                    <span className="text-[11px] text-[var(--text-muted)]">市值分位 {fmtNum(p.mv_pct, 0)}%</span>
                    <span className="text-[11px] font-semibold text-signal">热度 {fmtNum(p.amt_pct, 0)}%</span>
                  </Link>
                ))}
              </div>
            </div>
          )}

          {/* Switchable Trend List: RPS / Breakout / ETF */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex gap-1 p-0.5 rounded-lg bg-[var(--bg-muted)]">
              {([['rps', 'RPS 强势股'], ['breakout', '阶段新高'], ['etf', '强势 ETF']] as const).map(([k, lbl]) => (
                <button
                  key={k}
                  onClick={() => setTrendTab(k)}
                  className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                    trendTab === k ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-muted)]'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <span className="text-[11px] text-[var(--text-muted)]">点击标的弹 K 线抽屉</span>
          </div>

          <div className="overflow-x-auto -mx-2 px-2">
            <table className="w-full text-[13px] sm:text-sm tabular-nums">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left text-xs">
                  <th className="py-2 font-medium">标的</th>
                  <th className="py-2 font-medium">{trendTab === 'etf' ? '类型' : '行业 / 突破'}</th>
                  <th className="py-2 text-right font-medium">现价 / 今日涨跌</th>
                  <th className="py-2 text-right font-medium">{trendTab === 'breakout' ? '突破日涨跌' : 'RPS50'}</th>
                  <th className="py-2 text-right font-medium">自选</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {(trendTab === 'rps' ? tr.rps_top : trendTab === 'breakout' ? tr.breakout_top : tr.etf_top || []).map((row: any) => {
                  const watched = isWatched(row.code)
                  const hasLive = row.live_price !== undefined && row.live_price !== null
                  const dispPrice = hasLive ? row.live_price : (row.price ?? row.close)
                  return (
                    <tr
                      key={row.code}
                      onClick={() => openStock(row.code)}
                      className="hover:bg-[var(--bg-subtle)] cursor-pointer transition-colors"
                    >
                      <td className="py-2.5 pr-2 whitespace-nowrap">
                        <div className="font-semibold text-[var(--text-primary)]">{row.name}</div>
                        <div className="text-xs font-mono text-[var(--text-muted)]">{row.code}</div>
                      </td>
                      <td className="py-2.5 pr-2 text-xs sm:text-[13px] text-[var(--text-secondary)] max-w-[160px] truncate">
                        {trendTab === 'breakout' ? row.level || row.industry : trendTab === 'etf' ? '场内 ETF' : row.industry}
                      </td>
                      <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-2">
                          <span className="font-semibold">{fmtNum(dispPrice, trendTab === 'etf' ? 3 : 2)}</span>
                          {row.live_pct !== undefined && row.live_pct !== null && (
                            <span className={`font-bold ${pctColorClass(row.live_pct)}`}>{fmtPct(row.live_pct)}</span>
                          )}
                          {row.live_tag && (
                            <span className={`text-xs px-1.5 py-0.2 rounded font-semibold ${toneClass(row.live_tone)}`}>
                              {row.live_tag}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className={`py-2.5 text-right font-bold whitespace-nowrap ${trendTab === 'breakout' ? pctColorClass(row.pct_chg) : 'text-[var(--accent)]'}`}>
                        {trendTab === 'breakout' ? fmtPct(row.pct_chg) : fmtNum(row.rps50, 1)}
                      </td>
                      <td className="py-2.5 text-right">
                        <button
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
          </div>
        </div>
      </section>

      {/* Bottom Sticky Loop: Watchlist Health Check + Digest & Fast News */}
      <section className="grid lg:grid-cols-3 gap-4">
        {/* Watchlist Health Card */}
        <div className="lg:col-span-2 card p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Star className="w-4 h-4 text-amber-500 fill-amber-500" />
              <h2 className="font-bold text-base">我的自选今日体检</h2>
              <span className="text-xs px-2.5 py-0.5 rounded-full bg-[var(--bg-muted)] text-[var(--text-muted)]">
                {wlItems.length} 只（免登录可先本地试用）
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setSearchOpen(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] text-xs font-semibold hover:opacity-90"
              >
                <Plus className="w-3.5 h-3.5" /> 添加自选
              </button>
              <Link to="/watchlist" className="text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--accent)]">
                管理 →
              </Link>
            </div>
          </div>

          {wlItems.length === 0 ? (
            <div className="p-5 rounded-xl bg-[var(--bg-subtle)] border border-dashed border-[var(--border-strong)] text-center space-y-2.5">
              <p className="text-sm font-medium text-[var(--text-primary)]">把你正在盯盘的股票加入自选，每天自动核对它是否命中主线与战法池</p>
              <p className="text-xs text-[var(--text-muted)]">点击上方任意榜单的星标，或直接试用一键添加热门样例：</p>
              <div className="flex justify-center flex-wrap gap-2 pt-1">
                {['600519.SH', '300750.SZ', '000158.SZ'].map((c) => (
                  <button
                    key={c}
                    onClick={() => toggleWatchlist(c)}
                    className="px-3 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-strong)] text-xs font-medium hover:border-[var(--accent)]"
                  >
                    + 关注 {c}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="grid sm:grid-cols-2 gap-2.5">
              {wlItems.slice(0, 6).map((item) => (
                <div
                  key={item.code}
                  onClick={() => openStock(item.code)}
                  className="p-3 rounded-xl bg-[var(--bg-subtle)] hover:bg-[var(--accent-soft)]/50 border border-[var(--border-subtle)] cursor-pointer transition-colors flex flex-col gap-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-semibold text-sm">{item.name}</span>
                      <span className="ml-1.5 text-[11px] font-mono text-[var(--text-muted)]">{item.code}</span>
                    </div>
                    <div className="text-right tabular-nums shrink-0">
                      <span className="text-sm font-bold">{fmtNum(item.close)}</span>
                      {item.pct_chg !== null && (
                        <span className={`ml-1.5 text-xs font-semibold ${pctColorClass(item.pct_chg)}`}>{fmtPct(item.pct_chg)}</span>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {item.badges?.length ? (
                      item.badges.slice(0, 3).map((b: any) => (
                        <span key={b.label} className={`text-xs px-2 py-0.5 rounded font-medium ${toneClass(b.tone)}`}>
                          {b.label}
                        </span>
                      ))
                    ) : (
                      <span className="text-xs text-[var(--text-faint)]">暂未触发站内异动/榜单信号</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Digest & News Column */}
        <div className="card p-4 sm:p-5 flex flex-col justify-between gap-3">
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-1.5 font-bold text-base">
                <Newspaper className="w-4 h-4 text-[var(--accent)]" />
                最新收盘摘要 & 快讯
              </div>
              <Link to="/review" className="text-xs font-semibold text-[var(--accent)] hover:underline">
                全文 →
              </Link>
            </div>
            {data?.digest_brief?.excerpt && (
              <Link
                to="/review"
                className="block p-3.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] transition-colors"
              >
                <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                  {data.digest_brief.date} · {data.digest_brief.title}
                </div>
                <p className="mt-1 text-xs text-[var(--text-muted)] line-clamp-3 leading-relaxed">
                  {data.digest_brief.excerpt}
                </p>
              </Link>
            )}

            <div className="space-y-1.5 pt-1">
              {(data?.news || []).slice(0, 4).map((n: any) => (
                <div
                  key={n.id}
                  className="py-2 border-b border-[var(--border-subtle)] last:border-0 flex items-start justify-between gap-2"
                >
                  <a
                    href={n.url}
                    target="_blank"
                    rel="noreferrer"
                    className="min-w-0 flex-1 hover:text-[var(--accent)] transition-colors"
                  >
                    <div className="text-xs text-[var(--text-faint)] tabular-nums">{n.time}</div>
                    <div className="text-[13px] text-[var(--text-secondary)] line-clamp-2 leading-snug">{n.title}</div>
                  </a>
                  <Link
                    to={`/market?tab=mining&news_id=${encodeURIComponent(n.id || '')}&title=${encodeURIComponent(n.title || '')}&time=${encodeURIComponent(n.time || '')}`}
                    className="shrink-0 mt-1 inline-flex items-center gap-1 px-2.5 py-1 rounded-md badge-accent text-xs font-bold hover:opacity-85"
                    title="一键 AI 催化挖掘与热力验证"
                  >
                    <Zap className="w-3 h-3" /> 挖掘
                  </Link>
                </div>
              ))}
              {(!data?.news || data.news.length === 0) && (
                <Link to="/market?tab=mining" className="block text-xs text-[var(--text-muted)] hover:text-[var(--accent)] py-2">
                  前往催化挖掘台加载最新 7×24 快讯 →
                </Link>
              )}
            </div>
          </div>

          <Link
            to="/market?tab=mining"
            className="text-center py-2 rounded-xl bg-[var(--accent-soft)] hover:bg-[var(--accent)] hover:text-white text-xs font-semibold text-[var(--accent)] transition-colors"
          >
            ⚡ 进入催化挖掘工作台
          </Link>
        </div>
      </section>
    </div>
  )
}
