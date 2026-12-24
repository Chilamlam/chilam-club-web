import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Flame, Layers, Radar, GitCompareArrows, ChevronDown, ChevronRight, Star, Zap, Newspaper, X, ArrowLeftRight, Filter } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet } from '../lib/api'
import { fmtInt, fmtNum, fmtPct, fmtYi, pctColorClass, toneClass } from '../lib/format'
import { EChart } from '../components/EChart'
import { CatalystWorkbench } from '../components/CatalystWorkbench'
import { StockNewsModal } from '../components/StockNewsModal'
import { SectorMoneyFlowPanel } from '../components/SectorMoneyFlowPanel'
import { useAutoRefresh } from '../lib/useAutoRefresh'
import { matchesQuery } from '../lib/pinyinMatch'

export function MarketThemesPage() {
  const [params, setParams] = useSearchParams()
  const navigate = useNavigate()
  const initialTab = (params.get('tab') as any) || 'mining'
  const [tab, setTab] = useState<'mining' | 'moneyflow' | 'sentiment' | 'themes' | 'industry' | 'cross'>(
    ['mining', 'moneyflow', 'sentiment', 'themes', 'industry', 'cross'].includes(initialTab) ? initialTab : 'mining'
  )
  const { openStock, isWatched, toggleWatchlist } = useApp()

  const [market, setMarket] = useState<any>(null)
  const [themes, setThemes] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [expandedTheme, setExpandedTheme] = useState<string | null>(null)
  const [indSearch, setIndSearch] = useState('')
  const [onlyHit, setOnlyHit] = useState(false)

  // SW L2 Industry Constituent Drilldown state
  const [drillCode, setDrillCode] = useState<string | null>(null)
  const [drillData, setDrillData] = useState<any>(null)
  const [drillLoading, setDrillLoading] = useState(false)
  const [drillSort, setDrillSort] = useState<'default' | 'pct' | 'r10' | 'r20' | 'rps'>('default')
  const [newsModalStock, setNewsModalStock] = useState<{ code: string; name: string } | null>(null)

  // Concept Constituent Drilldown state (for 10d rotation concepts & hot themes!)
  const [conceptDrillKey, setConceptDrillKey] = useState<string | null>(null)
  const [conceptDrillLabel, setConceptDrillLabel] = useState<string>('')
  const [conceptDrillData, setConceptDrillData] = useState<any>(null)
  const [conceptDrillLoading, setConceptDrillLoading] = useState(false)
  const [conceptDrillSort, setConceptDrillSort] = useState<'default' | 'pct' | 'r10' | 'r20' | 'rps'>('default')

  const openIndustryDrill = (code: string) => {
    if (!code) return
    setDrillCode(code)
    setDrillLoading(true)
    setDrillSort('default')
    apiGet(`/api/v2/themes/industry/${encodeURIComponent(code)}/stocks`)
      .then(setDrillData)
      .catch(() => setDrillData(null))
      .finally(() => setDrillLoading(false))
  }

  const openConceptDrill = (key: string, label?: string) => {
    if (!key) return
    setConceptDrillKey(key)
    setConceptDrillLabel(label || '')
    setConceptDrillData(null)
    setConceptDrillLoading(true)
    setConceptDrillSort('default')
    apiGet(`/api/v2/themes/concept/${encodeURIComponent(key)}/stocks`)
      .then(setConceptDrillData)
      .catch(() => setConceptDrillData(null))
      .finally(() => setConceptDrillLoading(false))
  }

  const sortedConceptStocks = useMemo(() => {
    const list: any[] = [...(conceptDrillData?.stocks || [])]
    if (conceptDrillSort === 'pct') list.sort((a, b) => (b.pct_chg ?? -999) - (a.pct_chg ?? -999))
    else if (conceptDrillSort === 'r10') list.sort((a, b) => (b.ret_10d ?? -999) - (a.ret_10d ?? -999))
    else if (conceptDrillSort === 'r20') list.sort((a, b) => (b.ret_20d ?? -999) - (a.ret_20d ?? -999))
    else if (conceptDrillSort === 'rps') list.sort((a, b) => (b.rps50 ?? -1) - (a.rps50 ?? -1))
    return list
  }, [conceptDrillData, conceptDrillSort])

  // Concept intersection state (via /api/qp/concept_cross/*)
  const [crossOptions, setCrossOptions] = useState<any[]>([])
  const [crossQuery, setCrossQuery] = useState('')
  const [selectedConcepts, setSelectedConcepts] = useState<string[]>([])
  const [crossMembers, setCrossMembers] = useState<any[]>([])
  const [crossMsg, setCrossMsg] = useState('')

  useEffect(() => {
    const t = params.get('tab')
    if (t && ['mining', 'moneyflow', 'sentiment', 'themes', 'industry', 'cross'].includes(t)) {
      setTab(t as any)
    }
    const cParam = params.get('concept')
    if (cParam && cParam !== conceptDrillKey) {
      openConceptDrill(cParam)
    }
    const dParam = params.get('drill')
    if (dParam && dParam !== drillCode) {
      openIndustryDrill(dParam)
    }
  }, [params])

  const loadMarketAndThemes = (silent = false) => {
    if (!silent) setLoading(true)
    return Promise.all([apiGet('/api/v2/market'), apiGet('/api/v2/themes')])
      .then(([m, th]) => {
        setMarket(m)
        setThemes(th)
        if (!silent) {
          const firstGroup = th?.limit_themes?.groups?.[0]?.theme
          if (firstGroup) setExpandedTheme(firstGroup)
        }
      })
      .finally(() => {
        if (!silent) setLoading(false)
      })
  }

  const needsMarketThemes = tab === 'sentiment' || tab === 'themes' || tab === 'industry'

  useEffect(() => {
    if (!needsMarketThemes) {
      setLoading(false)
      return
    }
    if (!market || !themes) {
      loadMarketAndThemes(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [needsMarketThemes])

  const isMarketLive = market?.session?.mode === 'intraday' || market?.session?.mode === 'auction'
  useAutoRefresh(() => loadMarketAndThemes(true), 30_000, isMarketLive && needsMarketThemes)

  useEffect(() => {
    if (tab !== 'cross' || crossOptions.length > 0) return
    apiGet('/api/qp/concept_cross/options')
      .then((res) => {
        const list = res?.data?.concepts || res?.data?.data_list || res?.data || []
        if (Array.isArray(list)) setCrossOptions(list)
        else setCrossMsg('概念交集目录依赖 Tushare 研究缓存，当前离线环境暂展示本地主线概念。')
      })
      .catch(() => setCrossMsg('概念交集接口暂未就绪，上线生产后自动读取研究缓存。'))
  }, [tab, crossOptions.length])

  useEffect(() => {
    if (tab !== 'cross' || selectedConcepts.length === 0) {
      setCrossMembers([])
      return
    }
    apiGet(`/api/qp/concept_cross/members?concepts=${encodeURIComponent(selectedConcepts.join(','))}`)
      .then((res) => {
        const rows = res?.data?.members || res?.data?.data_list || []
        setCrossMembers(Array.isArray(rows) ? rows : [])
      })
      .catch(() => setCrossMembers([]))
  }, [tab, selectedConcepts])

  const switchTab = (next: typeof tab) => {
    setTab(next)
    setParams({ tab: next }, { replace: true })
  }

  const breadthOption = useMemo(() => {
    const s: any[] = market?.sentiment_series || []
    if (!s.length) return null
    return {
      animation: false,
      grid: { left: 46, right: 48, top: 52, bottom: 28 },
      tooltip: { trigger: 'axis' },
      legend: { top: 0, itemWidth: 12, itemHeight: 8, textStyle: { fontSize: 10, color: '#66758f' } },
      xAxis: { type: 'category', data: s.map((r) => r.date), axisLabel: { fontSize: 10, color: '#66758f' } },
      yAxis: [
        { type: 'value', name: '家数', nameGap: 10, splitLine: { lineStyle: { color: 'rgba(148,163,184,0.16)' } }, axisLabel: { fontSize: 10, color: '#66758f' } },
        { type: 'value', name: '亿', nameGap: 10, splitLine: { show: false }, axisLabel: { fontSize: 10, color: '#66758f' } },
      ],
      series: [
        { name: '全市场成交(亿)', type: 'bar', yAxisIndex: 1, data: s.map((r) => r.amount_yi), itemStyle: { color: 'rgba(37, 99, 235, 0.16)', borderRadius: [3, 3, 0, 0] } },
        { name: '上涨家数', type: 'line', data: s.map((r) => r.up), showSymbol: false, lineStyle: { width: 1.5, color: '#d83a52' } },
        { name: '上涨5日均值', type: 'line', data: s.map((r) => r.up_ma5), showSymbol: false, lineStyle: { width: 2.5, color: '#d97706' } },
      ],
    }
  }, [market])

  const styleOption = useMemo(() => {
    const s: any[] = market?.style_series || []
    if (!s.length) return null
    return {
      animation: false,
      grid: { left: 48, right: 16, top: 32, bottom: 26 },
      tooltip: { trigger: 'axis' },
      legend: { top: 0, textStyle: { fontSize: 11, color: '#66758f' } },
      xAxis: { type: 'category', data: s.map((r) => r.date), axisLabel: { fontSize: 10, color: '#66758f' } },
      yAxis: { type: 'value', splitLine: { lineStyle: { color: 'rgba(148,163,184,0.16)' } }, axisLabel: { fontSize: 10, color: '#66758f' } },
      series: [
        { name: '中证1000 vs 中证500 剪刀差', type: 'line', data: s.map((r) => r.spread), showSymbol: false, areaStyle: { color: 'rgba(37,99,235,0.12)' }, lineStyle: { width: 2, color: '#2563eb' } },
      ],
    }
  }, [market])

  const industryScatterOption = useMemo(() => {
    const sig = themes?.industry_signal
    const rows: any[] = sig?.rows || []
    if (!rows.length) return null
    const mvMax = sig?.thresholds?.mv_pct_max ?? 30
    const amtMin = sig?.thresholds?.amt_pct_min ?? 80
    const hits = rows.filter((r) => r.is_hit && r.mv_pct !== null && r.amt_pct !== null)
    const normal = rows.filter((r) => !r.is_hit && r.mv_pct !== null && r.amt_pct !== null)
    return {
      animation: false,
      grid: { left: 66, right: 24, top: 38, bottom: 46 },
      tooltip: {
        formatter: (p: any) => {
          const d = p.data?.meta
          if (!d) return ''
          return `<b>${d.name}</b> (${d.l1_name})<br/>市值占比分位：${fmtNum(d.mv_pct, 1)}%<br/>成交热度分位：${fmtNum(d.amt_pct, 1)}%<br/>当日涨跌：${fmtPct(d.pct_chg)}<br/>成交额：${fmtYi(d.amount_yi)}`
        },
      },
      legend: { top: 0, textStyle: { fontSize: 11, color: '#66758f' } },
      xAxis: { name: '市值占比 250 日分位 (%)', nameLocation: 'middle', nameGap: 28, min: 0, max: 100, splitLine: { lineStyle: { color: 'rgba(148,163,184,0.15)' } } },
      yAxis: { name: '成交热度 20 日分位 (%)', nameLocation: 'middle', nameGap: 44, min: 0, max: 100, splitLine: { lineStyle: { color: 'rgba(148,163,184,0.15)' } } },
      series: [
        {
          name: '其余申万二级行业',
          type: 'scatter',
          symbolSize: 8,
          itemStyle: { color: 'rgba(148, 163, 184, 0.55)' },
          data: normal.map((r) => ({ value: [r.mv_pct, r.amt_pct], meta: r })),
        },
        {
          name: '低位高热命中',
          type: 'scatter',
          symbolSize: 13,
          itemStyle: { color: '#d97706', borderColor: '#92400e', borderWidth: 1.5 },
          emphasis: { label: { show: true, position: 'top', formatter: (p: any) => p.data.meta.name, fontSize: 11, color: '#b45309', fontWeight: 700 } },
          data: hits.map((r) => ({ value: [r.mv_pct, r.amt_pct], meta: r })),
          markArea: {
            silent: true,
            itemStyle: { color: 'rgba(217, 119, 6, 0.08)', borderColor: '#d97706', borderType: 'dashed', borderWidth: 1 },
            data: [[{ xAxis: 0, yAxis: amtMin }, { xAxis: mvMax, yAxis: 100 }]],
          },
        },
      ],
    }
  }, [themes])

  const filteredIndustries = useMemo(() => {
    const rows: any[] = themes?.industry_signal?.rows || []
    return rows
      .filter((r) => (!onlyHit || r.is_hit) && (!indSearch.trim() || matchesQuery(indSearch, r.name, r.l1_name)))
      .sort((a, b) => Number(b.is_hit) - Number(a.is_hit) || (b.amt_pct ?? -1) - (a.amt_pct ?? -1))
  }, [themes, onlyHit, indSearch])

  const sortedDrillStocks = useMemo(() => {
    const list: any[] = [...(drillData?.stocks || [])]
    if (drillSort === 'pct') list.sort((a, b) => (b.pct_chg ?? -999) - (a.pct_chg ?? -999))
    else if (drillSort === 'r10') list.sort((a, b) => (b.ret_10d ?? -999) - (a.ret_10d ?? -999))
    else if (drillSort === 'r20') list.sort((a, b) => (b.ret_20d ?? -999) - (a.ret_20d ?? -999))
    else if (drillSort === 'rps') list.sort((a, b) => (b.rps50 ?? -1) - (a.rps50 ?? -1))
    return list
  }, [drillData, drillSort])

  const derived = market?.derived || {}
  const rot = themes?.rotation || {}
  const lt = themes?.limit_themes || {}
  const isig = themes?.industry_signal || {}

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">盘面与主线</h1>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">整合催化挖掘、每日及历史板块资金流向、市场情绪、主线轮动与涨停归因、申万行业低位高热信号与概念交集。</p>
          <p className="text-[11px] text-[var(--text-faint)] mt-0.5">更新节奏：板块资金流与盘面广度盘中 30s 实时 · 情绪周期 / 10 日轮动 / 申万行业信号交易日 18:37 起收盘更新 · 涨停归因次晨 07:17 补校</p>
        </div>

        <div className="flex flex-wrap gap-1 p-1 rounded-xl bg-[var(--bg-muted)] border border-[var(--border-subtle)]">
          {([
            ['mining', '⚡ 催化挖掘台', Zap],
            ['moneyflow', '板块资金流向', ArrowLeftRight],
            ['sentiment', '情绪与量能', Flame],
            ['themes', '主线题材', Layers],
            ['industry', '行业低位信号', Radar],
            ['cross', '概念交集', GitCompareArrows],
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

      {tab === 'mining' && (
        <CatalystWorkbench
          industryRows={isig.rows || []}
          thresholds={isig.thresholds || { mv_pct_max: 30, amt_pct_min: 80 }}
          onSelectIndustry={(code) => {
            switchTab('industry')
            openIndustryDrill(code)
          }}
          onSelectConcept={(conceptKey) => {
            switchTab('themes')
            openConceptDrill(conceptKey)
          }}
        />
      )}

      {tab === 'moneyflow' && (
        <div className="space-y-4">
          <SectorMoneyFlowPanel
            onSelectBoard={(bkCode, boardName) => {
              openConceptDrill(bkCode, boardName)
            }}
          />
          {conceptDrillKey && (
            <div
              className="fixed inset-0 z-[105] bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4"
              onClick={() => {
                setConceptDrillKey(null)
                setConceptDrillLabel('')
                setConceptDrillData(null)
              }}
            >
              <div
                className="w-full max-w-4xl max-h-[82vh] overflow-y-auto card p-5 space-y-3 border-2 border-[var(--accent)]/40"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="font-bold text-base">
                        {conceptDrillLabel || conceptDrillData?.concept?.name || conceptDrillKey} · 板块成分股
                      </h3>
                      {conceptDrillData?.concept?.code && (
                        <span className="text-xs font-mono px-2 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-muted)]">
                          {conceptDrillData.concept.code}
                        </span>
                      )}
                      {conceptDrillData?.count !== undefined && (
                        <span className="text-xs px-2 py-0.5 rounded-full badge-accent font-semibold">
                          共 {conceptDrillData.count} 只
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[var(--text-muted)] mt-0.5">
                      来源：{conceptDrillData?.source || '加载中...'} · 点击个股看 K 线与 AI 扩散，点右侧看近 7 日消息。
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {([
                      ['default', '综合强度'],
                      ['pct', '今日涨跌'],
                      ['r10', '近10日'],
                      ['r20', '近20日'],
                      ['rps', 'RPS50'],
                    ] as const).map(([sk, lbl]) => (
                      <button
                        key={sk}
                        onClick={() => setConceptDrillSort(sk)}
                        className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                          conceptDrillSort === sk
                            ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                            : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--accent)]'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                    <button
                      onClick={() => {
                        setConceptDrillKey(null)
                        setConceptDrillData(null)
                      }}
                      className="p-1.5 rounded-lg hover:bg-[var(--bg-muted)] text-[var(--text-muted)]"
                      title="关闭"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {conceptDrillLoading ? (
                  <div className="py-10 text-center text-xs text-[var(--text-muted)]">正在加载板块成分股与最新行情…</div>
                ) : sortedConceptStocks.length === 0 ? (
                  <div className="py-10 text-center text-xs text-[var(--text-muted)]">暂未匹配到该板块的官方成分股明细。</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs tabular-nums">
                      <thead>
                        <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                          <th className="py-2 pr-2">股票</th>
                          <th className="py-2 pr-2 text-right">现价</th>
                          <th className="py-2 pr-2 text-right">今日涨跌</th>
                          <th className="py-2 pr-2 text-right">近10日</th>
                          <th className="py-2 pr-2 text-right">近20日</th>
                          <th className="py-2 pr-2 text-right">RPS50</th>
                          <th className="py-2 text-right">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border-subtle)]">
                        {sortedConceptStocks.slice(0, 60).map((s: any) => (
                          <tr
                            key={s.code}
                            onClick={() => openStock(s.code)}
                            className="hover:bg-[var(--bg-subtle)] cursor-pointer"
                          >
                            <td className="py-2 pr-2">
                              <span className="font-semibold text-[var(--text-primary)]">{s.name}</span>
                              <span className="ml-1.5 font-mono text-[10px] text-[var(--text-faint)]">{s.code}</span>
                            </td>
                            <td className="py-2 pr-2 text-right">{fmtNum(s.close)}</td>
                            <td className={`py-2 pr-2 text-right font-semibold ${pctColorClass(s.pct_chg)}`}>{fmtPct(s.pct_chg)}</td>
                            <td className={`py-2 pr-2 text-right ${pctColorClass(s.ret_10d)}`}>{fmtPct(s.ret_10d)}</td>
                            <td className={`py-2 pr-2 text-right ${pctColorClass(s.ret_20d)}`}>{fmtPct(s.ret_20d)}</td>
                            <td className="py-2 pr-2 text-right">{s.rps50 != null ? fmtNum(s.rps50, 1) : '—'}</td>
                            <td className="py-2 text-right whitespace-nowrap space-x-1">
                              <button
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setNewsModalStock({ code: s.code, name: s.name })
                                }}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--bg-muted)] hover:text-[var(--accent)]"
                                title="近7日公告与快讯"
                              >
                                <Newspaper className="w-3 h-3" /> 消息
                              </button>
                              <button
                                onClick={(e) => {
                                  e.stopPropagation()
                                  toggleWatchlist(s.code)
                                }}
                                className={`inline-flex items-center px-1.5 py-0.5 rounded ${
                                  isWatched(s.code) ? 'text-amber-500' : 'text-[var(--text-muted)]'
                                }`}
                                title="自选"
                              >
                                <Star className={`w-3.5 h-3.5 ${isWatched(s.code) ? 'fill-amber-500' : ''}`} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {loading && tab !== 'mining' && tab !== 'moneyflow' && <div className="h-64 card animate-pulse" />}

      {/* TAB 1: Sentiment & Volume */}
      {!loading && tab === 'sentiment' && (() => {
        const rt = market?.relay_temperature?.status === 'ok'
          ? market.relay_temperature
          : derived?.relay_temperature?.status === 'ok'
            ? derived.relay_temperature
            : null
        const hr = rt?.components?.high_relay
        const lc = rt?.components?.loss_control
        const dv = rt?.components?.divergence
        const bh = rt?.components?.broken_high
        const promoRates = derived?.promotion?.rates || {}
        const promoKeys = Object.keys(promoRates)
        const rtToneColor =
          rt?.tone === 'hot' || rt?.tone === 'up'
            ? 'text-up'
            : rt?.tone === 'down'
              ? 'text-down'
              : 'text-signal'
        return (
        <div className="space-y-4">
          {/* 4-Dimension Short-Term Relay Temperature Breakdown */}
          {rt ? (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3.5 tabular-nums">
                <div className="card p-4 border-l-4 border-l-[var(--accent)]">
                  <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                    <span>四维短线接力温度</span>
                    <span className="px-1.5 py-0.5 rounded bg-[var(--bg-muted)] text-[11px] font-semibold">
                      {rt.is_live ? '盘中实时' : `收盘 ${rt.date || ''}`}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-baseline gap-2">
                    <span className={`text-2xl font-bold ${rtToneColor}`}>{rt.score}℃</span>
                    <span className={`text-xs px-2 py-0.5 rounded font-bold ${toneClass(rt.tone)}`}>{rt.label}</span>
                  </div>
                  {rt.cap_reason && (
                    <div className="mt-1.5 text-[11px] text-down font-semibold">⚠ {rt.cap_reason}</div>
                  )}
                  <div className="text-xs text-[var(--text-muted)] mt-1.5 leading-relaxed">{rt.summary}</div>
                </div>

                <div className="card p-4">
                  <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                    <span>① 高标换手接力</span>
                    <span className="font-semibold">权重 {hr?.weight ?? 35}% · {hr?.score ?? '—'}分</span>
                  </div>
                  <div className="mt-1.5 flex items-baseline gap-2">
                    <span className="text-xl font-bold">
                      {hr?.turnover_promoted ?? 0} / {hr?.turnover_pool ?? 0}
                    </span>
                    <span className="text-xs text-[var(--text-muted)]">
                      换手晋级{hr?.turnover_promo_rate != null ? ` (${hr.turnover_promo_rate}%)` : ''}
                    </span>
                  </div>
                  <div className="mt-2 text-xs text-[var(--text-muted)] space-y-0.5">
                    <div>
                      昨连板日内承接：<strong className={pctColorClass(hr?.multi_intraday_med)}>{fmtPct(hr?.multi_intraday_med)}</strong>
                      <span className="ml-1.5">（收盘中位 {fmtPct(hr?.multi_pct_med)}）</span>
                    </div>
                    <div>
                      {hr?.high_tier_label || '≥3板'} 晋级 {hr?.high_tier_promoted ?? 0}/{hr?.high_tier_total ?? 0}
                      {hr?.one_word_promoted ? ` · 含一字板 ${hr.one_word_promoted} 只（已剔除换手分母）` : ' · 无缩量一字干扰'}
                    </div>
                  </div>
                </div>

                <div className="card p-4">
                  <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                    <span>② 核按钮 / 大面控制</span>
                    <span className="font-semibold">权重 {lc?.weight ?? 30}% · {lc?.score ?? '—'}分</span>
                  </div>
                  <div className="mt-1.5 flex items-baseline gap-2">
                    <span className={`text-xl font-bold ${(lc?.all_big_loss_rate ?? 0) >= 25 ? 'text-down' : 'text-[var(--text-primary)]'}`}>
                      {lc?.all_big_loss_rate ?? 0}%
                    </span>
                    <span className="text-xs text-[var(--text-muted)]">
                      昨涨停大面率 ({lc?.all_big_loss ?? 0}/{lc?.all_total ?? 0})
                    </span>
                  </div>
                  <div className="mt-2 text-xs text-[var(--text-muted)] space-y-0.5">
                    <div>
                      昨连板大面率：<strong className={(lc?.multi_big_loss_rate ?? 0) >= 25 ? 'text-down' : 'text-[var(--text-primary)]'}>{lc?.multi_big_loss_rate ?? 0}%</strong>
                      <span className="ml-1.5">· 首板大面 {lc?.first_big_loss_rate ?? 0}%</span>
                    </div>
                    <div>跌停 {lc?.limit_down ?? 0} 只 · 冲高回落/炸板大面 {lc?.broken ?? 0} 只</div>
                  </div>
                </div>

                <div className="card p-4">
                  <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                    <span>③ 昨涨停今日分化</span>
                    <span className="font-semibold">权重 {dv?.weight ?? 25}% · {dv?.score ?? '—'}分</span>
                  </div>
                  <div className="mt-1.5 flex items-baseline gap-2">
                    <span className="text-xl font-bold text-up">{dv?.all_red_rate ?? 0}%</span>
                    <span className="text-xs text-[var(--text-muted)]">红盘率 · 日内收阳 {dv?.all_intraday_win_rate ?? 0}%</span>
                  </div>
                  <div className="mt-2 text-xs text-[var(--text-muted)] space-y-0.5">
                    <div>
                      分化度：<strong>{dv?.div_label || '—'}</strong>（P75-P25 = {dv?.iqr_pct ?? 0}%，区间 {fmtPct(dv?.p25, 1)} ~ {fmtPct(dv?.p75, 1)}）
                    </div>
                    <div>
                      ④ 断板高标次日：
                      {bh?.count ? (
                        <strong className={pctColorClass(bh.median_pct)}>
                          {fmtPct(bh.median_pct)}（{bh.count}只，权{bh.weight}%）
                        </strong>
                      ) : (
                        <span>无样本（权重按比例分摊）</span>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              {/* Auxiliary Full Ladder Promotion Funnel + Market Breadth */}
              <div className="card px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs tabular-nums">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-[var(--text-secondary)]">各高度晋级漏斗（辅助参考）：</span>
                  {promoKeys.length > 0 ? promoKeys.map((k) => {
                    const item = promoRates[k]
                    const is12 = k === '1进2'
                    return (
                      <span
                        key={k}
                        className={`px-2 py-0.5 rounded-md border ${
                          is12
                            ? 'bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--text-muted)]'
                            : 'bg-[var(--accent-soft)] border-[var(--accent)]/25 text-[var(--accent)] font-semibold'
                        }`}
                      >
                        {k}：{item?.rate != null ? `${(item.rate * 100).toFixed(1)}%` : '—'} ({item?.promoted ?? 0}/{item?.base ?? 0})
                      </span>
                    )
                  }) : <span className="text-[var(--text-faint)]">暂无晋级漏斗归档</span>}
                </div>
                <div className="text-[var(--text-muted)]">
                  全市场个股中位：<strong className={pctColorClass(derived?.breadth?.median_pct)}>{fmtPct(derived?.breadth?.median_pct)}</strong>
                  <span className="ml-2">均值 {fmtPct(derived?.breadth?.mean_pct)}</span>
                </div>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
              <div className="card p-4">
                <div className="text-xs text-[var(--text-muted)]">连板统计档位</div>
                <div className="text-xl font-bold mt-1 text-[var(--accent)]">{derived?.phase?.phase || '—'}</div>
                <div className="text-[11px] text-[var(--text-muted)] mt-1 line-clamp-2">{derived?.phase?.basis || ''}</div>
              </div>
              <div className="card p-4">
                <div className="text-xs text-[var(--text-muted)]">昨日连板今日中位涨跌</div>
                <div className={`text-xl font-bold mt-1 ${pctColorClass(derived?.premium?.median_pct)}`}>
                  {fmtPct(derived?.premium?.median_pct)}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] mt-1">
                  上涨占比 {(derived?.premium?.win_rate ?? derived?.premium?.up_ratio) != null ? fmtPct((derived.premium.win_rate ?? derived.premium.up_ratio) * 100, 1, false) : '—'}
                </div>
              </div>
              <div className="card p-4">
                <div className="text-xs text-[var(--text-muted)]">1 进 2 晋级率（辅助）</div>
                <div className="text-xl font-bold mt-1">
                  {derived?.promotion?.rates?.['1进2']?.rate != null
                    ? fmtPct(derived.promotion.rates['1进2'].rate * 100, 1, false)
                    : '—'}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] mt-1">
                  样本 {derived?.promotion?.rates?.['1进2']?.promoted ?? derived?.promotion?.rates?.['1进2']?.hit ?? '—'} / {derived?.promotion?.rates?.['1进2']?.base ?? '—'} 只
                </div>
              </div>
              <div className="card p-4">
                <div className="text-xs text-[var(--text-muted)]">全市场个股涨跌中位数</div>
                <div className={`text-xl font-bold mt-1 ${pctColorClass(derived?.breadth?.median_pct)}`}>
                  {fmtPct(derived?.breadth?.median_pct)}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] mt-1">
                  均值 {fmtPct(derived?.breadth?.mean_pct)}
                </div>
              </div>
            </div>
          )}

          <div className="card p-4 sm:p-5">
            <h2 className="font-bold text-sm mb-2">近 90 日赚钱效应（上涨家数 / 5日均线）与全市场成交额</h2>
            {breadthOption ? <EChart option={breadthOption} height={320} /> : <div className="text-xs text-[var(--text-muted)] py-12 text-center">暂无历史情绪曲线</div>}
          </div>

          <div className="grid lg:grid-cols-2 gap-4">
            <div className="card p-4 sm:p-5">
              <h2 className="font-bold text-sm mb-2">大小盘风格强弱（中证1000 vs 中证500 相对走势）</h2>
              {styleOption ? <EChart option={styleOption} height={260} /> : <div className="text-xs text-[var(--text-muted)] py-12 text-center">暂无指数对比数据</div>}
            </div>
            <div className="card p-4 sm:p-5">
              <h2 className="font-bold text-sm mb-3">当日领涨行业成交排行</h2>
              <div className="overflow-x-auto max-h-[260px]">
                <table className="w-full text-xs tabular-nums">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                      <th className="py-1.5">行业</th>
                      <th className="py-1.5 text-right">涨跌幅</th>
                      <th className="py-1.5 text-right">成交额</th>
                      <th className="py-1.5 text-right">家数</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {(market?.sector_hot || []).slice(0, 12).map((s: any) => (
                      <tr
                        key={s.industry}
                        onClick={() => {
                          switchTab('industry')
                          openIndustryDrill(s.industry)
                        }}
                        className="hover:bg-[var(--bg-subtle)] cursor-pointer transition-colors"
                        title="点击查看该行业成分股"
                      >
                        <td className="py-2 font-medium text-[var(--accent)] hover:underline">{s.industry}</td>
                        <td className={`py-2 text-right font-semibold ${pctColorClass(s.pct_chg)}`}>{fmtPct(s.pct_chg)}</td>
                        <td className="py-2 text-right">{fmtYi(s.amount_yi, 1)}</td>
                        <td className="py-2 pr-1 text-right text-[var(--text-muted)]">{fmtInt(s.stock_count)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
        )
      })()}

      {/* TAB 2: Unified Mainline Themes & Limit-Up Attribution */}
      {!loading && tab === 'themes' && (
        <div className="space-y-4 min-w-0">
          <div className="card p-4 sm:p-5 space-y-3 min-w-0 overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-bold text-base">近 10 日强势概念轮动榜（{rot.date || '—'}）</h2>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  {rot.verdict?.label} · Top10 与 {rot.prev_label || '上日'} 重合 <strong>{rot.overlap_count ?? '—'}/{rot.overlap_denominator ?? 10}</strong> ·
                  Top10 10日中位 <strong>{fmtPct(rot.top_median_pct)}</strong> vs 全市场中位 {fmtPct(rot.universe_median_pct)}
                </p>
              </div>
              <span className="text-xs text-[var(--accent)] font-medium">点击任一概念行即可展开全部成分股 →</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs sm:text-[13px] tabular-nums">
                <thead>
                  <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left text-xs">
                    <th className="py-2">排名</th>
                    <th className="py-2">概念名称</th>
                    <th className="py-2 text-right">当日</th>
                    <th className="py-2 text-right">5日</th>
                    <th className="py-2 text-right">10日</th>
                    <th className="py-2 text-right">20日</th>
                    <th className="py-2 text-right">60日</th>
                    <th className="py-2 text-right">连榜天数</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {(rot.top || []).map((r: any) => {
                    const key = r.code || r.name
                    const isSelected = conceptDrillKey === key || conceptDrillKey === r.name
                    return (
                      <tr
                        key={key}
                        onClick={() => openConceptDrill(key)}
                        className={`cursor-pointer transition-colors ${
                          isSelected ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-subtle)]'
                        }`}
                      >
                        <td className="py-2.5 font-mono text-[var(--text-muted)]">#{r.rank}</td>
                        <td className="py-2.5">
                          <div className="inline-flex items-center gap-2">
                            <span className={`font-semibold ${isSelected ? 'text-[var(--accent)]' : 'text-[var(--text-primary)]'}`}>
                              {r.name}
                            </span>
                            <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-muted)] font-medium">
                              {isSelected ? '已展开成分' : '点看成分'}
                            </span>
                          </div>
                        </td>
                        <td className={`py-2.5 text-right font-semibold ${pctColorClass(r.pct_chg)}`}>{fmtPct(r.pct_chg)}</td>
                        <td className={`py-2.5 text-right font-semibold ${pctColorClass(r.pct_5d)}`}>{fmtPct(r.pct_5d)}</td>
                        <td className={`py-2.5 text-right font-bold ${pctColorClass(r.pct_10d)}`}>{fmtPct(r.pct_10d)}</td>
                        <td className={`py-2.5 text-right ${pctColorClass(r.pct_20d)}`}>{fmtPct(r.pct_20d)}</td>
                        <td className={`py-2.5 text-right ${pctColorClass(r.pct_60d)}`}>{fmtPct(r.pct_60d)}</td>
                        <td className="py-2.5 text-right"><span className="px-2 py-0.5 rounded badge-accent font-semibold">{r.streak}天</span></td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Clickable Concept Constituent Drilldown Panel */}
          {conceptDrillKey && (
            <div className="card p-4 sm:p-5 space-y-3 border-2 border-[var(--accent)]/40">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-bold text-base">
                      {conceptDrillData?.concept?.name || conceptDrillKey} · 概念成分股
                    </h3>
                    {conceptDrillData?.concept?.code && (
                      <span className="text-xs font-mono px-2 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-muted)]">
                        {conceptDrillData.concept.code}
                      </span>
                    )}
                    {conceptDrillData?.count !== undefined && (
                      <span className="text-xs px-2 py-0.5 rounded-full badge-accent font-semibold">
                        共 {conceptDrillData.count} 只
                      </span>
                    )}
                    {conceptDrillData?.concept?.pct_10d != null && (
                      <span className={`text-xs font-bold tabular-nums ${pctColorClass(conceptDrillData.concept.pct_10d)}`}>
                        板块近10日 {fmtPct(conceptDrillData.concept.pct_10d)}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-[var(--text-muted)] mt-0.5">
                    来源：{conceptDrillData?.source || '加载中...'} · 点击个股看 K 线与 AI 扩散，点右侧「近7日消息」回溯公告与快讯。
                  </p>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {([
                    ['default', '综合强度'],
                    ['pct', '今日涨跌'],
                    ['r10', '近10日'],
                    ['r20', '近20日'],
                    ['rps', 'RPS50'],
                  ] as const).map(([sk, lbl]) => (
                    <button
                      key={sk}
                      onClick={() => setConceptDrillSort(sk)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                        conceptDrillSort === sk
                          ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                          : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--accent)]'
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                  <button
                    onClick={() => { setConceptDrillKey(null); setConceptDrillData(null) }}
                    className="p-1.5 rounded-lg hover:bg-[var(--bg-muted)] text-[var(--text-muted)]"
                    title="收起成分股"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {conceptDrillLoading ? (
                <div className="py-10 text-center text-xs text-[var(--text-muted)]">正在加载该概念全部成分股、10/20日涨幅与 RPS 数据...</div>
              ) : conceptDrillData?.ok === false ? (
                <div className="py-8 text-center text-xs text-[var(--text-muted)]">{conceptDrillData.error || '暂未找到该概念成分股'}</div>
              ) : (
                <div className="overflow-x-auto max-h-[500px]">
                  <table className="w-full text-xs sm:text-[13px] tabular-nums">
                    <thead className="sticky top-0 bg-[var(--bg-surface)] z-10">
                      <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left text-xs">
                        <th className="py-2">标的</th>
                        <th className="py-2">所属行业</th>
                        <th className="py-2 text-right">现价 / 今日涨跌</th>
                        <th className="py-2 text-right">近10日</th>
                        <th className="py-2 text-right">近20日</th>
                        <th className="py-2 text-right">RPS50</th>
                        <th className="py-2">站内标签 / 题材</th>
                        <th className="py-2 text-right">消息回溯</th>
                        <th className="py-2 text-right">自选</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {sortedConceptStocks.map((s: any) => {
                        const watched = isWatched(s.code)
                        return (
                          <tr key={s.code} onClick={() => openStock(s.code)} className="hover:bg-[var(--bg-subtle)] cursor-pointer">
                            <td className="py-2.5 pr-2 whitespace-nowrap">
                              <div className="font-semibold text-[var(--text-primary)]">{s.name}</div>
                              <div className="text-xs font-mono text-[var(--text-muted)]">{s.code}</div>
                            </td>
                            <td className="py-2.5 pr-2 whitespace-nowrap text-[var(--text-secondary)]">{s.industry || '—'}</td>
                            <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                              <span className="font-semibold mr-1.5">{fmtNum(s.price, 2)}</span>
                              <span className={`font-bold ${pctColorClass(s.pct_chg)}`}>{fmtPct(s.pct_chg)}</span>
                              {s.live_tag && (
                                <span className={`ml-1 text-[10px] px-1.5 py-0.5 rounded font-semibold ${toneClass(s.live_tone)}`}>{s.live_tag}</span>
                              )}
                            </td>
                            <td className={`py-2.5 pr-2 text-right font-semibold whitespace-nowrap ${pctColorClass(s.ret_10d)}`}>
                              {s.ret_10d != null ? fmtPct(s.ret_10d) : '—'}
                            </td>
                            <td className={`py-2.5 pr-2 text-right font-semibold whitespace-nowrap ${pctColorClass(s.ret_20d)}`}>
                              {s.ret_20d != null ? fmtPct(s.ret_20d) : '—'}
                            </td>
                            <td className="py-2.5 pr-2 text-right font-bold text-[var(--accent)] whitespace-nowrap">
                              {s.rps50 != null ? fmtNum(s.rps50, 1) : '—'}
                            </td>
                            <td className="py-2.5 pr-2 max-w-[220px]">
                              <div className="flex flex-wrap gap-1">
                                {(s.badges || []).slice(0, 2).map((b: any) => (
                                  <span key={b.label} className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${toneClass(b.tone)}`}>{b.label}</span>
                                ))}
                                {(s.themes || []).slice(0, 1).map((t: string) => (
                                  <span key={t} className="text-[11px] text-[var(--text-muted)] truncate max-w-[140px]">{t}</span>
                                ))}
                              </div>
                            </td>
                            <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                              <button
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setNewsModalStock({ code: s.code, name: s.name })
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white text-xs font-semibold transition-colors"
                              >
                                <Newspaper className="w-3 h-3" /> 近7日消息
                              </button>
                            </td>
                            <td className="py-2.5 text-right">
                              <button onClick={(e) => { e.stopPropagation(); toggleWatchlist(s.code) }} className="p-1">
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
            </div>
          )}

          {/* Limit-Up Theme Attribution Accordion (Unified!) */}
          <div className="card p-4 sm:p-5 space-y-3">
            <div>
              <h2 className="font-bold text-base">涨停题材归因与主线梯队（{lt.date || '—'} · 共 {fmtInt(lt.total_stocks)} 只涨停）</h2>
              <p className="text-xs text-[var(--text-muted)] mt-0.5">来源：{lt.source_status} · 已按主线主题自动聚类（保留每只个股完整复合细分逻辑），点击展开看梯队与盘中实况。</p>
            </div>
            <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-hidden">
              {(lt.groups || []).map((g: any) => {
                const open = expandedTheme === g.theme
                return (
                  <div key={g.theme} className="bg-[var(--bg-surface)]">
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => setExpandedTheme(open ? null : g.theme)}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setExpandedTheme(open ? null : g.theme) }}
                      className="w-full px-4 py-3 flex flex-wrap items-center justify-between gap-2 hover:bg-[var(--bg-subtle)] text-left cursor-pointer"
                    >
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        {open ? <ChevronDown className="w-4 h-4 text-[var(--accent)] shrink-0" /> : <ChevronRight className="w-4 h-4 text-[var(--text-muted)] shrink-0" />}
                        <span className="font-semibold text-sm">{g.theme}</span>
                        <span className={`px-2 py-0.5 rounded-full text-xs font-bold tabular-nums ${g.count >= 3 ? 'badge-up' : 'badge-neutral'}`}>{g.count} 只</span>
                        <span className="text-xs text-[var(--text-muted)]">最高 {g.max_height} 连板</span>
                        {g.tier_summary && g.count >= 2 && (
                          <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-muted)] text-[var(--text-secondary)] font-mono">
                            {g.tier_summary}
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-xs text-[var(--text-secondary)] truncate max-w-[180px]">
                          领涨：{g.leader?.name} ({g.leader?.limit_times}板)
                        </span>
                        {g.theme !== '其他' && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation()
                              navigate(`/stocks?tab=screener&concept=${encodeURIComponent(g.theme)}`)
                            }}
                            title="一键带入条件选股器筛选同题材低位股"
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-subtle)] hover:border-[var(--accent)] hover:text-[var(--accent)] text-[11px] text-[var(--text-secondary)] font-medium bg-[var(--bg-surface)]"
                          >
                            <Filter className="w-3 h-3" /> 选股
                          </button>
                        )}
                      </div>
                    </div>
                    {open && (
                      <div className="px-4 pb-3 pt-1 bg-[var(--bg-subtle)] grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
                        {g.members.map((m: any) => {
                          const watched = isWatched(m.code)
                          return (
                            <div
                              key={m.code}
                              onClick={() => openStock(m.code)}
                              className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--accent)] cursor-pointer flex items-start justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-semibold text-xs">{m.name}</span>
                                  <span className="text-[10px] font-mono text-[var(--text-muted)]">{m.code}</span>
                                  <span className="text-[10px] px-1.5 py-0.2 rounded badge-neutral font-bold">昨{m.limit_times}板</span>
                                  {m.live_pct !== undefined && m.live_pct !== null && (
                                    <span className={`text-[11px] font-bold tabular-nums ${pctColorClass(m.live_pct)}`}>{fmtPct(m.live_pct)}</span>
                                  )}
                                  {m.live_tag && (
                                    <span className={`text-[10px] px-1.5 py-0.2 rounded font-semibold ${toneClass(m.live_tone)}`}>{m.live_tag}</span>
                                  )}
                                </div>
                                {m.full_theme && m.full_theme !== g.theme && (
                                  <div className="text-[11px] text-[var(--accent)] font-medium mt-1 truncate" title={m.full_theme}>
                                    {m.full_theme}
                                  </div>
                                )}
                                <div className="text-[11px] text-[var(--text-muted)] mt-0.5 line-clamp-2">{m.reason || m.industry}</div>
                              </div>
                              <button
                                onClick={(e) => { e.stopPropagation(); toggleWatchlist(m.code) }}
                                className="p-1 shrink-0"
                              >
                                <Star className={`w-3.5 h-3.5 ${watched ? 'fill-amber-500 text-amber-500' : 'text-[var(--text-faint)]'}`} />
                              </button>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: Industry Low-MV High-Heat Signal */}
      {!loading && tab === 'industry' && (
        <div className="space-y-4 min-w-0">
          <div className="card p-4 sm:p-5 space-y-3 min-w-0 overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-bold text-base">申万二级行业「低市值占比 + 高成交热度」象限图（{isig.date || '—'}）</h2>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  条件：市值占比 {isig.mv_window || 250} 日分位 &lt; {isig.thresholds?.mv_pct_max ?? 30}% 且成交热度 {isig.amt_window || 20} 日分位 &gt; {isig.thresholds?.amt_pct_min ?? 80}%（橙色高亮为命中，非涨跌色）。
                  今日共命中 <strong className="text-signal">{fmtInt(isig.hits_count)}</strong> / {fmtInt(isig.industry_count)} 个行业。
                </p>
              </div>
            </div>
            {(isig.rows || []).some((r: any) => r.is_hit) && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {(isig.rows || [])
                  .filter((r: any) => r.is_hit)
                  .sort((a: any, b: any) => (b.amt_pct ?? 0) - (a.amt_pct ?? 0))
                  .map((r: any) => (
                    <button
                      key={r.code}
                      onClick={() => openIndustryDrill(r.code)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold tabular-nums transition-all cursor-pointer border ${
                        drillCode === r.code
                          ? 'bg-[var(--signal)] text-white border-[var(--signal)]'
                          : 'badge-signal border-amber-500/30 hover:border-[var(--signal)]'
                      }`}
                    >
                      <span>{r.name}</span>
                      <span className="opacity-80 text-[11px]">市值 {fmtNum(r.mv_pct, 0)}% / 热度 {fmtNum(r.amt_pct, 0)}% · 点看成分股</span>
                    </button>
                  ))}
              </div>
            )}
            <div className="text-[11px] text-[var(--text-muted)]">
              提示：点击象限图中<strong>任意圆点</strong>、上方命中筹码或下方行业表格任意行，即可展开该行业全部成分股（含实时涨跌、10/20日涨幅、RPS 与近7日消息回溯）。
            </div>
            {industryScatterOption ? (
              <EChart
                option={industryScatterOption}
                height={380}
                onPointClick={(p) => {
                  const code = p?.data?.meta?.code
                  if (code) openIndustryDrill(code)
                }}
              />
            ) : (
              <div className="py-12 text-center text-xs text-[var(--text-muted)]">暂无行业信号数据</div>
            )}
          </div>

          {/* Interactive SW L2 Constituent Stock Drilldown Panel */}
          {drillCode && (
            <div className="card p-4 sm:p-5 space-y-3 border-[var(--accent)]/40 min-w-0 overflow-hidden">
              <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-[var(--border-subtle)]">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="font-bold text-base">
                      {drillData?.industry?.name || drillCode} · 行业成分股钻取
                    </h3>
                    {drillData?.industry?.l1_name && (
                      <span className="text-xs px-2 py-0.5 rounded badge-accent font-medium">{drillData.industry.l1_name}</span>
                    )}
                    <span className="text-xs text-[var(--text-muted)] tabular-nums">
                      共 {drillData?.count ?? '—'} 只 · {drillData?.source || ''}
                    </span>
                  </div>
                  {drillData?.industry && (
                    <div className="text-xs text-[var(--text-muted)] mt-1 tabular-nums">
                      市值分位 <strong>{fmtNum(drillData.industry.mv_pct, 1)}%</strong> · 成交热度 <strong>{fmtNum(drillData.industry.amt_pct, 1)}%</strong> · 行业涨跌 <strong className={pctColorClass(drillData.industry.pct_chg)}>{fmtPct(drillData.industry.pct_chg)}</strong>
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2 flex-wrap">
                  <div className="flex gap-1 p-0.5 rounded-lg bg-[var(--bg-muted)] text-[11px]">
                    {([['default', '综合强度'], ['pct', '今日涨跌'], ['r10', '10日涨幅'], ['r20', '20日涨幅'], ['rps', 'RPS50']] as const).map(([k, lbl]) => (
                      <button
                        key={k}
                        onClick={() => setDrillSort(k)}
                        className={`px-2 py-1 rounded-md font-semibold ${drillSort === k ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-muted)]'}`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                  <button
                    onClick={() => { setDrillCode(null); setDrillData(null) }}
                    className="p-1.5 rounded-lg hover:bg-[var(--bg-muted)] text-[var(--text-muted)]"
                    aria-label="收起成分股"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {drillLoading ? (
                <div className="py-10 text-center text-xs text-[var(--text-muted)]">正在拉取申万官方成分股与 10/20 日区间涨跌幅…</div>
              ) : sortedDrillStocks.length > 0 ? (
                <div className="overflow-x-auto max-h-[460px]">
                  <table className="w-full text-xs tabular-nums">
                    <thead className="sticky top-0 bg-[var(--bg-surface)]">
                      <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                        <th className="py-2 pr-2">标的</th>
                        <th className="py-2 pr-2 text-right">现价 / 今日</th>
                        <th className="py-2 pr-2 text-right">10日涨幅</th>
                        <th className="py-2 pr-2 text-right">20日涨幅</th>
                        <th className="py-2 pr-2 text-right">RPS50</th>
                        <th className="py-2 pr-2">概念题材 / 站内信号</th>
                        <th className="py-2 text-right">消息回溯 / 自选</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {sortedDrillStocks.map((s: any) => {
                        const watched = isWatched(s.code)
                        return (
                          <tr key={s.code} onClick={() => openStock(s.code)} className="hover:bg-[var(--bg-subtle)] cursor-pointer">
                            <td className="py-2.5 pr-2 whitespace-nowrap">
                              <div className="font-semibold text-[var(--text-primary)]">{s.name}</div>
                              <div className="text-[10px] font-mono text-[var(--text-muted)]">{s.code}</div>
                            </td>
                            <td className="py-2.5 pr-2 text-right whitespace-nowrap">
                              <span className="font-semibold">{fmtNum(s.price)}</span>
                              <span className={`ml-1.5 font-bold ${pctColorClass(s.pct_chg)}`}>{fmtPct(s.pct_chg)}</span>
                              {s.live_tag && (
                                <span className={`ml-1 text-[10px] px-1 rounded font-semibold ${toneClass(s.live_tone)}`}>{s.live_tag}</span>
                              )}
                            </td>
                            <td className={`py-2.5 pr-2 text-right font-semibold ${pctColorClass(s.ret_10d)}`}>{fmtPct(s.ret_10d)}</td>
                            <td className={`py-2.5 pr-2 text-right font-semibold ${pctColorClass(s.ret_20d)}`}>{fmtPct(s.ret_20d)}</td>
                            <td className="py-2.5 pr-2 text-right font-bold text-[var(--accent)]">{s.rps50 != null ? fmtNum(s.rps50, 1) : '—'}</td>
                            <td className="py-2.5 pr-2 max-w-[210px]">
                              <div className="flex flex-wrap gap-1">
                                {(s.badges || []).slice(0, 2).map((b: any) => (
                                  <span key={b.label} className={`text-[10px] px-1.5 py-0.2 rounded font-medium ${toneClass(b.tone)}`}>{b.label}</span>
                                ))}
                                {(s.themes || []).slice(0, 1).map((t: string) => (
                                  <span key={t} className="text-[10px] text-[var(--text-muted)] truncate max-w-[160px]" title={t}>{t}</span>
                                ))}
                                {(!s.badges?.length && !s.themes?.length) && <span className="text-[var(--text-faint)]">—</span>}
                              </div>
                            </td>
                            <td className="py-2.5 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    setNewsModalStock({ code: s.code, name: s.name })
                                  }}
                                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--bg-muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] text-[11px] font-semibold transition-colors"
                                  title="查该股近7日公告、快讯与全网外链"
                                >
                                  <Newspaper className="w-3 h-3" /> 近7日消息
                                </button>
                                <button
                                  onClick={(e) => { e.stopPropagation(); toggleWatchlist(s.code) }}
                                  className="p-1 rounded-md hover:bg-[var(--bg-muted)]"
                                >
                                  <Star className={`w-3.5 h-3.5 ${watched ? 'fill-amber-500 text-amber-500' : 'text-[var(--text-faint)]'}`} />
                                </button>
                              </div>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="py-8 text-center text-xs text-[var(--text-muted)]">暂未取到该行业成分股列表。</div>
              )}
            </div>
          )}

          <div className="card p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h3 className="font-bold text-sm">全部参与行业明细（{filteredIndustries.length}）</h3>
              <div className="flex items-center gap-3">
                <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                  <input type="checkbox" checked={onlyHit} onChange={(e) => setOnlyHit(e.target.checked)} className="accent-[var(--signal)]" />
                  仅看命中行业
                </label>
                <input
                  value={indSearch}
                  onChange={(e) => setIndSearch(e.target.value)}
                  placeholder="筛选行业名称..."
                  className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs outline-none"
                />
              </div>
            </div>
            <div className="overflow-x-auto max-h-[420px]">
              <table className="w-full text-xs tabular-nums">
                <thead className="sticky top-0 bg-[var(--bg-surface)]">
                  <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                    <th className="py-2">申万二级行业</th>
                    <th className="py-2">一级行业</th>
                    <th className="py-2 text-right">市值占比分位</th>
                    <th className="py-2 text-right">成交热度分位</th>
                    <th className="py-2 text-right">当日涨跌</th>
                    <th className="py-2 text-right">成交额</th>
                    <th className="py-2 text-right">状态</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)]">
                  {filteredIndustries.map((r: any) => (
                    <tr
                      key={r.code}
                      onClick={() => openIndustryDrill(r.code)}
                      className={`hover:bg-[var(--accent-soft)]/50 cursor-pointer transition-colors ${drillCode === r.code ? 'bg-[var(--accent-soft)]' : ''}`}
                    >
                      <td className="py-2 font-semibold text-[var(--accent)] hover:underline">{r.name}</td>
                      <td className="py-2 text-[var(--text-muted)]">{r.l1_name}</td>
                      <td className="py-2 text-right">{fmtPct(r.mv_pct, 1, false)}</td>
                      <td className="py-2 text-right font-semibold">{fmtPct(r.amt_pct, 1, false)}</td>
                      <td className={`py-2 text-right font-semibold ${pctColorClass(r.pct_chg)}`}>{fmtPct(r.pct_chg)}</td>
                      <td className="py-2 text-right">{fmtYi(r.amount_yi, 2)}</td>
                      <td className="py-2 text-right">
                        {r.is_hit ? (
                          <span className="px-2 py-0.5 rounded badge-signal font-semibold">低位高热命中</span>
                        ) : (
                          <span className="text-[var(--text-faint)]">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: Concept Intersection */}
      {!loading && tab === 'cross' && (
        <div className="card p-4 sm:p-5 space-y-4">
          <div>
            <h2 className="font-bold text-base">多概念交集挖掘（最多选 3 个概念）</h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">从热门概念里选择多个标签求交集，快速锁定同时具备多重催化的核心标的。</p>
          </div>
          {crossMsg && <div className="p-3 rounded-xl bg-[var(--bg-subtle)] text-xs text-[var(--text-secondary)]">{crossMsg}</div>}
          <input
            value={crossQuery}
            onChange={(e) => setCrossQuery(e.target.value)}
            placeholder="搜索概念名（如 算力、机器人、半导体）..."
            className="w-full max-w-sm px-3 py-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs outline-none"
          />
          <div className="flex flex-wrap gap-1.5 max-h-40 overflow-y-auto">
            {(crossOptions.length > 0 ? crossOptions : rot.top || [])
              .filter((c: any) => !crossQuery.trim() || matchesQuery(crossQuery, String(c.name || c.concept_name || c)))
              .slice(0, 60)
              .map((c: any) => {
                const name = String(c.name || c.concept_name || c)
                const active = selectedConcepts.includes(name)
                return (
                  <button
                    key={name}
                    onClick={() =>
                      setSelectedConcepts((prev) =>
                        prev.includes(name) ? prev.filter((x) => x !== name) : prev.length < 3 ? [...prev, name] : prev
                      )
                    }
                    className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                      active
                        ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                        : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--accent)]'
                    }`}
                  >
                    {name}
                  </button>
                )
              })}
          </div>
          {selectedConcepts.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-[var(--border-subtle)]">
              <div className="text-xs font-semibold">
                已选：{selectedConcepts.join(' ∩ ')}（交集 {crossMembers.length} 只）
              </div>
              {crossMembers.length > 0 ? (
                <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {crossMembers.slice(0, 30).map((m: any) => (
                    <div
                      key={m.ts_code || m.code}
                      onClick={() => openStock(m.ts_code || m.code)}
                      className="p-2.5 rounded-xl bg-[var(--bg-subtle)] hover:border-[var(--accent)] border border-[var(--border-subtle)] cursor-pointer flex justify-between items-center text-xs"
                    >
                      <div>
                        <div className="font-semibold">{m.name}</div>
                        <div className="text-[10px] font-mono text-[var(--text-muted)]">{m.ts_code || m.code}</div>
                      </div>
                      <span className={`font-semibold tabular-nums ${pctColorClass(m.pct_chg)}`}>{fmtPct(m.pct_chg)}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-xs text-[var(--text-muted)]">暂无交集成分或需生产端 Tushare 概念目录缓存。</div>
              )}
            </div>
          )}
        </div>
      )}

      <StockNewsModal
        symbol={newsModalStock?.code || null}
        stockName={newsModalStock?.name}
        onClose={() => setNewsModalStock(null)}
      />
    </div>
  )
}
