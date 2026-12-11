import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Flame, TrendingUp, Layers, AlertTriangle, Activity, Star, Search } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet } from '../lib/api'
import { fmtInt, fmtNum, fmtPct, fmtYi, pctColorClass, toneClass } from '../lib/format'
import { EChart } from '../components/EChart'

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
  const { openStock, isWatched, toggleWatchlist } = useApp()

  const initTab = params.get('tab') || 'ladder'
  const [tab, setTab] = useState<'ladder' | 'screener' | 'pools' | 'abnormal' | 'tech'>(
    ['ladder', 'screener', 'pools', 'abnormal', 'tech'].includes(initTab) ? (initTab as any) : 'ladder'
  )

  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)

  // Screener sub-state
  const [screenKind, setScreenKind] = useState<'rps' | 'breakout' | 'etf'>('rps')
  const [query, setQuery] = useState('')
  const [industryFilter, setIndustryFilter] = useState('')
  const [activePool, setActivePool] = useState('')

  // Full Tech Analysis state
  const [techSymbol, setTechSymbol] = useState(params.get('symbol') || '600519.SH')
  const [techInput, setTechInput] = useState(params.get('symbol') || '600519.SH')
  const [techPeriod, setTechPeriod] = useState<'day' | 'week' | 'month' | 'm30' | 'm60'>('day')
  const [showChan, setShowChan] = useState(true)
  const [showDinapoli, setShowDinapoli] = useState(true)
  const [techData, setTechData] = useState<any>(null)
  const [techLoading, setTechLoading] = useState(false)

  useEffect(() => {
    const t = params.get('tab')
    const sym = params.get('symbol')
    if (t && ['ladder', 'screener', 'pools', 'abnormal', 'tech'].includes(t)) setTab(t as any)
    if (sym) {
      setTechSymbol(sym)
      setTechInput(sym)
    }
  }, [params])

  useEffect(() => {
    setLoading(true)
    apiGet('/api/v2/stocks')
      .then((res) => {
        setData(res)
        if (res?.strategy_pools?.[0]?.key) setActivePool(res.strategy_pools[0].key)
      })
      .finally(() => setLoading(false))
  }, [])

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
      if (q && !`${r.code} ${r.name} ${r.industry || ''}`.toLowerCase().includes(q)) return false
      return true
    })
  }, [data, screenKind, query, industryFilter])

  const industries = useMemo(() => {
    const raw: any[] = screenKind === 'rps' ? data?.rps || [] : screenKind === 'breakout' ? data?.breakout || [] : []
    return Array.from(new Set(raw.map((r) => r.industry).filter(Boolean))).sort()
  }, [data, screenKind])

  const techChartOption = useMemo(() => {
    const bars: any[] = techData?.kline?.bars || []
    if (!bars.length) return null
    const dates = bars.map((b) => b.date)
    const ohlc = bars.map((b) => [b.open, b.close, b.low, b.high])
    const vols = bars.map((b) => ({
      value: b.vol || 0,
      itemStyle: { color: (b.close ?? 0) >= (b.open ?? 0) ? 'rgba(216,58,82,0.45)' : 'rgba(22,137,106,0.45)' },
    }))
    const closes = bars.map((b) => b.close)
    const ma = (n: number) =>
      closes.map((_, i) => (i < n - 1 ? null : Number((closes.slice(i - n + 1, i + 1).reduce((a, b) => a + (b || 0), 0) / n).toFixed(3))))

    const dateSet = new Set(dates)
    const markLineData: any[] = []
    const markAreaData: any[] = []
    const tech = techData?.kline?.tech

    if (showChan && tech) {
      for (const s of tech.strokes || []) {
        if (dateSet.has(s.start_date) && dateSet.has(s.end_date)) {
          markLineData.push([{ coord: [s.start_date, s.start_price] }, { coord: [s.end_date, s.end_price] }])
        }
      }
      for (const pv of tech.pivots || []) {
        if (dateSet.has(pv.start_date) && dateSet.has(pv.end_date)) {
          markAreaData.push([
            { coord: [pv.start_date, pv.zd], itemStyle: { color: 'rgba(217,119,6,0.13)', borderColor: '#d97706', borderWidth: 1 } },
            { coord: [pv.end_date, pv.zg] },
          ])
        }
      }
    }
    if (showDinapoli && tech?.levels?.length) {
      for (const lv of tech.levels.slice(0, 6)) {
        if (lv.price) {
          markLineData.push({
            yAxis: lv.price,
            name: lv.label,
            lineStyle: { color: '#6366f1', type: 'dashed', width: 1 },
            label: { formatter: `${lv.label} ${fmtNum(lv.price, 2)}`, fontSize: 10, color: '#4f46e5' },
          })
        }
      }
    }

    return {
      animation: false,
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      legend: { top: 0, textStyle: { fontSize: 11, color: '#66758f' } },
      axisPointer: { link: [{ xAxisIndex: 'all' }] },
      grid: [
        { left: 56, right: 20, top: 32, height: '62%' },
        { left: 56, right: 20, top: '76%', height: '14%' },
      ],
      xAxis: [
        { type: 'category', data: dates, axisLabel: { show: false } },
        { type: 'category', gridIndex: 1, data: dates, axisLabel: { fontSize: 10, color: '#66758f' } },
      ],
      yAxis: [
        { scale: true, splitLine: { lineStyle: { color: 'rgba(148,163,184,0.16)' } }, axisLabel: { fontSize: 10, color: '#66758f' } },
        { scale: true, gridIndex: 1, splitNumber: 2, axisLabel: { show: false }, splitLine: { show: false } },
      ],
      dataZoom: [
        { type: 'inside', xAxisIndex: [0, 1], start: 45, end: 100 },
        { type: 'slider', xAxisIndex: [0, 1], top: '93%', height: 16, start: 45, end: 100 },
      ],
      series: [
        {
          name: 'K线',
          type: 'candlestick',
          data: ohlc,
          itemStyle: { color: '#d83a52', color0: '#16896a', borderColor: '#d83a52', borderColor0: '#16896a' },
          markLine: markLineData.length ? { symbol: ['none', 'none'], silent: true, lineStyle: { color: '#2563eb', width: 1.5 }, data: markLineData } : undefined,
          markArea: markAreaData.length ? { silent: true, data: markAreaData } : undefined,
        },
        { name: 'MA5', type: 'line', data: ma(5), showSymbol: false, lineStyle: { width: 1, color: '#f59e0b' } },
        { name: 'MA20', type: 'line', data: ma(20), showSymbol: false, lineStyle: { width: 1.3, color: '#8b5cf6' } },
        { name: 'MA60', type: 'line', data: ma(60), showSymbol: false, lineStyle: { width: 1.3, color: '#0ea5e9' } },
        { name: '成交量', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, data: vols },
      ],
    }
  }, [techData, showChan, showDinapoli])

  const selectedPoolObj = (data?.strategy_pools || []).find((p: any) => p.key === activePool)

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">选股与诊股</h1>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">短线连板梯队、异动窗口、RPS/新高/ETF 趋势筛选与全市场 K 线缠论技术分析一站打通。</p>
        </div>
        <div className="flex flex-wrap gap-1 p-1 rounded-xl bg-[var(--bg-muted)] border border-[var(--border-subtle)]">
          {([
            ['ladder', '涨停梯队', Flame],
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

      {loading && tab !== 'tech' && <div className="h-72 card animate-pulse" />}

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
                placeholder="搜名称 / 代码..."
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
            {(data?.strategy_pools || []).map((p: any) => (
              <button
                key={p.key}
                onClick={() => setActivePool(p.key)}
                className={`px-3 py-2 rounded-xl text-xs font-semibold border transition-colors ${
                  activePool === p.key
                    ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                    : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--accent)]'
                }`}
              >
                {p.title} ({p.count})
              </button>
            ))}
          </div>
          {selectedPoolObj && (
            <div className="card p-4 sm:p-5 space-y-3">
              <div>
                <h2 className="font-bold text-base">{selectedPoolObj.title}</h2>
                {selectedPoolObj.note && <p className="text-xs text-[var(--text-muted)] mt-1">{selectedPoolObj.note}</p>}
                {selectedPoolObj.next_day_anchor && (
                  <p className="text-xs text-[var(--accent)] mt-1">次日核对锚点：{selectedPoolObj.next_day_anchor}</p>
                )}
              </div>
              {selectedPoolObj.items?.length ? (
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {selectedPoolObj.items.map((it: any) => (
                    <div
                      key={it.code}
                      onClick={() => openStock(it.code)}
                      className="p-3 rounded-xl bg-[var(--bg-subtle)] hover:border-[var(--accent)] border border-[var(--border-subtle)] cursor-pointer flex justify-between items-start gap-2"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-sm">{it.name} <span className="text-[11px] font-mono text-[var(--text-muted)]">{it.code}</span></div>
                        <div className="text-[11px] text-[var(--text-muted)] mt-0.5 truncate">{it.industry} {it.note ? `· ${it.note}` : ''}</div>
                      </div>
                      <div className="text-right tabular-nums shrink-0">
                        <div className="text-xs font-bold">{fmtNum(it.live_price ?? it.close)}</div>
                        <div className={`text-[11px] font-semibold ${pctColorClass(it.live_pct ?? it.pct_chg)}`}>
                          {it.live_pct != null ? `今 ${fmtPct(it.live_pct)}` : fmtPct(it.pct_chg)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="py-8 text-center text-xs text-[var(--text-muted)]">当日无满足该战法客观条件的标的。</div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: Abnormal Windows */}
      {!loading && tab === 'abnormal' && (
        <div className="card p-4 sm:p-5 space-y-3">
          <div>
            <h2 className="font-bold text-base">严重异动偏离监控（{data?.abnormal?.date || '—'}）</h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">对照交易所 10 日/30 日累计偏离阈值，提前识别高位连板股的监管停牌风险。</p>
          </div>
          {data?.abnormal?.items?.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                    <th className="py-2">标的</th>
                    <th className="py-2">行业</th>
                    {data?.ladder?.live_relay?.is_live && <th className="py-2 text-right">今日盘中</th>}
                    <th className="py-2 text-right">观察窗口</th>
                    <th className="py-2 text-right">累计偏离</th>
                    <th className="py-2 text-right">距触发空间</th>
                    <th className="py-2 text-right">状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {data.abnormal.items.map((r: any) => (
                    <tr key={r.code} onClick={() => openStock(r.code)} className="hover:bg-[var(--bg-subtle)] cursor-pointer">
                      <td className="py-2.5 font-semibold">{r.name} <span className="font-mono text-[10px] text-[var(--text-muted)]">{r.code}</span></td>
                      <td className="py-2.5 text-[var(--text-muted)]">{r.industry || '—'}</td>
                      {data?.ladder?.live_relay?.is_live && (
                        <td className={`py-2.5 text-right font-bold ${pctColorClass(r.live_pct)}`}>{fmtPct(r.live_pct)}</td>
                      )}
                      <td className="py-2.5 text-right">{r.window_days}日</td>
                      <td className="py-2.5 text-right font-bold text-up">{fmtPct(r.deviation_pct)}</td>
                      <td className="py-2.5 text-right">{fmtPct(r.distance_pct)}</td>
                      <td className="py-2.5 text-right"><span className="px-2 py-0.5 rounded badge-signal font-medium">{r.status || '观察'}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="py-10 text-center text-xs text-[var(--text-muted)]">当前无高偏离预警记录。</div>
          )}
        </div>
      )}

      {/* TAB 5: Full Live Quote & Multi-Period Tech Analysis */}
      {tab === 'tech' && (
        <div className="space-y-4">
          <div className="card p-4 space-y-3">
            <form
              onSubmit={(e) => {
                e.preventDefault()
                if (techInput.trim()) {
                  const sym = techInput.trim().toUpperCase()
                  setTechSymbol(sym)
                  setParams({ tab: 'tech', symbol: sym }, { replace: true })
                }
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <div className="relative flex-1 min-w-[200px] max-w-sm">
                <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={techInput}
                  onChange={(e) => setTechInput(e.target.value)}
                  placeholder="输入代码如 600519.SH / 00700.HK / NVDA"
                  className="w-full pl-8 pr-3 py-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs outline-none focus:border-[var(--accent)]"
                />
              </div>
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

            {techLoading ? (
              <div className="h-[440px] flex items-center justify-center text-xs text-[var(--text-muted)]">正在拉取前复权 K 线并计算缠论/帝纳波利结构…</div>
            ) : techChartOption ? (
              <EChart option={techChartOption} height={440} />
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
    </div>
  )
}
