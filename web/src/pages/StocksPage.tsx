import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Flame, TrendingUp, Layers, AlertTriangle, Activity, Star, Search, Zap, Filter, Newspaper } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet } from '../lib/api'
import { fmtInt, fmtNum, fmtPct, fmtYi, pctColorClass, toneClass } from '../lib/format'
import { TradingViewChart } from '../components/TradingViewChart'
import { StockAiPanel } from '../components/StockAiPanel'
import { useAutoRefresh } from '../lib/useAutoRefresh'
import { StockScreener } from '../components/StockScreener'
import { StockSymbolInput } from '../components/StockSymbolInput'
import { AbnormalBypassModal, type BypassStockTarget } from '../components/AbnormalBypassModal'
import { StockNewsModal } from '../components/StockNewsModal'
import { matchesQuery } from '../lib/pinyinMatch'
import {
  loadChartPrefs,
  MA_PRESETS,
  sanitizeMaPeriods,
  saveChartPrefs,
  subscribeChartPrefs,
  type ChartPrefs,
  type MainIndicator,
  type SubIndicator,
} from '../lib/techIndicators'

const TABS = ['ladder', 'filter', 'screener', 'pools', 'abnormal', 'tech'] as const
type TabKey = (typeof TABS)[number]

const QUICK_SYMBOLS = [
  { code: '600519.SH', name: '贵州茅台' },
  { code: '300750.SZ', name: '宁德时代' },
  { code: '688981.SH', name: '中芯国际' },
  { code: '300059.SZ', name: '东方财富' },
  { code: '510300.SH', name: '沪深300ETF' },
  { code: '00700.HK', name: '腾讯控股' },
  { code: 'NVDA', name: '英伟达' },
]

