import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Newspaper, Globe2, Scale, Coins, Briefcase, Ruler, RefreshCw, ExternalLink, Zap, Activity, Layers } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet } from '../lib/api'
import { fmtInt, fmtNum, fmtPct, fmtYi, pctColorClass } from '../lib/format'
import { EChart } from '../components/EChart'
import { InstitutionRadarPanel } from '../components/InstitutionRadarPanel'
import { IndexOptionPanel } from '../components/IndexOptionPanel'

export function ToolboxPage() {
  const [params, setParams] = useSearchParams()
  const { openStock } = useApp()
  const initTab = params.get('tab') || 'news'
  const [tab, setTab] = useState<'news' | 'radar' | 'macro' | 'funding' | 'convertible' | 'options' | 'gurus' | 'fib'>(
    ['news', 'radar', 'macro', 'funding', 'convertible', 'options', 'gurus', 'fib'].includes(initTab) ? (initTab as any) : 'news'
  )

  const [news, setNews] = useState<any>(null)
  const [newsQuery, setNewsQuery] = useState(() => params.get('q') || '')
  const [globalData, setGlobalData] = useState<any>(null)
  const [erpIndex, setErpIndex] = useState('000300')
  const [erpData, setErpData] = useState<any>(null)
  const [market, setMarket] = useState<any>(null)
  const [conv, setConv] = useState<any>(null)
  const [convClass, setConvClass] = useState('C')
  const [gurus, setGurus] = useState<any[]>([])
  const [activeGuru, setActiveGuru] = useState('berkshire')
  const [loading, setLoading] = useState(false)

  // Fibonacci Calculator state
  const [fibHigh, setFibHigh] = useState('100')
  const [fibLow, setFibLow] = useState('60')
  const [fibDir, setFibDir] = useState<'up' | 'down'>('up')

  useEffect(() => {
    const t = params.get('tab')
    if (t && ['news', 'radar', 'macro', 'funding', 'convertible', 'options', 'gurus', 'fib'].includes(t)) setTab(t as any)
    const qp = params.get('q')
    if (qp !== null && qp !== newsQuery) setNewsQuery(qp)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params])

  const switchTab = (next: typeof tab) => {
    setTab(next)
    setParams({ tab: next }, { replace: true })
  }

  const loadNews = (force = false, qOverride?: string) => {
    setLoading(true)
    const qStr = (qOverride !== undefined ? qOverride : newsQuery).trim()
    const qs = new URLSearchParams()
    if (force) qs.set('force', '1')
    if (qStr) qs.set('q', qStr)
    const suffix = qs.toString() ? `?${qs.toString()}` : ''
    apiGet(`/api/v2/toolbox/news${suffix}`)
      .then(setNews)
      .finally(() => setLoading(false))
  }

  useEffect(() => {
    if (tab !== 'news') return
    const timer = window.setTimeout(() => {
      loadNews(false, newsQuery)
    }, newsQuery.trim() ? 220 : 0)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, newsQuery])

  useEffect(() => {
    if (tab === 'macro') {
      setLoading(true)
      Promise.all([
        apiGet('/api/v2/toolbox/global'),
        apiGet(`/api/v2/toolbox/erp?index=${erpIndex}`),
      ])
        .then(([g, e]) => {
          setGlobalData(g)
          setErpData(e)
        })
        .finally(() => setLoading(false))
    }
    if (tab === 'funding' && !market) {
      setLoading(true)
      apiGet('/api/v2/toolbox/funding').then(setMarket).finally(() => setLoading(false))
    }
    if (tab === 'convertible' && !conv) {
      setLoading(true)
      apiGet('/api/v2/toolbox/convertible').then(setConv).finally(() => setLoading(false))
    }
    if (tab === 'gurus' && gurus.length === 0) {
      setLoading(true)
      apiGet('/api/v2/toolbox/gurus')
        .then((res) => setGurus(res.gurus || []))
        .finally(() => setLoading(false))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, erpIndex])

  const erpChartOption = useMemo(() => {
    const series: any[] = erpData?.series || []
    if (!series.length) return null
    const stats = erpData?.stats
    return {
      animation: false,
      grid: { left: 48, right: 78, top: 38, bottom: 28 },
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { fontSize: 11, color: '#66758f' } },
      xAxis: { type: 'category', data: series.map((s) => s.date), axisLabel: { fontSize: 10, color: '#66758f' } },
      yAxis: { type: 'value', name: 'ERP (%)', splitLine: { lineStyle: { color: 'rgba(148,163,184,0.16)' } } },
      series: [
        {
          name: '股债性价比 ERP (%)',
          type: 'line',
          data: series.map((s) => s.erp),
          showSymbol: false,
          lineStyle: { width: 2, color: '#2563eb' },
          areaStyle: { color: 'rgba(37,99,235,0.10)' },
          markLine: stats
            ? {
                silent: true,
                symbol: 'none',
                data: [
                  { yAxis: stats.plus_1sd, name: '+1σ 偏低估', lineStyle: { color: '#d83a52', type: 'dashed' } },
                  { yAxis: stats.mean, name: '均值', lineStyle: { color: '#94a3b8', type: 'dotted' } },
                  { yAxis: stats.minus_1sd, name: '-1σ 偏高估', lineStyle: { color: '#16896a', type: 'dashed' } },
                ],
              }
            : undefined,
        },
      ],
    }
  }, [erpData])

  const marginChartOption = useMemo(() => {
    const s: any[] = market?.margin_series || []
    if (!s.length) return null
    return {
      animation: false,
      grid: { left: 56, right: 20, top: 24, bottom: 28 },
      tooltip: { trigger: 'axis' },
      xAxis: { type: 'category', data: s.map((r) => r.date), axisLabel: { fontSize: 10, color: '#66758f' } },
      yAxis: { type: 'value', scale: true, name: '亿元', splitLine: { lineStyle: { color: 'rgba(148,163,184,0.16)' } } },
      series: [
        { name: '沪深融资余额(亿)', type: 'line', data: s.map((r) => r.balance_yi), showSymbol: false, lineStyle: { width: 2, color: '#2563eb' }, areaStyle: { color: 'rgba(37,99,235,0.1)' } },
      ],
    }
  }, [market])

  const fibLevels = useMemo(() => {
    const h = parseFloat(fibHigh)
    const l = parseFloat(fibLow)
    if (!Number.isFinite(h) || !Number.isFinite(l) || h <= l) return []
    const diff = h - l
    const ratios = [
      { r: 0.236, label: '0.236 浅回撤' },
      { r: 0.382, label: '0.382 强支撑/阻力' },
      { r: 0.5, label: '0.500 中轴位' },
      { r: 0.618, label: '0.618 黄金分割' },
      { r: 0.786, label: '0.786 深回撤' },
      { r: 1.382, label: '1.382 第一扩展位' },
      { r: 1.618, label: '1.618 黄金扩展位' },
    ]
    return ratios.map((item) => ({
      ...item,
      price: fibDir === 'up' ? h - diff * item.r : l + diff * item.r,
      ext: fibDir === 'up' ? l + diff * item.r : h - diff * item.r,
    }))
  }, [fibHigh, fibLow, fibDir])

  const guruObj = gurus.find((g) => g.id === activeGuru) || gurus[0]

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">扩展工具箱</h1>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">7×24 快讯、全球资产与 ERP 估值、两融与 ETF 申赎、可转债、指数与 ETF 期权链、13F 持仓与黄金分割工具。</p>
          <p className="text-[11px] text-[var(--text-faint)] mt-0.5">更新节奏：快讯 / 期权链 / 外盘实时刷新 · 融资余额与 ETF 份额以交易所次日披露为准 · 13F 大师持仓按季度官方披露</p>
        </div>

        <div className="flex flex-wrap gap-1 p-1 rounded-xl bg-[var(--bg-muted)] border border-[var(--border-subtle)]">
          {([
            ['news', '资讯雷达', Newspaper],
            ['radar', '机构与调仓', Activity],
            ['macro', '宏观 ERP & 全球', Globe2],
            ['funding', '资金与 ETF 申赎', Scale],
            ['convertible', '可转债投机台', Coins],
            ['options', '指数期权', Layers],
            ['gurus', '13F 机构持仓', Briefcase],
            ['fib', '黄金分割计算器', Ruler],
          ] as const).map(([k, lbl, Icon]) => (
            <button
              key={k}
              onClick={() => switchTab(k)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                tab === k ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-secondary)]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {/* TAB 1B: Institution Behavior & Rebalance Impact */}
      {tab === 'radar' && <InstitutionRadarPanel mode="full" />}

      {/* TAB 4B: Index & ETF Options */}
      {tab === 'options' && <IndexOptionPanel />}

      {/* TAB 1: News */}
      {tab === 'news' && (
        <div className="card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={newsQuery}
                onChange={(e) => setNewsQuery(e.target.value)}
                placeholder="检索近 7 日快讯关键词（如 固态电池、央行、茅台）..."
                className="px-3 py-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs w-72 outline-none focus:border-[var(--accent)]"
              />
              {newsQuery.trim() && (
                <button
                  type="button"
                  onClick={() => setNewsQuery('')}
                  className="px-2.5 py-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                >
                  清空
                </button>
              )}
              <button
                onClick={() => loadNews(true)}
                disabled={loading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--accent)] text-white text-xs font-semibold"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                刷新快讯
              </button>
            </div>
            <div className="flex items-center gap-2 text-xs">
              <a href="https://www.cls.cn/telegraph" target="_blank" rel="noreferrer" className="px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] hover:text-[var(--accent)] inline-flex items-center gap-1">
                财联社 <ExternalLink className="w-3 h-3" />
              </a>
              <a href="https://kuaixun.eastmoney.com/" target="_blank" rel="noreferrer" className="px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] hover:text-[var(--accent)] inline-flex items-center gap-1">
                东财快讯 <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          </div>

          {news?.note && <div className="p-2.5 rounded-lg bg-[var(--signal-soft)] text-xs text-signal">{news.note}</div>}

          <div className="divide-y divide-[var(--border-subtle)]">
            {(news?.items || [])
              .map((it: any) => (
                <div key={it.id} className="py-3 hover:bg-[var(--bg-subtle)] px-2 -mx-2 rounded-lg transition-colors flex items-start justify-between gap-3">
                  <a href={it.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1">
                    <div className="text-[11px] font-mono text-[var(--text-faint)]">{it.time}</div>
                    <div className="text-sm font-medium text-[var(--text-primary)] hover:text-[var(--accent)] mt-0.5">{it.title}</div>
                    {it.summary && <div className="text-xs text-[var(--text-muted)] mt-1 line-clamp-2">{it.summary}</div>}
                  </a>
                  <Link
                    to={`/market?tab=mining&news_id=${encodeURIComponent(it.id || '')}&title=${encodeURIComponent(it.title || '')}&time=${encodeURIComponent(it.time || '')}`}
                    className="shrink-0 mt-1 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg badge-accent text-xs font-semibold hover:bg-[var(--accent)] hover:text-white transition-colors"
                  >
                    <Zap className="w-3.5 h-3.5" /> 一键挖掘
                  </Link>
                </div>
              ))}
            {!loading && (!news?.items || news.items.length === 0) && (
              <div className="py-10 text-center text-xs text-[var(--text-muted)]">当前离线环境未能直连快讯接口，线上环境会自动定时保底缓存。</div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Macro ERP & Global Assets */}
      {tab === 'macro' && (
        <div className="space-y-4">
          <div className="card p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-bold text-base">全球核心资产实时报价（腾讯 + 新浪 + 东财三源兜底）</h2>
                <p className="text-xs text-[var(--text-muted)]">
                  有效通道 {globalData?.live_count ?? 0}/{globalData?.total ?? 9}
                  {globalData?.copper_gold_ratio ? ` · 铜金比 ${fmtNum(globalData.copper_gold_ratio, 3)}` : ''}
                </p>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 tabular-nums">
              {(globalData?.items || []).map((it: any) => (
                <div key={it.key} className="p-3 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                  <div className="text-[11px] text-[var(--text-muted)] flex justify-between">
                    <span>{it.name}</span>
                    {it.stale && <span className="text-signal">缓存</span>}
                  </div>
                  <div className="text-base font-bold mt-1">{fmtNum(it.price, it.unit === 'fx' ? 4 : 2)}</div>
                  <div className={`text-xs font-semibold mt-0.5 ${pctColorClass(it.pct)}`}>{fmtPct(it.pct)}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="card p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-bold text-base">A 股 ERP 股债性价比模型（1/PE − 10年期国债收益率）</h2>
                <p className="text-xs text-[var(--text-muted)]">
                  {erpData?.latest
                    ? `最新 ${erpData.latest.date} · PE-TTM ${fmtNum(erpData.latest.pe, 2)} · 10Y国债 ${fmtNum(erpData.latest.bond, 2)}% · ERP ${fmtNum(erpData.latest.erp, 2)}%（近10年 ${fmtNum(erpData.stats?.percentile, 1)}% 分位）`
                    : erpData?.note || '加载中…'}
                </p>
              </div>
              <select
                value={erpIndex}
                onChange={(e) => setErpIndex(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-medium"
              >
                <option value="000300">沪深 300</option>
                <option value="000905">中证 500</option>
                <option value="000852">中证 1000</option>
                <option value="000016">上证 50</option>
              </select>
            </div>
            {erpChartOption ? <EChart option={erpChartOption} height={340} /> : <div className="py-12 text-center text-xs text-[var(--text-muted)]">{erpData?.note || '暂未获取到 ERP 序列'}</div>}
          </div>
        </div>
      )}

      {/* TAB 3: Funding & ETF Flows */}
      {tab === 'funding' && (
        <div className="space-y-4">
          <div className="card p-5 space-y-3">
            <h2 className="font-bold text-base">沪深两市融资余额趋势</h2>
            {marginChartOption ? <EChart option={marginChartOption} height={280} /> : <div className="py-10 text-center text-xs text-[var(--text-muted)]">暂无融资历史数据</div>}
          </div>

          <div className="card p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-bold text-base">核心宽基 ETF 份额净申赎估算（{market?.etf_flows?.date || '—'}）</h2>
                <p className="text-xs text-[var(--text-muted)]">{market?.etf_flows?.note}</p>
              </div>
              <div className="text-right tabular-nums">
                <div className="text-[11px] text-[var(--text-muted)]">已核对合计净申赎</div>
                <div className={`text-lg font-bold ${pctColorClass(market?.etf_flows?.net_flow_yi)}`}>
                  {fmtYi(market?.etf_flows?.net_flow_yi)}
                </div>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                    <th className="py-2">代码</th>
                    <th className="py-2">ETF 名称</th>
                    <th className="py-2">分组</th>
                    <th className="py-2 text-right">估算净申赎(亿)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {(market?.etf_flows?.items || []).map((r: any) => (
                    <tr key={r.code} onClick={() => openStock(r.code)} className="hover:bg-[var(--bg-subtle)] cursor-pointer">
                      <td className="py-2 font-mono">{r.code}</td>
                      <td className="py-2 font-semibold">{r.name}</td>
                      <td className="py-2 text-[var(--text-muted)]">{r.group || '—'}</td>
                      <td className={`py-2 text-right font-semibold ${pctColorClass(r.flow_yi)}`}>{fmtNum(r.flow_yi, 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Convertible Bonds */}
      {tab === 'convertible' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
            <div className="card p-3.5">
              <div className="text-xs text-[var(--text-muted)]">转债涨跌家数</div>
              <div className="text-lg font-bold mt-1">
                <span className="text-up">{fmtInt(conv?.market?.up)}</span> / <span className="text-down">{fmtInt(conv?.market?.down)}</span>
              </div>
            </div>
            <div className="card p-3.5">
              <div className="text-xs text-[var(--text-muted)]">中位涨跌幅</div>
              <div className={`text-lg font-bold mt-1 ${pctColorClass(conv?.market?.median_pct)}`}>{fmtPct(conv?.market?.median_pct)}</div>
            </div>
            <div className="card p-3.5">
              <div className="text-xs text-[var(--text-muted)]">平均双低值</div>
              <div className="text-lg font-bold mt-1">{fmtNum(conv?.market?.avg_double_low, 2)}</div>
            </div>
            <div className="card p-3.5">
              <div className="text-xs text-[var(--text-muted)]">平均转股溢价率</div>
              <div className="text-lg font-bold mt-1">{fmtPct(conv?.market?.avg_premium, 2, false)}</div>
            </div>
          </div>

          <div className="card p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-bold text-base">可转债收盘股债联动分类（{conv?.date || '—'}）</h2>
              <div className="flex gap-1 p-1 rounded-lg bg-[var(--bg-muted)]">
                {[['C', 'C 股债同向'], ['A', 'A 债强于股'], ['B', 'B 股强于债'], ['N', 'N 其余']].map(([k, lbl]) => (
                  <button
                    key={k}
                    onClick={() => setConvClass(k)}
                    className={`px-2.5 py-1 rounded-md text-xs font-semibold ${convClass === k ? 'bg-[var(--bg-surface)] text-[var(--accent)]' : 'text-[var(--text-muted)]'}`}
                  >
                    {lbl} ({conv?.classes?.[k]?.length || 0})
                  </button>
                ))}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs tabular-nums">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                    <th className="py-2">转债</th>
                    <th className="py-2">正股</th>
                    <th className="py-2 text-right">转债价</th>
                    <th className="py-2 text-right">转债涨跌</th>
                    <th className="py-2 text-right">正股涨跌</th>
                    <th className="py-2 text-right">溢价率</th>
                    <th className="py-2 text-right">双低值</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {(conv?.classes?.[convClass] || []).slice(0, 50).map((r: any) => (
                    <tr key={r.code} onClick={() => r.code && openStock(r.code)} className="hover:bg-[var(--bg-subtle)] cursor-pointer">
                      <td className="py-2 font-semibold text-[var(--text-primary)] hover:text-[var(--accent)]">
                        {r.name} <span className="font-mono text-[10px] text-[var(--text-muted)]">{r.code}</span>
                      </td>
                      <td className="py-2 text-[var(--text-secondary)]">
                        {r.stock_code ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              openStock(r.stock_code)
                            }}
                            className="hover:text-[var(--accent)] hover:underline text-left"
                            title="点击查看正股走势"
                          >
                            {r.stock_name || r.stock_code}
                          </button>
                        ) : (
                          r.stock_name || '—'
                        )}
                      </td>
                      <td className="py-2 text-right">{fmtNum(r.price, 2)}</td>
                      <td className={`py-2 text-right font-semibold ${pctColorClass(r.pct_chg)}`}>{fmtPct(r.pct_chg)}</td>
                      <td className={`py-2 text-right ${pctColorClass(r.stock_pct)}`}>{fmtPct(r.stock_pct)}</td>
                      <td className="py-2 text-right">{fmtPct(r.premium_pct, 2, false)}</td>
                      <td className="py-2 text-right font-semibold">{fmtNum(r.double_low, 2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: 13F Guru Holdings */}
      {tab === 'gurus' && (
        <div className="space-y-4">
          <div className="flex flex-wrap gap-2">
            {gurus.map((g) => (
              <button
                key={g.id}
                onClick={() => setActiveGuru(g.id)}
                className={`px-3 py-2 rounded-xl text-xs font-semibold border ${
                  activeGuru === g.id
                    ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                    : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)]'
                }`}
              >
                {g.name}
              </button>
            ))}
          </div>
          {guruObj && (
            <div className="card p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-bold text-base">{guruObj.name} · {guruObj.company}</h2>
                  <p className="text-xs text-[var(--text-muted)]">{guruObj.style}</p>
                </div>
                <a href={guruObj.source_url} target="_blank" rel="noreferrer" className="text-xs text-[var(--accent)] hover:underline inline-flex items-center gap-1">
                  Dataroma 原始披露 <ExternalLink className="w-3 h-3" />
                </a>
              </div>
              {guruObj.holdings?.length > 0 ? (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs tabular-nums">
                    <thead>
                      <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                        {Object.keys(guruObj.holdings[0]).slice(0, 6).map((k) => (
                          <th key={k} className="py-2 pr-3">{k}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {guruObj.holdings.map((row: any, i: number) => (
                        <tr key={i} className="hover:bg-[var(--bg-subtle)]">
                          {Object.values(row).slice(0, 6).map((v: any, j: number) => (
                            <td key={j} className="py-2 pr-3">{typeof v === 'number' ? fmtNum(v, 2) : String(v ?? '—')}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="py-8 text-center text-xs text-[var(--text-muted)]">暂无本地 13F 持仓缓存文件。</div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 6: Fibonacci Calculator */}
      {tab === 'fib' && (
        <div className="card p-5 max-w-2xl space-y-4">
          <div>
            <h2 className="font-bold text-base">黄金分割支撑与目标参考位计算器</h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">输入一段明显趋势的波段高点与低点，即时计算回撤支撑位与扩展参考位。</p>
          </div>
          <div className="grid sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">波段高点</label>
              <input value={fibHigh} onChange={(e) => setFibHigh(e.target.value)} type="number" step="0.01" className="w-full px-3 py-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm tabular-nums" />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">波段低点</label>
              <input value={fibLow} onChange={(e) => setFibLow(e.target.value)} type="number" step="0.01" className="w-full px-3 py-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] text-sm tabular-nums" />
            </div>
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">波段方向</label>
              <div className="flex gap-1 p-1 rounded-xl bg-[var(--bg-muted)]">
                <button onClick={() => setFibDir('up')} className={`flex-1 py-1.5 rounded-lg text-xs font-semibold ${fibDir === 'up' ? 'bg-[var(--bg-surface)] text-up' : 'text-[var(--text-muted)]'}`}>上涨回撤</button>
                <button onClick={() => setFibDir('down')} className={`flex-1 py-1.5 rounded-lg text-xs font-semibold ${fibDir === 'down' ? 'bg-[var(--bg-surface)] text-down' : 'text-[var(--text-muted)]'}`}>下跌反弹</button>
              </div>
            </div>
          </div>
          <div className="grid sm:grid-cols-2 gap-2 tabular-nums">
            {fibLevels.map((lv) => (
              <div key={lv.r} className="p-3 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] flex items-center justify-between text-xs">
                <span className="font-medium text-[var(--text-secondary)]">{lv.label}</span>
                <span className="text-sm font-bold text-[var(--accent)]">{fmtNum(lv.r > 1 ? lv.ext : lv.price, 2)}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