export function StocksPage() {
  const [params, setParams] = useSearchParams()
  const { openStock, isWatched, toggleWatchlist, getStockAi, runStockAi } = useApp()

  const initTab = params.get('tab') || 'ladder'
  const [tab, setTab] = useState<TabKey>(
    (TABS as readonly string[]).includes(initTab) ? (initTab as TabKey) : 'ladder'
  )

  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)

  // Screener sub-state
  const [screenKind, setScreenKind] = useState<'rps' | 'breakout' | 'etf'>('rps')
  const [query, setQuery] = useState('')
  const [industryFilter, setIndustryFilter] = useState('')
  const [activePool, setActivePool] = useState('')
  const [poolQuery, setPoolQuery] = useState('')
  const [poolFilter, setPoolFilter] = useState<'all' | 'live_up' | 'live_zt' | 'live_weak' | 'small_mv' | 'no_risk'>('all')
  const [poolSort, setPoolSort] = useState<'auto' | 'default' | 'live_pct' | 'first_time' | 'circ_mv' | 'seal_yi' | 'dist_ma6'>('auto')
  const [abnSubTab, setAbnSubTab] = useState<'severe' | 'hot'>('severe')
  const [recentRuleFilter, setRecentRuleFilter] = useState<'all' | '10d' | '30d' | 'same'>('all')
  const [bypassWaitPct, setBypassWaitPct] = useState<0 | -2 | -4>(0)
  const [bypassTarget, setBypassTarget] = useState<BypassStockTarget | null>(null)
  const [newsModalTarget, setNewsModalTarget] = useState<{ symbol: string; name?: string } | null>(null)

  // Full Tech Analysis state
  const [techSymbol, setTechSymbol] = useState(params.get('symbol') || '600519.SH')
  const [techInput, setTechInput] = useState(params.get('symbol') || '600519.SH')
  const [techPeriod, setTechPeriod] = useState<'day' | 'week' | 'month' | 'm30' | 'm60'>('day')
  const [showChan, setShowChan] = useState(true)
  const [showDinapoli, setShowDinapoli] = useState(true)
  const [chartPrefs, setChartPrefs] = useState<ChartPrefs>(() => loadChartPrefs())
  const [showMaEditor, setShowMaEditor] = useState(false)
  const [maDraft, setMaDraft] = useState(() => loadChartPrefs().maPeriods.join(','))

  useEffect(() => subscribeChartPrefs((next) => {
    setChartPrefs(next)
    setMaDraft(next.maPeriods.join(','))
  }), [])

  const updateChartPrefs = (patch: Partial<ChartPrefs>) => {
    const next: ChartPrefs = { ...chartPrefs, ...patch }
    setChartPrefs(next)
    saveChartPrefs(next)
  }

  const applyMaDraft = (raw: string) => {
    const nums = raw
      .split(/[,，\s/]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n))
    const cleaned = sanitizeMaPeriods(nums)
    setMaDraft(cleaned.join(','))
    updateChartPrefs({ main: 'ma', maPeriods: cleaned })
  }
  const [techData, setTechData] = useState<any>(null)
  const [techLoading, setTechLoading] = useState(false)

  useEffect(() => {
    const t = params.get('tab')
    const sym = params.get('symbol')
    if (t && (TABS as readonly string[]).includes(t)) setTab(t as TabKey)
    if (sym) {
      setTechSymbol(sym)
      setTechInput(sym)
    }
  }, [params])

  const loadStocksHub = (silent = false) => {
    if (!silent) setLoading(true)
    return apiGet('/api/v2/stocks')
      .then((res) => {
        setData(res)
        if (!silent && res?.strategy_pools?.[0]?.key) setActivePool(res.strategy_pools[0].key)
      })
      .finally(() => {
        if (!silent) setLoading(false)
      })
  }

  useEffect(() => {
    loadStocksHub(false)
  }, [])

  const isChinaTradingNow = () => {
    const now = new Date()
    const cstMin = ((now.getUTCHours() + 8) % 24) * 60 + now.getUTCMinutes()
    const day = new Date(now.getTime() + 8 * 3600_000).getUTCDay()
    if (day === 0 || day === 6) return false
    return (cstMin >= 9 * 60 + 25 && cstMin <= 11 * 60 + 31) || (cstMin >= 13 * 60 && cstMin <= 15 * 60 + 5)
  }

  useAutoRefresh(() => {
    if (tab !== 'tech' && tab !== 'filter' && isChinaTradingNow()) return loadStocksHub(true)
  }, 30_000, tab !== 'tech' && tab !== 'filter')

  useEffect(() => {
    if (tab !== 'tech') return
    setTechLoading(true)
    apiGet(`/api/v2/stocks/${encodeURIComponent(techSymbol)}?period=${techPeriod}&tech=1`)
      .then(setTechData)
      .catch(() => setTechData(null))
      .finally(() => setTechLoading(false))
  }, [tab, techSymbol, techPeriod])

  const switchTab = (next: typeof tab) => {
    setTab(next)
    setParams(next === 'tech' ? { tab: next, symbol: techSymbol } : { tab: next }, { replace: true })
  }

  const screenerRows = useMemo(() => {
    const raw: any[] =
      screenKind === 'rps' ? data?.rps || [] : screenKind === 'breakout' ? data?.breakout || [] : data?.etfs || []
    const q = query.trim().toLowerCase()
    return raw.filter((r) => {
      if (industryFilter && r.industry !== industryFilter) return false
      if (q && !matchesQuery(q, r.code, r.name, r.industry)) return false
      return true
    })
  }, [data, screenKind, query, industryFilter])

  const industries = useMemo(() => {
    const raw: any[] = screenKind === 'rps' ? data?.rps || [] : screenKind === 'breakout' ? data?.breakout || [] : []
    return Array.from(new Set(raw.map((r) => r.industry).filter(Boolean))).sort()
  }, [data, screenKind])

  const techBars: any[] = useMemo(() => techData?.kline?.bars || [], [techData])

  const selectedPoolObj = (data?.strategy_pools || []).find((p: any) => p.key === activePool)

  const poolHasLive = Boolean(selectedPoolObj?.live_summary?.is_live)
  const poolHasFirstTime = Boolean((selectedPoolObj?.items || []).some((it: any) => Boolean(it.first_time)))
  const poolHasSeal = Boolean((selectedPoolObj?.items || []).some((it: any) => it.seal_yi != null))
  const poolHasMa6 = Boolean((selectedPoolObj?.items || []).some((it: any) => it.dist_ma6_pct != null))
  const poolHasRisks = Boolean((selectedPoolObj?.items || []).some((it: any) => (it.risks || []).length > 0))
  const effectivePoolSort = poolSort === 'auto' ? (poolHasLive ? 'live_pct' : 'default') : poolSort

  const poolDisplayItems = useMemo(() => {
    const raw: any[] = selectedPoolObj?.items || []
    const q = poolQuery.trim().toLowerCase()
    const filtered = raw.filter((it) => {
      if (q) {
        if (!matchesQuery(q, it.name, it.code, it.industry, ...(it.tags || []), it.pattern, it.trend_anchors)) return false
      }
      if (poolFilter === 'live_up') return it.live_pct != null && Number(it.live_pct) > 0
      if (poolFilter === 'live_zt') return it.live_status === 'U'
      if (poolFilter === 'live_weak') return it.live_pct != null && Number(it.live_pct) <= -3
      if (poolFilter === 'small_mv') return it.circ_mv_yi != null && Number(it.circ_mv_yi) < 50
      if (poolFilter === 'no_risk') return !(it.risks && it.risks.length > 0)
      return true
    })
    if (effectivePoolSort === 'default') return filtered
    const list = [...filtered]
    list.sort((a, b) => {
      if (effectivePoolSort === 'live_pct') {
        const zA = a.live_status === 'U' ? 1 : 0
        const zB = b.live_status === 'U' ? 1 : 0
        if (zA !== zB) return zB - zA
        return (b.live_pct ?? -999) - (a.live_pct ?? -999)
      }
      if (effectivePoolSort === 'first_time') {
        return String(a.first_time || '99:99:99').localeCompare(String(b.first_time || '99:99:99'))
      }
      if (effectivePoolSort === 'circ_mv') {
        return (a.circ_mv_yi ?? 999999) - (b.circ_mv_yi ?? 999999)
      }
      if (effectivePoolSort === 'seal_yi') {
        return (b.seal_yi ?? -1) - (a.seal_yi ?? -1)
      }
      if (effectivePoolSort === 'dist_ma6') {
        return Math.abs(a.dist_ma6_pct ?? 999) - Math.abs(b.dist_ma6_pct ?? 999)
      }
      return 0
    })
    return list
  }, [selectedPoolObj, poolQuery, poolFilter, effectivePoolSort])

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">选股与诊股</h1>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">短线连板梯队、异动窗口、RPS/新高/ETF 趋势筛选与全市场 K 线缠论技术分析一站打通。</p>
          <p className="text-[11px] text-[var(--text-faint)] mt-0.5">更新节奏：连板梯队 / 盘中价格 30s 实时刷新 · 条件选股宽表 / RPS / 新高突破 / 战法池为交易日 18:37 收盘日更（盘中自动叠加实时价）</p>
        </div>
        <div className="flex flex-wrap gap-1 p-1 rounded-xl bg-[var(--bg-muted)] border border-[var(--border-subtle)]">
          {([
            ['ladder', '涨停梯队', Flame],
            ['filter', '条件选股', Filter],
            ['screener', 'RPS / 突破 / ETF', TrendingUp],
            ['pools', '六大战法池', Layers],
            ['abnormal', '异动偏离监控', AlertTriangle],
            ['tech', '实时行情 & 技术分析', Activity],
          ] as const).map(([k, lbl, Icon]) => (
            <button
              key={k}
              onClick={() => switchTab(k)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                tab === k ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {loading && tab !== 'tech' && tab !== 'filter' && <div className="h-72 card animate-pulse" />}

      {tab === 'filter' && <StockScreener />}

      {/* TAB 1: Limit-up Ladder */}
      {!loading && tab === 'ladder' && (
        <div className="space-y-4">
          <div className="card p-4 space-y-2.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                梯队基准日：<strong>{data?.ladder?.date || '—'}</strong> · 共 <strong>{data?.ladder?.total_count || 0}</strong> 只涨停 · 最高 <strong>{data?.ladder?.max_height || 0}</strong> 连板
              </span>
              <span className="text-[var(--text-muted)]">点击任意卡片打开右侧 K 线抽屉或一键加入自选</span>
            </div>
            {data?.ladder?.live_relay?.is_live && (
              <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center gap-x-4 gap-y-1.5 tabular-nums">
                <span className={`px-2 py-0.5 rounded-md font-bold ${toneClass(data.ladder.live_relay.mood_tone)}`}>
                  今日盘中体感：{data.ladder.live_relay.mood_label}
                </span>
                <span>
                  昨连板中位：<strong className={pctColorClass(data.ladder.live_relay.median_pct)}>{fmtPct(data.ladder.live_relay.median_pct)}</strong>
                </span>
                <span>晋级 <strong className="text-up">{fmtInt(data.ladder.live_relay.promoted)}</strong>/{fmtInt(data.ladder.live_relay.multi_total)}</span>
                <span>炸板 <strong className="text-signal">{fmtInt(data.ladder.live_relay.broken)}</strong></span>
                <span>大面(≤-5%) <strong className="text-down">{fmtInt(data.ladder.live_relay.big_loss)}</strong></span>
                {data.ladder.live_relay.first_rate != null && (
                  <span>首板1进2实时 <strong>{fmtPct(data.ladder.live_relay.first_rate, 1, false)}</strong></span>
                )}
                <span className="text-[11px] text-[var(--text-faint)] font-mono ml-auto">
                  盘中 {data.ladder.live_relay.quote_time}
                </span>
              </div>
            )}
          </div>

          <div className="space-y-3">
            {(data?.ladder?.tiers || []).map((tier: any) => (
              <div key={tier.height} className="card p-4 space-y-3">
                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-1 rounded-lg badge-up text-xs font-bold tabular-nums">
                    {tier.height >= 2 ? `昨 ${tier.height} 连板` : '昨首板涨停'}
                  </span>
                  <span className="text-xs text-[var(--text-muted)]">{tier.count} 只</span>
                </div>
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
                  {tier.stocks.map((s: any) => {
                    const watched = isWatched(s.code)
                    return (
                      <div
                        key={s.code}
                        onClick={() => openStock(s.code)}
                        className="p-3 rounded-xl bg-[var(--bg-subtle)] hover:border-[var(--accent)] border border-[var(--border-subtle)] cursor-pointer transition-colors flex flex-col gap-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-bold text-sm">{s.name}</span>
                            <span className="ml-1.5 text-[11px] font-mono text-[var(--text-muted)]">{s.code}</span>
                          </div>
                          <button onClick={(e) => { e.stopPropagation(); toggleWatchlist(s.code) }}>
                            <Star className={`w-3.5 h-3.5 ${watched ? 'fill-amber-500 text-amber-500' : 'text-[var(--text-faint)]'}`} />
                          </button>
                        </div>
                        {s.live_pct !== undefined && s.live_pct !== null && (
                          <div className="flex items-center justify-between gap-2 tabular-nums">
                            <span className={`text-xs font-bold ${pctColorClass(s.live_pct)}`}>
                              今 {fmtPct(s.live_pct)}
                            </span>
                            {s.live_tag && (
                              <span className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${toneClass(s.live_tone)}`}>
                                {s.live_tag}
                              </span>
                            )}
                          </div>
                        )}
                        <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                          <span className="font-medium text-[var(--accent)] truncate">{s.theme || s.industry || '—'}</span>
                          <span className="font-mono shrink-0">首封 {s.first_time || '—'}</span>
                        </div>
                        {s.reason && <div className="text-[11px] text-[var(--text-muted)] line-clamp-1">{s.reason}</div>}
                      </div>
                    )
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 2: Unified RPS / Breakout / ETF Screener */}
      {!loading && tab === 'screener' && (
        <div className="card p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex gap-1 p-1 rounded-xl bg-[var(--bg-muted)]">
              {([['rps', `RPS 强势股 (${data?.rps?.length || 0})`], ['breakout', `阶段新高突破 (${data?.breakout?.length || 0})`], ['etf', `强势 ETF (${data?.etfs?.length || 0})`]] as const).map(([k, lbl]) => (
                <button
                  key={k}
                  onClick={() => { setScreenKind(k); setIndustryFilter('') }}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${screenKind === k ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-muted)]'}`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜拼音 / 名称 / 代码..."
                className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs outline-none w-44"
              />
              {industries.length > 0 && (
                <select
                  value={industryFilter}
                  onChange={(e) => setIndustryFilter(e.target.value)}
                  className="px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs outline-none"
                >
                  <option value="">全部行业</option>
                  {industries.map((ind) => <option key={ind} value={ind}>{ind}</option>)}
                </select>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs tabular-nums">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                  <th className="py-2">标的</th>
                  {screenKind !== 'etf' && <th className="py-2">行业</th>}
                  {screenKind === 'breakout' && <th className="py-2">突破级别</th>}
                  <th className="py-2 text-right">{data?.ladder?.live_relay?.is_live ? '实时价' : '价格'}</th>
                  {data?.ladder?.live_relay?.is_live && <th className="py-2 text-right">今日盘中</th>}
                  {screenKind === 'breakout' ? (
                    <>
                      <th className="py-2 text-right">突破日涨跌</th>
                      <th className="py-2 text-right">量比</th>
                      <th className="py-2 text-right">换手率</th>
                    </>
                  ) : (
                    <>
                      <th className="py-2 text-right">RPS50</th>
                      <th className="py-2 text-right">RPS120</th>
                      <th className="py-2 text-right">RPS250</th>
                    </>
                  )}
                  {screenKind === 'rps' && <th className="py-2 text-right">连续天数</th>}
                  {screenKind !== 'etf' && <th className="py-2 text-right">市值(亿)</th>}
                  <th className="py-2 text-right">自选</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {screenerRows.slice(0, 100).map((r: any) => {
                  const watched = isWatched(r.code)
                  const dispPrice = r.live_price ?? r.price ?? r.close
                  return (
                    <tr key={r.code} onClick={() => openStock(r.code)} className="hover:bg-[var(--bg-subtle)] cursor-pointer">
                      <td className="py-2.5 pr-2 whitespace-nowrap">
                        <div className="font-semibold text-[var(--text-primary)]">{r.name}</div>
                        <div className="text-[10px] font-mono text-[var(--text-muted)]">{r.code}</div>
                      </td>
                      {screenKind !== 'etf' && <td className="py-2.5 pr-2 text-[var(--text-secondary)]">{r.industry || '—'}</td>}
                      {screenKind === 'breakout' && <td className="py-2.5 pr-2"><span className="px-2 py-0.5 rounded badge-accent font-medium">{r.level}</span></td>}
                      <td className="py-2.5 text-right font-semibold">{fmtNum(dispPrice, screenKind === 'etf' ? 3 : 2)}</td>
                      {data?.ladder?.live_relay?.is_live && (
                        <td className="py-2.5 text-right whitespace-nowrap">
                          <span className={`font-bold ${pctColorClass(r.live_pct)}`}>{fmtPct(r.live_pct)}</span>
                          {r.live_tag && <span className={`ml-1 text-[10px] px-1 rounded font-semibold ${toneClass(r.live_tone)}`}>{r.live_tag}</span>}
                        </td>
                      )}
                      {screenKind === 'breakout' ? (
                        <>
                          <td className={`py-2.5 text-right font-bold ${pctColorClass(r.pct_chg)}`}>{fmtPct(r.pct_chg)}</td>
                          <td className="py-2.5 text-right">{fmtNum(r.vol_ratio, 2)}</td>
                          <td className="py-2.5 text-right">{fmtPct(r.turnover, 2, false)}</td>
                        </>
                      ) : (
                        <>
                          <td className="py-2.5 text-right font-bold text-[var(--accent)]">
                            {fmtNum(r.rps50, 1)}
                            {r.is_new && <span className="ml-1 text-[10px] px-1 rounded badge-up">新</span>}
                          </td>
                          <td className="py-2.5 text-right">{fmtNum(r.rps120, 1)}</td>
                          <td className="py-2.5 text-right">{fmtNum(r.rps250, 1)}</td>
                        </>
                      )}
                      {screenKind === 'rps' && <td className="py-2.5 text-right">{r.streak}天</td>}
                      {screenKind !== 'etf' && <td className="py-2.5 text-right">{fmtNum(r.mv_yi, 1)}</td>}
                      <td className="py-2.5 text-right">
                        <button onClick={(e) => { e.stopPropagation(); toggleWatchlist(r.code) }} className="p-1">
                          <Star className={`w-3.5 h-3.5 ${watched ? 'fill-amber-500 text-amber-500' : 'text-[var(--text-faint)]'}`} />
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: Six Strategy Pools */}
      {!loading && tab === 'pools' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {(data?.strategy_pools || []).map((p: any) => {
              const ls = p.live_summary
              return (
                <button
                  key={p.key}
                  onClick={() => {
                    setActivePool(p.key)
                    setPoolFilter('all')
                    setPoolQuery('')
                    setPoolSort('auto')
                  }}
                  className={`px-3 py-2 rounded-xl text-xs font-semibold border transition-colors inline-flex items-center gap-1.5 ${
                    activePool === p.key
                      ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                      : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--accent)]'
                  }`}
                >
                  <span>{p.title} ({p.count})</span>
                  {ls?.is_live && ls.median_pct != null && (
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded font-bold tabular-nums ${
                        activePool === p.key
                          ? 'bg-white/20 text-white'
                          : ls.median_pct > 0
                            ? 'bg-[var(--up-soft)] text-up'
                            : ls.median_pct < 0
                              ? 'bg-[var(--down-soft)] text-down'
                              : 'bg-[var(--bg-muted)] text-[var(--text-muted)]'
                      }`}
                    >
                      今中位 {fmtPct(ls.median_pct, 1)}
                    </span>
                  )}
                </button>
              )
            })}
          </div>
          {selectedPoolObj && (
            <div className="card p-4 sm:p-5 space-y-3.5">
              {/* Header: Selection Date + Next-Day Live Feedback Summary */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="font-bold text-base">{selectedPoolObj.title}</h2>
                    {selectedPoolObj.date && (
                      <span className="text-[11px] px-2 py-0.5 rounded-full font-semibold bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
                        入选基准：{selectedPoolObj.date} 收盘筛选
                      </span>
                    )}
                    {selectedPoolObj.live_summary?.is_live && (
                      <span className="text-[11px] px-2 py-0.5 rounded-full font-semibold badge-up">
                        次日实时核对 · {String(selectedPoolObj.live_summary.quote_time || '').slice(5, 16) || selectedPoolObj.live_summary.trade_date}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    显示 {poolDisplayItems.length} / {selectedPoolObj.count} 只 · 点击任意标的查看 K 线与 AI 拆解
                  </span>
                </div>
                {selectedPoolObj.note && <p className="text-xs text-[var(--text-muted)]">{selectedPoolObj.note}</p>}
                {selectedPoolObj.next_day_anchor && (
                  <p className="text-xs text-[var(--accent)]">次日核对锚点：{selectedPoolObj.next_day_anchor}</p>
                )}

                {selectedPoolObj.live_summary?.is_live && (
                  <div className="p-2.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs tabular-nums">
                    <span className="font-bold text-[var(--text-primary)]">
                      次日兑现反馈（{selectedPoolObj.date?.slice(5) || '昨'}选 → {selectedPoolObj.live_summary.trade_date?.slice(5) || '今'}跟）
                    </span>
                    <span>
                      今日红盘 <strong className="text-up">{selectedPoolObj.live_summary.up}</strong>/{selectedPoolObj.live_summary.tracked}
                      （{fmtPct(selectedPoolObj.live_summary.up_ratio, 0, false)}）
                    </span>
                    <span>
                      涨停晋级 <strong className="text-up">{selectedPoolObj.live_summary.limit_up}</strong>
                    </span>
                    {selectedPoolObj.live_summary.broken > 0 && (
                      <span>
                        炸板 <strong className="text-signal">{selectedPoolObj.live_summary.broken}</strong>
                      </span>
                    )}
                    <span>
                      大面(≤-5%) <strong className="text-down">{selectedPoolObj.live_summary.big_loss}</strong>
                    </span>
                    <span>
                      池内中位{' '}
                      <strong className={pctColorClass(selectedPoolObj.live_summary.median_pct)}>
                        {fmtPct(selectedPoolObj.live_summary.median_pct)}
                      </strong>
                    </span>
                  </div>
                )}
              </div>

              {/* Filter & Sort Controls */}
              {selectedPoolObj.items?.length > 0 && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--border-subtle)]">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-[var(--text-faint)] absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={poolQuery}
                        onChange={(e) => setPoolQuery(e.target.value)}
                        placeholder="搜拼音 / 代码 / 名称 / 行业..."
                        className="pl-8 pr-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs w-52 focus:outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                    <div className="flex flex-wrap gap-1 text-[11px] font-semibold">
                      {(
                        [
                          ['all', '全部'],
                          ...(poolHasLive
                            ? ([
                                ['live_zt', '今日涨停'],
                                ['live_up', '今日红盘'],
                                ['live_weak', '今日掉队≤-3%'],
                              ] as const)
                            : []),
                          ['small_mv', '小市值<50亿'],
                          ...(poolHasRisks ? ([['no_risk', '排除长上影风险']] as const) : []),
                        ] as const
                      ).map(([k, lbl]) => (
                        <button
                          key={k}
                          type="button"
                          onClick={() => setPoolFilter(k as any)}
                          className={`px-2 py-1 rounded-lg border transition-colors ${
                            poolFilter === k
                              ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                              : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--accent)]'
                          }`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1 text-[11px]">
                    <span className="text-[var(--text-muted)]">排序：</span>
                    {(
                      [
                        ...(poolHasLive ? ([['live_pct', '今日强弱']] as const) : []),
                        ['default', '战法原始序'],
                        ...(poolHasFirstTime ? ([['first_time', '首封时间']] as const) : []),
                        ...(poolHasSeal ? ([['seal_yi', '封单额']] as const) : []),
                        ...(poolHasMa6 ? ([['dist_ma6', '贴近MA6']] as const) : []),
                        ['circ_mv', '小市值优先'],
                      ] as const
                    ).map(([k, lbl]) => (
                      <button
                        key={k}
                        type="button"
                        onClick={() => setPoolSort(k as any)}
                        className={`px-2 py-1 rounded-md font-semibold transition-colors ${
                          effectivePoolSort === k
                            ? 'bg-[var(--accent)]/12 text-[var(--accent)]'
                            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-muted)]'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Structured Table separating Selection Evidence vs Next-Day Live Performance */}
              {poolDisplayItems.length ? (
                <div className="overflow-x-auto -mx-2 px-2">
                  <table className="w-full text-xs sm:text-[13px] tabular-nums">
                    <thead>
                      <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left text-xs">
                        <th className="py-2 pr-2">标的 / 行业</th>
                        <th className="py-2 pr-2">入选依据与关键特征（{selectedPoolObj.date?.slice(5) || '基准日'}）</th>
                        <th className="py-2 pr-2 text-right whitespace-nowrap">
                          {selectedPoolObj.date ? `${selectedPoolObj.date.slice(5)} 收盘` : '基准收盘'}
                        </th>
                        {poolHasLive && <th className="py-2 pr-2 text-right whitespace-nowrap">今日实时跟踪</th>}
                        <th className="py-2 text-right">自选</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {poolDisplayItems.map((it: any) => {
                        const watched = isWatched(it.code)
                        const metrics: string[] = []
                        if (it.first_time) metrics.push(`首封 ${String(it.first_time).slice(0, 5)}`)
                        if (it.zbc != null) metrics.push(it.zbc === 0 ? '0炸' : `炸${it.zbc}次`)
                        if (it.seal_yi != null && it.seal_yi > 0) metrics.push(`封单 ${fmtNum(it.seal_yi, 2)}亿`)
                        if (it.ma6 != null) metrics.push(`MA6 ${fmtNum(it.ma6, 2)}${it.dist_ma6_pct != null ? ` (${fmtPct(it.dist_ma6_pct, 1)})` : ''}`)
                        if (it.turnover != null) metrics.push(`换手 ${fmtNum(it.turnover, 1)}%`)
                        if (it.circ_mv_yi != null) metrics.push(`流值 ${fmtNum(it.circ_mv_yi, 1)}亿`)

                        return (
                          <tr
                            key={it.code}
                            onClick={() => openStock(it.code)}
                            className="hover:bg-[var(--bg-subtle)] cursor-pointer align-top"
                          >
                            <td className="py-2.5 pr-2 whitespace-nowrap">
                              <div className="flex items-center gap-1.5">
                                <span className="font-bold text-[var(--text-primary)]">{it.name}</span>
                                {it.limit_times != null && it.limit_times >= 1 && (
                                  <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold ${it.limit_times >= 2 ? 'badge-up' : 'badge-neutral'}`}>
                                    {it.limit_times === 1 ? '首板' : `${it.limit_times}板`}
                                  </span>
                                )}
                                {it.limit_times == null && it.max_boards != null && it.max_boards >= 2 && (
                                  <span className="text-[10px] px-1.5 py-0.5 rounded badge-neutral font-semibold">
                                    曾{it.max_boards}板
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                                <span className="font-mono">{it.code}</span>
                                {it.industry && <span> · {it.industry}</span>}
                              </div>
                            </td>

                            <td className="py-2.5 pr-2 min-w-[260px] max-w-[460px]">
                              {metrics.length > 0 && (
                                <div className="text-xs text-[var(--text-primary)] font-medium leading-snug">
                                  {metrics.join(' · ')}
                                </div>
                              )}
                              <div className="mt-1 flex flex-wrap gap-1">
                                {(it.tags || []).map((tg: string, idx: number) => (
                                  <span
                                    key={idx}
                                    className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-subtle)]"
                                  >
                                    {tg}
                                  </span>
                                ))}
                                {(it.risks || []).map((rk: string, idx: number) => (
                                  <span
                                    key={`r-${idx}`}
                                    className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-400/30 font-semibold"
                                  >
                                    {rk}
                                  </span>
                                ))}
                              </div>
                              {it.trend_anchors && (
                                <div className="text-[11px] text-[var(--text-muted)] mt-1 truncate" title={it.trend_anchors}>
                                  同行业趋势锚：{it.trend_anchors}
                                </div>
                              )}
                            </td>

                            <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                              <div className="font-semibold text-[var(--text-primary)]">{fmtNum(it.close, 2)}</div>
                              <div className="text-[11px] text-[var(--text-muted)]">
                                {it.pct_chg != null ? (
                                  <span className={pctColorClass(it.pct_chg)}>{fmtPct(it.pct_chg)}</span>
                                ) : it.limit_times != null ? (
                                  <span className="text-up font-medium">涨停入选</span>
                                ) : (
                                  '基准收盘'
                                )}
                              </div>
                            </td>

                            {poolHasLive && (
                              <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                                <div className="flex items-center justify-end gap-1.5">
                                  <span className={`font-bold text-sm ${pctColorClass(it.live_pct)}`}>
                                    {fmtPct(it.live_pct)}
                                  </span>
                                  {it.live_tag && (
                                    <span className={`text-[10px] px-1.5 py-0.5 rounded font-semibold ${toneClass(it.live_tone)}`}>
                                      {it.live_tag}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-[var(--text-muted)]">
                                  现价 {fmtNum(it.live_price, 2)}
                                </div>
                              </td>
                            )}

                            <td className="py-2.5 text-right">
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation()
                                  toggleWatchlist(it.code)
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
              ) : (
                <div className="py-8 text-center text-xs text-[var(--text-muted)]">
                  {selectedPoolObj.items?.length ? '当前筛选条件下暂无匹配标的。' : '当日无满足该战法客观条件的标的。'}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: Full-Market Severe Abnormal Fluctuation Monitor (Kaipanla-grade) */}
      {!loading && tab === 'abnormal' && (() => {
        const abn = data?.abnormal || {}
        const tomorrowList: any[] = abn.tomorrow_watch || []
        const todayList: any[] = abn.today_watch || []
        const hotList: any[] = abn.hot_deviations || []
        const recentAll: any[] = abn.recent_triggers || []
        const recentFiltered = recentAll.filter((r) => {
          const rule = String(r.rule || '')
          if (recentRuleFilter === '10d') return rule.includes('10日100%')
          if (recentRuleFilter === '30d') return rule.includes('30日200%')
          if (recentRuleFilter === 'same') return rule.includes('同向异动')
          return true
        })

        return (
          <div className="space-y-4">
            {/* Header & Sub-tab Switcher */}
            <div className="card p-4 sm:p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h2 className="font-bold text-base sm:text-lg">全市场严重异动偏离监控</h2>
                    <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${abn.is_live ? 'badge-up' : 'badge-accent'}`}>
                      {abn.is_live
                        ? `盘中实时重算 · ${abn.date}`
                        : abn.is_closing_snapshot
                        ? `收盘快算 · ${abn.date}`
                        : `收盘口径 · ${abn.date || '—'}`}
                    </span>
                    {abn.is_closing_snapshot && (
                      <span className="text-[11px] text-[var(--text-muted)]">
                        已按今日 15:00 收盘价全市场重算 · 18:37 同步正式归档
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--text-muted)] mt-1">
                    {abn.rules_note || '覆盖沪/深主板、创业板、科创板、北交所全市场 10日100% / 30日200% / 10日同向异动规则，精确到 0.01 元触发价。'}
                  </p>
                </div>

                <div className="flex gap-1 p-1 rounded-xl bg-[var(--bg-muted)] border border-[var(--border-subtle)]">
                  <button
                    onClick={() => setAbnSubTab('severe')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      abnSubTab === 'severe' ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    严重异动（明日 {tomorrowList.length} / 今日 {todayList.length}）
                  </button>
                  <button
                    onClick={() => setAbnSubTab('hot')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      abnSubTab === 'hot' ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    热门股偏离值（{hotList.length}）
                  </button>
                </div>
              </div>

              {/* Bypass / Press-down expectation mode switcher */}
              <div className="pt-2.5 border-t border-[var(--border-subtle)] flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-semibold text-[var(--text-secondary)]">绕异动预期口径：</span>
                  {([
                    [0, '平盘绕 (0%/日)'],
                    [-2, '小跌压 (-2%/日)'],
                    [-4, '中阴压 (-4%/日)'],
                  ] as const).map(([v, lbl]) => (
                    <button
                      key={v}
                      onClick={() => setBypassWaitPct(v)}
                      className={`px-2.5 py-1 rounded-lg font-semibold border transition-colors ${
                        bypassWaitPct === v
                          ? 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/40'
                          : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                <span className="text-[11px] text-[var(--text-muted)]">
                  点击任意标的的「绕异动预期」标签可查看 0~5 日完整阶梯并自定义压盘幅度
                </span>
              </div>
            </div>

            {abnSubTab === 'severe' ? (
              <div className="space-y-4">
                {/* Section 1: Tomorrow can trigger severe abnormal within limit-up */}
                {(!abn.is_live || tomorrowList.length > 0) && (
                  <div className="card p-4 sm:p-5 space-y-3">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2">
                        <span className="w-1 h-4 rounded-full bg-[var(--accent)]" />
                        <h3 className="font-bold text-sm sm:text-base">
                          {abn.is_live ? '按当前现价推演：明日涨幅至涨停能触发严重异动的个股' : '明日涨幅至涨停，能触发严重异动的个股'}
                        </h3>
                        <span className="text-xs px-2 py-0.5 rounded-full bg-[var(--bg-muted)] text-[var(--text-muted)] font-semibold">
                          {tomorrowList.length} 只
                        </span>
                      </div>
                      <span className="text-xs text-[var(--text-muted)]">假设明日对应基准指数平盘(0%)测算</span>
                    </div>

                    {tomorrowList.length > 0 ? (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs sm:text-[13px] tabular-nums">
                          <thead>
                            <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left text-xs">
                              <th className="py-2 font-medium">股票名称 / 题材</th>
                              <th className="py-2 font-medium">板块 / 基准</th>
                              <th className="py-2 text-right font-medium">{abn.is_live ? '盘中现价 / 当日涨幅' : '最新收盘 / 当日涨幅'}</th>
                              <th className="py-2 text-right font-medium">明日触发涨幅 / 触发价</th>
                              <th className="py-2 text-right font-medium">次日触发空间 / 规则</th>
                              <th className="py-2 text-right font-medium">绕异动预期（点击推演）</th>
                              <th className="py-2 text-right font-medium">当前 10日 / 30日偏离</th>
                              <th className="py-2 text-right font-medium">自选</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border-subtle)]">
                            {tomorrowList.map((r: any) => {
                              const watched = isWatched(r.code)
                              const bpKey = bypassWaitPct === 0 ? '0' : String(bypassWaitPct)
                              const bp = r.bypass?.[bpKey]
                              return (
                                <tr key={r.code} onClick={() => openStock(r.code)} className="hover:bg-[var(--bg-subtle)] cursor-pointer">
                                  <td className="py-2.5 pr-2 whitespace-nowrap">
                                    <div className="flex items-center gap-1.5">
                                      <span className="font-semibold text-[var(--text-primary)]">{r.name}</span>
                                      {r.theme && (
                                        <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--signal-soft)] text-[var(--signal)] font-medium">
                                          {r.theme}
                                        </span>
                                      )}
                                    </div>
                                    <div className="text-xs font-mono text-[var(--text-muted)]">{r.code}</div>
                                  </td>
                                  <td className="py-2.5 pr-2 whitespace-nowrap text-[var(--text-secondary)]">
                                    <div>{r.board}</div>
                                    <div className="text-[11px] text-[var(--text-faint)]">{r.benchmark_name}</div>
                                  </td>
                                  <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                                    <div className={`font-bold ${pctColorClass(r.pct_chg)}`}>{fmtPct(r.pct_chg)}</div>
                                    <div className="text-xs text-[var(--text-muted)]">{fmtNum(r.close, 2)}</div>
                                  </td>
                                  <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                                    <div className="font-bold text-signal">{fmtPct(r.trigger_pct, 2, false)}</div>
                                    <div className="text-xs font-semibold text-[var(--text-primary)]">{fmtNum(r.trigger_price, 2)}</div>
                                  </td>
                                  <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                                    <div className={`font-bold ${r.room_pct <= 3 ? 'text-up' : 'text-[var(--text-primary)]'}`}>
                                      {fmtPct(r.room_pct, 2, false)}
                                    </div>
                                    <div className="text-[11px] text-[var(--text-muted)]">{r.rule}</div>
                                  </td>
                                  <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                                    <button
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        setBypassTarget({ ...r, asof: abn.date })
                                      }}
                                      className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                                        bp?.improved
                                          ? 'badge-accent border-[var(--accent)]/35 hover:bg-[var(--accent)] hover:text-white'
                                          : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--accent)]/40 hover:text-[var(--accent)]'
                                      }`}
                                      title="点击展开 0~5 日绕异动 / 压异动阶梯推演"
                                    >
                                      {bp?.summary || '推演绕异动 →'}
                                    </button>
                                  </td>
                                  <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                                    <div className="font-semibold text-up">{fmtPct(r.dev_10d, 1, false)}</div>
                                    <div className="text-[11px] text-[var(--text-muted)]">30日 {fmtPct(r.dev_30d, 1, false)}</div>
                                  </td>
                                  <td className="py-2.5 text-right">
                                    <button onClick={(e) => { e.stopPropagation(); toggleWatchlist(r.code) }} className="p-1">
                                      <Star className={`w-4 h-4 ${watched ? 'fill-amber-500 text-amber-500' : 'text-[var(--text-faint)]'}`} />
                                    </button>
                                  </td>
                                </tr>
                              )
                            })}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div className="py-6 text-center text-xs text-[var(--text-muted)]">明日涨停板内暂无可触发严重异动的个股。</div>
                    )}
                  </div>
                )}

                {/* Section 2: Today can trigger severe abnormal within limit-up (Pin-line monitor!) */}
                <div className="card p-4 sm:p-5 space-y-3">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2">
                      <span className="w-1 h-4 rounded-full bg-[var(--up)]" />
                      <h3 className="font-bold text-sm sm:text-base">
                        今日涨幅至涨停，能触发严重异动的个股
                      </h3>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-[var(--bg-muted)] text-[var(--text-muted)] font-semibold">
                        {todayList.length} 只
                      </span>
                    </div>
                    <span className="text-xs text-[var(--text-muted)]">
                      按当日剩余异动空间从小到大排列 · 识别主力「压线卡异动」控盘
                    </span>
                  </div>

                  {todayList.length > 0 ? (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs sm:text-[13px] tabular-nums">
                        <thead>
                          <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left text-xs">
                            <th className="py-2 font-medium">股票名称 / 题材</th>
                            <th className="py-2 font-medium">板块</th>
                            <th className="py-2 text-right font-medium">{abn.is_live ? '盘中涨幅 / 现价' : '今日涨幅 / 收盘'}</th>
                            <th className="py-2 text-right font-medium">触发异动涨幅 / 价位</th>
                            <th className="py-2 text-right font-medium">当日触发偏离空间</th>
                            <th className="py-2 text-right font-medium">绕异动预期</th>
                            <th className="py-2 text-right font-medium">状态</th>
                            <th className="py-2 text-right font-medium">自选</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)]">
                          {todayList.map((r: any) => {
                            const watched = isWatched(r.code)
                            const dispPct = abn.is_live && r.live_pct !== undefined && r.live_pct !== null ? r.live_pct : r.pct_chg
                            const dispPrice = abn.is_live && r.live_price !== undefined && r.live_price !== null ? r.live_price : r.close
                            const room = abn.is_live && r.live_room_pct !== undefined && r.live_room_pct !== null ? r.live_room_pct : r.room_pct
                            const triggered = Boolean(r.triggered_today || r.triggered_live || (room !== null && room <= 0))
                            const pinLine = !triggered && room !== null && room <= 1.5
                            const bpKey = bypassWaitPct === 0 ? '0' : String(bypassWaitPct)
                            const bp = r.bypass?.[bpKey]
                            return (
                              <tr key={r.code} onClick={() => openStock(r.code)} className="hover:bg-[var(--bg-subtle)] cursor-pointer">
                                <td className="py-2.5 pr-2 whitespace-nowrap">
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-semibold text-[var(--text-primary)]">{r.name}</span>
                                    {r.theme && (
                                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--signal-soft)] text-[var(--signal)] font-medium">
                                        {r.theme}
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-xs font-mono text-[var(--text-muted)]">{r.code}</div>
                                </td>
                                <td className="py-2.5 pr-2 whitespace-nowrap text-[var(--text-secondary)]">{r.board}</td>
                                <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                                  <div className={`font-bold ${pctColorClass(dispPct)}`}>{fmtPct(dispPct)}</div>
                                  <div className="text-xs text-[var(--text-muted)]">{fmtNum(dispPrice, 2)}</div>
                                </td>
                                <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                                  <div className="font-bold text-signal">{fmtPct(r.trigger_pct, 2, false)}</div>
                                  <div className="text-xs font-semibold text-[var(--text-primary)]">{fmtNum(r.trigger_price, 2)}</div>
                                </td>
                                <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                                  <div className={`font-bold ${triggered || pinLine ? 'text-up' : 'text-[var(--text-primary)]'}`}>
                                    {fmtPct(room, 2, false)}
                                  </div>
                                  <div className="text-[11px] text-[var(--text-muted)]">{r.rule}</div>
                                </td>
                                <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      setBypassTarget({ ...r, asof: abn.date })
                                    }}
                                    className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                                      bp?.improved
                                        ? 'badge-accent border-[var(--accent)]/35 hover:bg-[var(--accent)] hover:text-white'
                                        : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--accent)]/40 hover:text-[var(--accent)]'
                                    }`}
                                    title="点击展开 0~5 日绕异动 / 压异动阶梯推演"
                                  >
                                    {bp?.summary || '推演绕异动 →'}
                                  </button>
                                </td>
                                <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                                  {triggered ? (
                                    <span className="text-xs px-2 py-0.5 rounded badge-up font-bold">已触发严重异动</span>
                                  ) : pinLine ? (
                                    <span className="text-xs px-2 py-0.5 rounded badge-signal font-bold">精准压线卡异动</span>
                                  ) : (
                                    <span className="text-xs px-2 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-secondary)]">涨停可触</span>
                                  )}
                                </td>
                                <td className="py-2.5 text-right">
                                  <button onClick={(e) => { e.stopPropagation(); toggleWatchlist(r.code) }} className="p-1">
                                    <Star className={`w-4 h-4 ${watched ? 'fill-amber-500 text-amber-500' : 'text-[var(--text-faint)]'}`} />
                                  </button>
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="py-6 text-center text-xs text-[var(--text-muted)]">今日涨停板内暂无可触发严重异动的个股。</div>
                  )}
                </div>

                {/* Section 3: Recent triggered severe abnormal events (last 15 trading days + next-day feedback) */}
                <div className="card p-4 sm:p-5 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="w-1 h-4 rounded-full bg-[var(--signal)]" />
                      <h3 className="font-bold text-sm sm:text-base">近期严重异动（近 15 个交易日）</h3>
                      <span className="text-xs px-2 py-0.5 rounded-full bg-[var(--bg-muted)] text-[var(--text-muted)] font-semibold">
                        {recentFiltered.length} 条
                      </span>
                    </div>
                    <div className="flex gap-1">
                      {([
                        ['all', '全部'],
                        ['10d', '10日100%'],
                        ['30d', '30日200%'],
                        ['same', '同向异动'],
                      ] as const).map(([k, lbl]) => (
                        <button
                          key={k}
                          onClick={() => setRecentRuleFilter(k)}
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium border ${
                            recentRuleFilter === k
                              ? 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/40 font-semibold'
                              : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)]'
                          }`}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  {recentFiltered.length > 0 ? (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs sm:text-[13px] tabular-nums">
                        <thead>
                          <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left text-xs">
                            <th className="py-2 font-medium">股票名称 / 题材</th>
                            <th className="py-2 font-medium">异动日期</th>
                            <th className="py-2 font-medium">触发异动规则</th>
                            <th className="py-2 text-right font-medium">触发日涨跌</th>
                            <th className="py-2 text-right font-medium">次日涨跌（监管反馈）</th>
                            <th className="py-2 text-right font-medium">自选</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)]">
                          {recentFiltered.map((r: any, idx: number) => {
                            const watched = isWatched(r.code)
                            return (
                              <tr key={`${r.code}_${r.trigger_date}_${idx}`} onClick={() => openStock(r.code)} className="hover:bg-[var(--bg-subtle)] cursor-pointer">
                                <td className="py-2.5 pr-2 whitespace-nowrap">
                                  <div className="flex items-center gap-1.5">
                                    <span className="font-semibold text-[var(--text-primary)]">{r.name}</span>
                                    {r.theme && (
                                      <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--signal-soft)] text-[var(--signal)] font-medium">
                                        {r.theme}
                                      </span>
                                    )}
                                  </div>
                                  <div className="text-xs font-mono text-[var(--text-muted)]">{r.code} · {r.board}</div>
                                </td>
                                <td className="py-2.5 pr-2 whitespace-nowrap text-[var(--text-secondary)]">{r.trigger_date}</td>
                                <td className="py-2.5 pr-2 whitespace-nowrap">
                                  <div className="font-semibold text-up">触发严重异动</div>
                                  <div className="text-[11px] text-[var(--text-muted)]">{r.rule}（10日 {fmtPct(r.dev_10d, 1, false)}）</div>
                                </td>
                                <td className={`py-2.5 pr-2 text-right font-semibold ${pctColorClass(r.trigger_day_pct)}`}>
                                  {fmtPct(r.trigger_day_pct)}
                                </td>
                                <td className={`py-2.5 pr-2 text-right font-bold ${pctColorClass(r.next_day_pct)}`}>
                                  {r.next_day_pct !== null && r.next_day_pct !== undefined ? fmtPct(r.next_day_pct) : '待次日验证'}
                                </td>
                                <td className="py-2.5 text-right">
                                  <button onClick={(e) => { e.stopPropagation(); toggleWatchlist(r.code) }} className="p-1">
                                    <Star className={`w-4 h-4 ${watched ? 'fill-amber-500 text-amber-500' : 'text-[var(--text-faint)]'}`} />
                                  </button>
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="py-6 text-center text-xs text-[var(--text-muted)]">近 15 个交易日暂无匹配该规则的严重异动记录。</div>
                  )}
                </div>
              </div>
            ) : (
              /* Sub-tab 2: Hot stocks deviation early-warning radar */
              <div className="card p-4 sm:p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="font-bold text-sm sm:text-base">热门股偏离值提前雷达（10日 ≥ 55% / 30日 ≥ 120% / 10日同向异动 ≥ 2次）</h3>
                    <p className="text-xs text-[var(--text-muted)] mt-0.5">提前 1~3 个交易日锁定逼近监管红线的强势股，按距离次日触发严重异动由近到远排序。</p>
                  </div>
                </div>
                {hotList.length > 0 ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs sm:text-[13px] tabular-nums">
                      <thead>
                        <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left text-xs">
                          <th className="py-2 font-medium">股票名称 / 题材</th>
                          <th className="py-2 font-medium">板块</th>
                          <th className="py-2 text-right font-medium">{abn.is_live ? '盘中现价 / 涨跌' : '最新收盘 / 涨跌'}</th>
                          <th className="py-2 text-right font-medium">10日最大偏离</th>
                          <th className="py-2 text-right font-medium">30日最大偏离</th>
                          <th className="py-2 text-right font-medium">10日同向异动</th>
                          <th className="py-2 text-right font-medium">明日触发价 / 所需涨幅</th>
                          <th className="py-2 text-right font-medium">绕异动预期</th>
                          <th className="py-2 text-right font-medium">自选</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {hotList.map((r: any) => {
                          const watched = isWatched(r.code)
                          const bpKey = bypassWaitPct === 0 ? '0' : String(bypassWaitPct)
                          const bp = r.bypass?.[bpKey]
                          return (
                            <tr key={r.code} onClick={() => openStock(r.code)} className="hover:bg-[var(--bg-subtle)] cursor-pointer">
                              <td className="py-2.5 pr-2 whitespace-nowrap">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-semibold text-[var(--text-primary)]">{r.name}</span>
                                  {r.theme && (
                                    <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--signal-soft)] text-[var(--signal)] font-medium">
                                      {r.theme}
                                    </span>
                                  )}
                                </div>
                                <div className="text-xs font-mono text-[var(--text-muted)]">{r.code}</div>
                              </td>
                              <td className="py-2.5 pr-2 whitespace-nowrap text-[var(--text-secondary)]">{r.board}</td>
                              <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                                <div className="font-semibold">{fmtNum(r.close, 2)}</div>
                                <div className={`text-xs font-bold ${pctColorClass(r.pct_chg)}`}>{fmtPct(r.pct_chg)}</div>
                              </td>
                              <td className={`py-2.5 pr-2 text-right font-bold ${r.dev_10d >= 80 ? 'text-up' : 'text-[var(--text-primary)]'}`}>
                                {fmtPct(r.dev_10d, 1, false)}
                              </td>
                              <td className={`py-2.5 pr-2 text-right font-semibold ${r.dev_30d >= 160 ? 'text-up' : 'text-[var(--text-secondary)]'}`}>
                                {fmtPct(r.dev_30d, 1, false)}
                              </td>
                              <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                                <span className={`px-1.5 py-0.5 rounded font-semibold ${
                                  r.ord_cnt_10d >= (r.same_dir_limit - 1) ? 'badge-up' : 'bg-[var(--bg-muted)] text-[var(--text-secondary)]'
                                }`}>
                                  {r.ord_cnt_10d} / {r.same_dir_limit} 次
                                </span>
                              </td>
                              <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                                <div className={`font-bold ${r.within_limit ? 'text-up' : 'text-signal'}`}>
                                  {r.next_trigger_pct != null ? fmtPct(r.next_trigger_pct, 2, false) : '—'}
                                </div>
                                <div className="text-xs text-[var(--text-muted)]">
                                  {r.next_trigger_price != null ? `${fmtNum(r.next_trigger_price, 2)} (${r.next_rule})` : '—'}
                                </div>
                              </td>
                              <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setBypassTarget({ ...r, asof: abn.date })
                                  }}
                                  className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                                    bp?.improved
                                      ? 'badge-accent border-[var(--accent)]/35 hover:bg-[var(--accent)] hover:text-white'
                                      : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--accent)]/40 hover:text-[var(--accent)]'
                                  }`}
                                  title="点击展开 0~5 日绕异动 / 压异动阶梯推演"
                                >
                                  {bp?.summary || '推演绕异动 →'}
                                </button>
                              </td>
                              <td className="py-2.5 text-right">
                                <button onClick={(e) => { e.stopPropagation(); toggleWatchlist(r.code) }} className="p-1">
                                  <Star className={`w-4 h-4 ${watched ? 'fill-amber-500 text-amber-500' : 'text-[var(--text-faint)]'}`} />
                                </button>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="py-8 text-center text-xs text-[var(--text-muted)]">当前全市场暂无高偏离热门股。</div>
                )}
              </div>
            )}
          </div>
        )
      })()}

      {/* TAB 5: Full Live Quote & Multi-Period Tech Analysis */}
      {tab === 'tech' && (
        <div className="space-y-4">
          <div className="card p-4 space-y-3">
            <form
              onSubmit={(e) => {
                e.preventDefault()
                const raw = techInput.trim()
                if (!raw) return
                // Extract trailing code if user typed/picked "凯莱英 002821.SZ"
                const codeMatch = raw.match(/([0-9]{6}\.(?:SH|SZ|BJ)|[0-9]{5}\.HK|[A-Z]{1,6}(?:\.[A-Z]+)?)$/i)
                const sym = codeMatch && raw.includes(' ') ? codeMatch[1].toUpperCase() : raw
                setTechSymbol(sym)
                setParams({ tab: 'tech', symbol: sym }, { replace: true })
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <StockSymbolInput
                value={techInput}
                onChange={setTechInput}
                onSelect={(code) => {
                  setTechSymbol(code)
                  setParams({ tab: 'tech', symbol: code }, { replace: true })
                }}
                placeholder="搜拼音(如 kly / kailaiying) / 中文 / 代码 / 港美股"
                className="flex-1 min-w-[240px] max-w-sm"
              />
              <button className="px-4 py-2 rounded-xl bg-[var(--accent)] text-white text-xs font-semibold">查询 K 线</button>
              <div className="flex flex-wrap gap-1.5">
                {QUICK_SYMBOLS.map((q) => (
                  <button
                    type="button"
                    key={q.code}
                    onClick={() => {
                      setTechSymbol(q.code)
                      setTechInput(q.code)
                      setParams({ tab: 'tech', symbol: q.code }, { replace: true })
                    }}
                    className={`px-2.5 py-1.5 rounded-lg text-xs font-medium border whitespace-nowrap ${
                      techSymbol === q.code
                        ? 'bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent)]/50'
                        : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)]'
                    }`}
                  >
                    {q.name} <span className="text-[10px] opacity-70">{q.code.split('.')[0]}</span>
                  </button>
                ))}
              </div>
            </form>
          </div>

          <div className="card p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-baseline gap-3 flex-wrap tabular-nums">
                <h2 className="text-lg font-bold">{techData?.name || techSymbol}</h2>
                <span className="text-xs font-mono text-[var(--text-muted)]">{techData?.code || techSymbol}</span>
                {techData?.quote?.status === 'ok' && (
                  <>
                    <span className={`text-2xl font-bold ${pctColorClass(techData.quote.pct_chg)}`}>{fmtNum(techData.quote.price, 2)}</span>
                    <span className={`text-sm font-semibold ${pctColorClass(techData.quote.pct_chg)}`}>{fmtPct(techData.quote.pct_chg)}</span>
                    <span className="text-xs text-[var(--text-muted)]">成交 {fmtYi(techData.quote.amount_yi)} · 换手 {fmtPct(techData.quote.turnover, 2, false)}</span>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {(() => {
                  const symCode = techData?.code || techSymbol
                  const symName = techData?.name || techSymbol
                  const task = getStockAi(symCode)
                  return (
                    <>
                      <button
                        onClick={() => setNewsModalTarget({ symbol: symCode, name: symName })}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors"
                      >
                        <Newspaper className="w-3.5 h-3.5" />
                        公告与新闻扩散
                      </button>
                      <button
                        onClick={() => runStockAi(symCode, symName)}
                        disabled={Boolean(task?.loading)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white transition-colors"
                      >
                        <Zap className="w-3.5 h-3.5" />
                        {task?.loading ? 'AI 后台拆解中…' : task?.result?.analysis ? '已生成 AI 拆解' : 'AI 龙头与扩散'}
                      </button>
                    </>
                  )
                })()}
                <div className="flex gap-1 p-0.5 rounded-lg bg-[var(--bg-muted)]">
                  {([['day', '日K'], ['week', '周K'], ['month', '月K'], ['m60', '60分'], ['m30', '30分']] as const).map(([p, lbl]) => (
                    <button
                      key={p}
                      onClick={() => setTechPeriod(p)}
                      className={`px-2.5 py-1 rounded-md text-xs font-semibold ${techPeriod === p ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-muted)]'}`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                  <input type="checkbox" checked={showChan} onChange={(e) => setShowChan(e.target.checked)} className="accent-[var(--accent)]" />
                  缠论笔/中枢
                </label>
                <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                  <input type="checkbox" checked={showDinapoli} onChange={(e) => setShowDinapoli(e.target.checked)} className="accent-[var(--accent)]" />
                  帝纳波利关键位
                </label>
              </div>
            </div>

            <StockAiPanel code={techData?.code || techSymbol} name={techData?.name || techSymbol} />

            {/* Indicator Toolbar: Main Overlay (Custom MA / BBIBOLL / BOLL) + Sub Pane (VOL + MACD / KDJ) */}
            <div className="flex flex-wrap items-center justify-between gap-2.5 px-3 py-2 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-semibold text-[var(--text-muted)]">主图</span>
                <div className="flex gap-0.5 p-0.5 rounded-lg bg-[var(--bg-muted)]">
                  {([
                    ['ma', 'MA 均线'],
                    ['bbiboll', 'BBIBOLL 多空布林'],
                    ['boll', 'BOLL 布林'],
                    ['none', '纯K线'],
                  ] as Array<[MainIndicator, string]>).map(([m, lbl]) => (
                    <button
                      key={m}
                      type="button"
                      onClick={() => updateChartPrefs({ main: m })}
                      className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                        chartPrefs.main === m
                          ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>

                {chartPrefs.main === 'ma' && (
                  <button
                    type="button"
                    onClick={() => setShowMaEditor((v) => !v)}
                    className="px-2 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:border-[var(--accent)] text-[11px] font-mono text-[var(--text-secondary)]"
                    title="点击自定义均线周期（本地自动记忆）"
                  >
                    MA({chartPrefs.maPeriods.join('/')}) · {showMaEditor ? '收起' : '自定义'}
                  </button>
                )}

                {chartPrefs.main === 'bbiboll' && (
                  <div className="inline-flex items-center gap-1.5 text-[11px] text-[var(--text-secondary)] tabular-nums">
                    <span>N</span>
                    <input
                      type="number"
                      min={3}
                      max={60}
                      value={chartPrefs.bbibollN}
                      onChange={(e) => updateChartPrefs({ bbibollN: Math.max(3, Math.min(60, Number(e.target.value) || 11)) })}
                      className="w-12 px-1.5 py-0.5 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] text-center font-mono"
                    />
                    <span>M</span>
                    <input
                      type="number"
                      min={1}
                      max={20}
                      step={0.5}
                      value={chartPrefs.bbibollM}
                      onChange={(e) => updateChartPrefs({ bbibollM: Math.max(1, Math.min(20, Number(e.target.value) || 6)) })}
                      className="w-12 px-1.5 py-0.5 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] text-center font-mono"
                    />
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-semibold text-[var(--text-muted)]">副图</span>
                <div className="flex gap-0.5 p-0.5 rounded-lg bg-[var(--bg-muted)]">
                  {([
                    ['macd', 'VOL + MACD'],
                    ['kdj', 'VOL + KDJ'],
                    ['rsi', 'VOL + RSI'],
                    ['none', '仅成交量'],
                  ] as Array<[SubIndicator, string]>).map(([s, lbl]) => (
                    <button
                      key={s}
                      type="button"
                      onClick={() => updateChartPrefs({ sub: s })}
                      className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                        chartPrefs.sub === s
                          ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {chartPrefs.main === 'ma' && showMaEditor && (
              <div className="p-3 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-strong)] flex flex-wrap items-center justify-between gap-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-[var(--text-muted)]">常用预设：</span>
                  {MA_PRESETS.map((pr) => (
                    <button
                      key={pr.label}
                      type="button"
                      onClick={() => {
                        setMaDraft(pr.periods.join(','))
                        updateChartPrefs({ main: 'ma', maPeriods: pr.periods })
                      }}
                      className="px-2 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--accent)] text-[11px] font-medium"
                    >
                      {pr.label}
                    </button>
                  ))}
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] text-[var(--text-muted)]">自定义周期（逗号分隔，最多5条）：</span>
                  <input
                    value={maDraft}
                    onChange={(e) => setMaDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        applyMaDraft(maDraft)
                      }
                    }}
                    placeholder="如 5,10,20,60,120"
                    className="w-40 px-2 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] font-mono text-xs outline-none focus:border-[var(--accent)]"
                  />
                  <button
                    type="button"
                    onClick={() => applyMaDraft(maDraft)}
                    className="px-2.5 py-1 rounded-lg bg-[var(--accent)] text-white text-xs font-semibold"
                  >
                    应用
                  </button>
                </div>
              </div>
            )}

            {techLoading ? (
              <div className="h-[440px] flex items-center justify-center text-xs text-[var(--text-muted)]">正在拉取前复权 K 线并计算缠论/帝纳波利结构…</div>
            ) : techBars.length > 0 ? (
              <TradingViewChart
                symbol={techData?.code || techSymbol}
                symbolName={techData?.name || techSymbol}
                bars={techBars}
                tech={techData?.kline?.tech}
                prefs={chartPrefs}
                showChan={showChan}
                showDinapoli={showDinapoli}
              />
            ) : (
              <div className="h-[320px] flex items-center justify-center text-xs text-[var(--text-muted)] bg-[var(--bg-subtle)] rounded-xl">
                暂未获取到该标的实时 K 线（请检查代码或网络连通性）
              </div>
            )}

            {techData?.kline?.tech && (
              <div className="grid md:grid-cols-2 gap-3 pt-2 border-t border-[var(--border-subtle)] text-xs">
                <div className="p-3 rounded-xl bg-[var(--bg-subtle)] space-y-1">
                  <div className="font-bold text-[var(--text-primary)]">缠论结构摘要</div>
                  <div className="text-[var(--text-secondary)]">{techData.kline.tech.chan_status || '已完成分型/笔/中枢识别（蓝线为笔，橙框为中枢）。'}</div>
                </div>
                <div className="p-3 rounded-xl bg-[var(--bg-subtle)] space-y-1">
                  <div className="font-bold text-[var(--text-primary)]">帝纳波利参考点位</div>
                  <div className="flex flex-wrap gap-1.5 pt-0.5 tabular-nums">
                    {(techData.kline.tech.levels || []).map((lv: any) => (
                      <span key={`${lv.label}_${lv.price}`} className="px-2 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                        {lv.label}: <strong>{fmtNum(lv.price, 2)}</strong>
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <AbnormalBypassModal
        stock={bypassTarget}
        initialWaitPct={bypassWaitPct}
        onClose={() => setBypassTarget(null)}
      />

      <StockNewsModal
        symbol={newsModalTarget?.symbol || null}
        stockName={newsModalTarget?.name}
        onClose={() => setNewsModalTarget(null)}
      />
    </div>
  )
}
