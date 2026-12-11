import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  Zap,
  RefreshCw,
  Sparkles,
  Radar,
  Star,
  AlertTriangle,
  Crown,
  Flame,
  TrendingUp,
  Send,
  CheckCircle2,
} from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet, apiSend } from '../lib/api'
import { fmtNum, fmtPct, pctColorClass, toneClass } from '../lib/format'
import { EChart } from './EChart'

interface CatalystWorkbenchProps {
  industryRows: any[]
  thresholds: { mv_pct_max?: number; amt_pct_min?: number }
  onSelectIndustry?: (code: string) => void
  onSelectConcept?: (conceptKey: string) => void
}

export function CatalystWorkbench({ industryRows, thresholds, onSelectIndustry, onSelectConcept }: CatalystWorkbenchProps) {
  const [params, setParams] = useSearchParams()
  const { openStock, isWatched, toggleWatchlist, setAuthOpen, showToast } = useApp()

  const [newsList, setNewsList] = useState<any[]>([])
  const [newsLoading, setNewsLoading] = useState(false)
  const [newsFilter, setNewsFilter] = useState('')
  const [customText, setCustomText] = useState('')

  const [quota, setQuota] = useState<any>(null)
  const [mining, setMining] = useState(false)
  const [mineError, setMineError] = useState('')
  const [activeNewsId, setActiveNewsId] = useState('')
  const [result, setResult] = useState<any>(null)
  const [focusedIndCode, setFocusedIndCode] = useState<string | null>(null)

  const loadNews = (force = false) => {
    setNewsLoading(true)
    apiGet(`/api/v2/toolbox/news${force ? '?force=1' : ''}`)
      .then((res) => setNewsList(res.items || []))
      .catch(() => {})
      .finally(() => setNewsLoading(false))
  }

  const loadQuota = () => {
    apiGet('/api/v2/ai/quota').then(setQuota).catch(() => {})
  }

  useEffect(() => {
    loadNews(false)
    loadQuota()
  }, [])

  const runMine = async (payload: { news_id?: string; title: string; content?: string; time?: string }) => {
    setMining(true)
    setMineError('')
    setActiveNewsId(payload.news_id || 'custom')
    setFocusedIndCode(null)
    try {
      const res = await apiSend<any>('/api/v2/ai/mine-news', 'POST', {
        ...payload,
        model_tier: 'flash',
      })
      setResult(res)
      if (res.quota) setQuota(res.quota)
    } catch (ex: any) {
      setMineError(ex.message || '挖掘失败，请稍后重试')
      loadQuota()
    } finally {
      setMining(false)
    }
  }

  // Auto-trigger if navigated with ?title=... from Cockpit or Toolbox news
  useEffect(() => {
    const incomingTitle = params.get('title')
    const incomingId = params.get('news_id') || ''
    const incomingTime = params.get('time') || ''
    if (incomingTitle && incomingTitle.trim().length >= 4) {
      runMine({ news_id: incomingId, title: incomingTitle, time: incomingTime })
      const next = new URLSearchParams(params)
      next.delete('title')
      next.delete('news_id')
      next.delete('time')
      setParams(next, { replace: true })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params])

  const highlightCodes = useMemo(() => {
    const set = new Set<string>(result?.grounded?.highlight_industry_codes || [])
    if (focusedIndCode) set.add(focusedIndCode)
    return set
  }, [result, focusedIndCode])

  const quadrantOption = useMemo(() => {
    if (!industryRows.length) return null
    const mvMax = thresholds?.mv_pct_max ?? 30
    const amtMin = thresholds?.amt_pct_min ?? 80
    const matched = industryRows.filter((r) => highlightCodes.has(r.code) && r.mv_pct != null && r.amt_pct != null)
    const lowHits = industryRows.filter((r) => r.is_hit && !highlightCodes.has(r.code) && r.mv_pct != null && r.amt_pct != null)
    const rest = industryRows.filter((r) => !r.is_hit && !highlightCodes.has(r.code) && r.mv_pct != null && r.amt_pct != null)

    return {
      animation: false,
      grid: { left: 56, right: 20, top: 34, bottom: 40 },
      tooltip: {
        formatter: (p: any) => {
          const d = p.data?.meta
          if (!d) return ''
          return `<b>${d.name}</b> (${d.l1_name})<br/>市值分位：${fmtNum(d.mv_pct, 1)}%<br/>热度分位：${fmtNum(d.amt_pct, 1)}%<br/>涨跌：${fmtPct(d.pct_chg)}`
        },
      },
      legend: { top: 0, itemWidth: 10, itemHeight: 10, textStyle: { fontSize: 10, color: '#66758f' } },
      xAxis: { name: '市值250日分位(%)', nameLocation: 'middle', nameGap: 24, min: 0, max: 100, splitLine: { lineStyle: { color: 'rgba(148,163,184,0.14)' } }, axisLabel: { fontSize: 10 } },
      yAxis: { name: '成交热度20日分位(%)', nameLocation: 'middle', nameGap: 38, min: 0, max: 100, splitLine: { lineStyle: { color: 'rgba(148,163,184,0.14)' } }, axisLabel: { fontSize: 10 } },
      series: [
        {
          name: '其余行业',
          type: 'scatter',
          symbolSize: 7,
          itemStyle: { color: 'rgba(148,163,184,0.45)' },
          data: rest.map((r) => ({ value: [r.mv_pct, r.amt_pct], meta: r })),
        },
        {
          name: '低位高热池',
          type: 'scatter',
          symbolSize: 10,
          itemStyle: { color: '#d97706' },
          data: lowHits.map((r) => ({ value: [r.mv_pct, r.amt_pct], meta: r })),
          markArea: {
            silent: true,
            itemStyle: { color: 'rgba(217,119,6,0.08)', borderColor: '#d97706', borderType: 'dashed', borderWidth: 1 },
            data: [[{ xAxis: 0, yAxis: amtMin }, { xAxis: mvMax, yAxis: 100 }]],
          },
        },
        {
          name: '本条催化命中行业',
          type: 'scatter',
          symbolSize: 16,
          itemStyle: { color: '#d83a52', borderColor: '#ffffff', borderWidth: 2 },
          label: { show: true, position: 'top', formatter: (p: any) => p.data.meta.name, fontSize: 11, fontWeight: 700, color: '#d83a52' },
          labelLayout: { hideOverlap: true },
          data: matched.map((r) => ({ value: [r.mv_pct, r.amt_pct], meta: r })),
        },
      ],
    }
  }, [industryRows, thresholds, highlightCodes])

  const filteredNews = useMemo(() => {
    const q = newsFilter.trim().toLowerCase()
    return newsList.filter((n) => !q || `${n.title}${n.summary || ''}`.toLowerCase().includes(q))
  }, [newsList, newsFilter])

  const ext = result?.extraction
  const gr = result?.grounded
  const pvn = gr?.price_vs_news

  return (
    <div className="space-y-4">
      {/* Top Engine & Quota Status Bar */}
      <div className="card p-3.5 sm:px-5 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full badge-accent font-bold">
            <Sparkles className="w-3.5 h-3.5" /> MiniMax-M3.1-Flash · 极速引擎
          </span>
          <span className="text-[var(--text-secondary)]">
            快讯一键拆解 → 联动象限热力图验“价格是否领先消息” → 自动匹配真实连板 / RPS / 突破 / ETF
          </span>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap tabular-nums">
          {quota && (
            <span className="px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--text-secondary)]">
              {quota.tier_label} · 快讯挖掘剩余 <strong className="text-[var(--accent)]">{quota.news_remaining}</strong>/{quota.news_limit}
              <span className="mx-1.5 text-[var(--border-strong)]">|</span>
              个股拆解剩余 <strong className="text-[var(--accent)]">{quota.stock_remaining}</strong>/{quota.stock_limit}
            </span>
          )}
          <Link
            to="/watchlist?tab=membership"
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg badge-signal font-semibold hover:opacity-90"
          >
            <Crown className="w-3.5 h-3.5" /> 升级额度 / 解锁 M4 深度模型
          </Link>
        </div>
      </div>

      {/* Main Split Workbench */}
      <div className="grid lg:grid-cols-12 gap-4 items-start">
        {/* LEFT COLUMN (5/12): Custom Announcement Input + 7x24 Live News Stream */}
        <div className="lg:col-span-5 space-y-4">
          {/* Custom Paste Box for Post-Close Announcements / Rumors */}
          <div className="card p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-[var(--text-primary)]">粘贴盘后公告 / 研报 / 突发消息一键归因</span>
              <span className="text-[10px] text-[var(--text-faint)]">支持后置归因与盘面验证</span>
            </div>
            <textarea
              rows={2}
              value={customText}
              onChange={(e) => setCustomText(e.target.value)}
              placeholder="例如：工信部发布量子信息产业发展指导意见 / 某大厂宣布企业级 SSD 涨价 15%..."
              className="w-full rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] px-3 py-2 text-xs outline-none focus:border-[var(--accent)]"
            />
            <div className="flex justify-end">
              <button
                disabled={mining || customText.trim().length < 4}
                onClick={() => runMine({ title: customText.trim().slice(0, 80), content: customText.trim() })}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white text-xs font-semibold disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                {mining && activeNewsId === 'custom' ? '正在拆解并锚定盘面…' : '⚡ 一键催化挖掘'}
              </button>
            </div>
          </div>

          {/* 7x24 Live Fast News Feed with 1-Click Mine Button */}
          <div className="card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="font-bold text-sm">7×24 实时快讯流</div>
              <button
                onClick={() => loadNews(true)}
                disabled={newsLoading}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
              >
                <RefreshCw className={`w-3 h-3 ${newsLoading ? 'animate-spin' : ''}`} /> 刷新
              </button>
            </div>
            <input
              value={newsFilter}
              onChange={(e) => setNewsFilter(e.target.value)}
              placeholder="筛选快讯关键词（如 量子、存储、机器人、算力）..."
              className="w-full px-3 py-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs outline-none"
            />
            <div className="max-h-[620px] overflow-y-auto divide-y divide-[var(--border-subtle)] pr-1">
              {filteredNews.slice(0, 35).map((item) => {
                const isActive = activeNewsId === item.id
                return (
                  <div
                    key={item.id}
                    className={`py-2.5 px-2 -mx-2 rounded-lg transition-colors flex items-start justify-between gap-2.5 ${
                      isActive ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-subtle)]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[10px] font-mono text-[var(--text-faint)]">{item.time}</div>
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs font-medium text-[var(--text-primary)] hover:text-[var(--accent)] leading-snug block mt-0.5"
                      >
                        {item.title}
                      </a>
                    </div>
                    <button
                      disabled={mining}
                      onClick={() => runMine({ news_id: item.id, title: item.title, content: item.summary || item.title, time: item.time })}
                      className={`shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold transition-colors ${
                        isActive
                          ? 'bg-[var(--accent)] text-white'
                          : 'bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white'
                      }`}
                    >
                      <Zap className="w-3 h-3" />
                      {mining && isActive ? '挖掘中' : '挖掘'}
                    </button>
                  </div>
                )
              })}
              {!newsLoading && filteredNews.length === 0 && (
                <div className="py-10 text-center text-xs text-[var(--text-muted)]">暂无匹配快讯，可点击刷新或在上方粘贴公告文本挖掘。</div>
              )}
            </div>
          </div>
        </div>

        {/* RIGHT COLUMN (7/12): Structured Catalyst Breakdown + Quadrant Highlight + Real Stocks/ETFs */}
        <div className="lg:col-span-7 space-y-4 min-w-0">
          {mineError && (
            <div className="card p-4 border-[var(--up)]/40 bg-[var(--up-soft)] flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex items-center gap-2 text-up font-medium">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>{mineError}</span>
              </div>
              <div className="flex gap-2">
                <button onClick={() => setAuthOpen(true)} className="px-3 py-1 rounded-lg bg-[var(--bg-surface)] text-[var(--text-primary)] font-semibold">
                  登录账号
                </button>
                <Link to="/watchlist?tab=membership" className="px-3 py-1 rounded-lg bg-[var(--accent)] text-white font-semibold">
                  升级会员额度
                </Link>
              </div>
            </div>
          )}

          {mining && (
            <div className="card p-8 text-center space-y-3">
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full badge-accent text-xs font-semibold animate-pulse">
                <Sparkles className="w-4 h-4" /> 正在调用 MiniMax-M3.1-Flash 拆解产业链并比对站内 5,500+ 真实行情…
              </div>
              <p className="text-xs text-[var(--text-muted)]">同时核对申万 124 行业象限位置、近 10 日概念轮动、连板梯队、RPS 与场内 ETF</p>
            </div>
          )}

          {!mining && !result && (
            <div className="card p-6 sm:p-8 space-y-4">
              <div className="flex items-center gap-2 font-bold text-base">
                <Zap className="w-5 h-5 text-[var(--accent)]" />
                <span>点击左侧任意快讯的「⚡ 挖掘」，一键打通「消息 → 热力位置 → 真实标的」</span>
              </div>
              <div className="grid sm:grid-cols-3 gap-3 text-xs">
                <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-1">
                  <div className="font-bold text-[var(--text-primary)]">1. AI 结构化拆解</div>
                  <p className="text-[var(--text-muted)] leading-relaxed">识别催化级别、利好/利空与产业链上中下游环节，过滤市场噪音。</p>
                </div>
                <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-1">
                  <div className="font-bold text-[var(--text-primary)]">2. 验证价格是否领先</div>
                  <p className="text-[var(--text-muted)] leading-relaxed">自动高亮申万 124 行业象限位置与 10 日轮动榜，一眼分辨低位启动还是高位兑现。</p>
                </div>
                <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-1">
                  <div className="font-bold text-[var(--text-primary)]">3. 零幻觉真标的池</div>
                  <p className="text-[var(--text-muted)] leading-relaxed">直接锚定站内真实连板股、RPS 强势股、新高突破与 ETF，附实时涨跌。</p>
                </div>
              </div>
              {quadrantOption && (
                <div className="pt-2">
                  <div className="text-xs font-semibold text-[var(--text-muted)] mb-1">当前申万二级行业「市值分位 × 成交热度」全景象限（点击圆点可看成分股，挖掘后将自动标红定位）</div>
                  <EChart option={quadrantOption} height={280} onPointClick={(p) => p?.data?.meta?.code && onSelectIndustry?.(p.data.meta.code)} />
                </div>
              )}
            </div>
          )}

          {!mining && result && ext && gr && (
            <>
              {/* Card 1: Catalyst Extraction + Price-vs-News Verdict */}
              <div className="card p-4 sm:p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-[var(--border-subtle)]">
                  <div className="space-y-1 min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`px-2.5 py-0.5 rounded-md text-xs font-bold ${ext.catalyst_grade?.startsWith('S') || ext.catalyst_grade?.startsWith('A') ? 'badge-up' : 'badge-accent'}`}>
                        {ext.catalyst_grade}
                      </span>
                      <span className={`px-2 py-0.5 rounded-md text-xs font-semibold ${ext.direction === '利好' ? 'badge-up' : ext.direction === '利空' ? 'badge-down' : 'badge-neutral'}`}>
                        {ext.direction}
                      </span>
                      {pvn && (
                        <span className={`px-2.5 py-0.5 rounded-md text-xs font-bold ${toneClass(pvn.tone)}`}>
                          {pvn.label}
                        </span>
                      )}
                    </div>
                    <h2 className="text-sm sm:text-base font-bold text-[var(--text-primary)] leading-snug pt-0.5">
                      {result.news?.title}
                    </h2>
                  </div>
                  <div className="text-right text-[10px] text-[var(--text-faint)] shrink-0 tabular-nums">
                    <div>{result.llm?.model || 'MiniMax-M3.1-Flash'}</div>
                    <div>{result.cache_hit ? '热点缓存秒出' : `${result.llm?.seconds ?? 0}s`}</div>
                  </div>
                </div>

                {/* Price vs News Attribution Box */}
                {pvn && (
                  <div className="p-3 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs space-y-1">
                    <div className="font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                      <Radar className="w-3.5 h-3.5 text-[var(--accent)]" /> 盘面后置印证 · 价格是否已领先消息？
                    </div>
                    <p className="text-[var(--text-secondary)] leading-relaxed">{pvn.detail}</p>
                  </div>
                )}

                {/* Core Logic & Value Chain */}
                <div className="space-y-2 text-xs">
                  <div className="text-[var(--text-primary)] leading-relaxed">
                    <span className="font-bold">催化定级依据：</span>{ext.grade_reason}
                  </div>
                  <div className="text-[var(--text-secondary)] leading-relaxed">
                    <span className="font-bold text-[var(--text-primary)]">产业链逻辑：</span>{ext.core_logic}
                  </div>
                  {ext.value_chain?.length > 0 && (
                    <div className="grid sm:grid-cols-2 gap-2 pt-1">
                      {ext.value_chain.map((vc: any, i: number) => (
                        <div key={i} className="p-2.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                          <div className="font-bold text-[var(--accent)]">{vc.stage}</div>
                          <div className="text-[var(--text-secondary)] mt-0.5">{vc.desc}</div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Falsification & Next Check */}
                <div className="grid sm:grid-cols-2 gap-2.5 text-xs pt-1">
                  <div className="p-2.5 rounded-xl bg-[var(--up-soft)]/60 border border-[var(--up)]/20">
                    <div className="font-bold text-up mb-0.5">证伪条件 / 防兑现风险</div>
                    <div className="text-[var(--text-secondary)]">{(ext.falsification || []).join('；')}</div>
                  </div>
                  <div className="p-2.5 rounded-xl bg-[var(--accent-soft)]/60 border border-[var(--accent)]/20">
                    <div className="font-bold text-[var(--accent)] mb-0.5">盘中 / 次日核对锚点</div>
                    <div className="text-[var(--text-secondary)]">{ext.watch_focus}</div>
                  </div>
                </div>
              </div>

              {/* Card 2: Interactive Quadrant Heatmap Highlight */}
              <div className="card p-4 sm:p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-sm">对应行业 & 概念在盘面热力图的位置</div>
                  <span className="text-[11px] text-[var(--text-muted)]">红点为本条催化命中的申万二级行业</span>
                </div>

                {/* Matched Industry & Rotation Concept Chips */}
                <div className="flex flex-wrap gap-1.5">
                  {(gr.matched_industries || []).map((ind: any) => (
                    <button
                      key={ind.code}
                      onClick={() => setFocusedIndCode(ind.code)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold border tabular-nums transition-colors ${
                        focusedIndCode === ind.code
                          ? 'bg-[var(--up)] text-white border-[var(--up)]'
                          : ind.is_hit
                          ? 'badge-signal border-amber-500/40'
                          : 'bg-[var(--bg-subtle)] text-[var(--text-primary)] border-[var(--border-subtle)] hover:border-[var(--up)]'
                      }`}
                    >
                      {ind.name} · 市值 {fmtNum(ind.mv_pct, 0)}% / 热度 {fmtNum(ind.amt_pct, 0)}% ({fmtPct(ind.pct_chg)})
                    </button>
                  ))}
                  {(gr.matched_concepts || []).map((c: any) => (
                    <button
                      key={c.name}
                      onClick={() => onSelectConcept?.(c.code || c.name)}
                      className="px-2.5 py-1 rounded-lg badge-up text-xs font-semibold tabular-nums hover:opacity-85 cursor-pointer"
                      title="点击查看该概念全部成分股"
                    >
                      近10日轮动 #{c.rank} {c.name} ({fmtPct(c.pct_10d)}) →
                    </button>
                  ))}
                </div>

                {quadrantOption && (
                  <EChart
                    option={quadrantOption}
                    height={270}
                    onPointClick={(p) => p?.data?.meta?.code && onSelectIndustry?.(p.data.meta.code)}
                  />
                )}
              </div>

              {/* Card 3: Real Grounded Stocks & ETFs (Zero Hallucinations!) */}
              <div className="card p-4 sm:p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="font-bold text-sm flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-down" />
                    站内真实盘面标的锚定（点击看 K 线与 AI 龙头深挖）
                  </div>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    关键词：{(ext.stock_keywords || []).slice(0, 5).join(' · ')}
                  </span>
                </div>

                {/* Ladder Matches */}
                {gr.ladder_matches?.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-up flex items-center gap-1">
                      <Flame className="w-3.5 h-3.5" /> 已走出连板梯队 ({gr.ladder_matches.length})
                    </div>
                    <div className="grid sm:grid-cols-2 gap-2">
                      {gr.ladder_matches.map((m: any) => (
                        <div
                          key={m.code}
                          onClick={() => openStock(m.code)}
                          className="p-2.5 rounded-xl bg-[var(--bg-subtle)] hover:border-[var(--accent)] border border-[var(--border-subtle)] cursor-pointer flex items-center justify-between gap-2 text-xs tabular-nums"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-bold">{m.name}</span>
                              <span className="text-[10px] font-mono text-[var(--text-muted)]">{m.code}</span>
                              <span className="text-[10px] px-1.5 rounded badge-neutral font-bold">昨{m.limit_times}板</span>
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)] truncate mt-0.5">{m.theme}</div>
                          </div>
                          <div className="text-right shrink-0 flex items-center gap-1.5">
                            <div>
                              {m.live_pct != null && <div className={`font-bold ${pctColorClass(m.live_pct)}`}>{fmtPct(m.live_pct)}</div>}
                              {m.live_tag && <span className={`text-[10px] px-1 rounded font-semibold ${toneClass(m.live_tone)}`}>{m.live_tag}</span>}
                            </div>
                            <button onClick={(e) => { e.stopPropagation(); toggleWatchlist(m.code) }} className="p-1">
                              <Star className={`w-3.5 h-3.5 ${isWatched(m.code) ? 'fill-amber-500 text-amber-500' : 'text-[var(--text-faint)]'}`} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Trend RPS & Breakout Matches */}
                {gr.trend_matches?.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-[var(--accent)] flex items-center gap-1">
                      <TrendingUp className="w-3.5 h-3.5" /> RPS 强势股 & 阶段新高 ({gr.trend_matches.length})
                    </div>
                    <div className="grid sm:grid-cols-2 gap-2">
                      {gr.trend_matches.map((m: any) => (
                        <div
                          key={m.code}
                          onClick={() => openStock(m.code)}
                          className="p-2.5 rounded-xl bg-[var(--bg-subtle)] hover:border-[var(--accent)] border border-[var(--border-subtle)] cursor-pointer flex items-center justify-between gap-2 text-xs tabular-nums"
                        >
                          <div className="min-w-0">
                            <div className="font-bold">{m.name} <span className="text-[10px] font-mono text-[var(--text-muted)]">{m.code}</span></div>
                            <div className="text-[11px] text-[var(--text-muted)] truncate">{m.industry} · {m.rps50 ? `RPS50 ${fmtNum(m.rps50, 1)}` : m.source}</div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="font-semibold">{fmtNum(m.live_price ?? m.price)}</div>
                            {m.live_pct != null && <div className={`font-bold ${pctColorClass(m.live_pct)}`}>{fmtPct(m.live_pct)}</div>}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* ETF Matches */}
                {gr.etf_matches?.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-signal">关联强势 ETF ({gr.etf_matches.length})</div>
                    <div className="grid sm:grid-cols-2 gap-2">
                      {gr.etf_matches.map((m: any) => (
                        <div
                          key={m.code}
                          onClick={() => openStock(m.code)}
                          className="p-2.5 rounded-xl bg-[var(--bg-subtle)] hover:border-[var(--accent)] border border-[var(--border-subtle)] cursor-pointer flex items-center justify-between gap-2 text-xs tabular-nums"
                        >
                          <div className="min-w-0">
                            <div className="font-bold truncate">{m.name}</div>
                            <div className="text-[10px] font-mono text-[var(--text-muted)]">{m.code} · RPS50 {fmtNum(m.rps50, 1)}</div>
                          </div>
                          <div className="text-right shrink-0">
                            <div className="font-semibold">{fmtNum(m.live_price ?? m.price, 3)}</div>
                            {m.live_pct != null && <div className={`font-bold ${pctColorClass(m.live_pct)}`}>{fmtPct(m.live_pct)}</div>}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Fallback Universe Matches */}
                {gr.universe_matches?.length > 0 && (
                  <div className="space-y-2">
                    <div className="text-xs font-bold text-[var(--text-secondary)]">同方向活跃关注标的（按成交额排序）</div>
                    <div className="grid sm:grid-cols-2 gap-2">
                      {gr.universe_matches.map((m: any) => (
                        <div
                          key={m.code}
                          onClick={() => openStock(m.code)}
                          className="p-2.5 rounded-xl bg-[var(--bg-subtle)] hover:border-[var(--accent)] border border-[var(--border-subtle)] cursor-pointer flex items-center justify-between gap-2 text-xs tabular-nums"
                        >
                          <div>
                            <div className="font-bold">{m.name} <span className="text-[10px] font-mono text-[var(--text-muted)]">{m.code}</span></div>
                            <div className="text-[11px] text-[var(--text-muted)]">{m.industry}</div>
                          </div>
                          <div className="text-right">
                            <div className="font-semibold">{fmtNum(m.live_price ?? m.price)}</div>
                            {m.live_pct != null && <div className={`font-bold ${pctColorClass(m.live_pct)}`}>{fmtPct(m.live_pct)}</div>}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                <div className="text-[11px] text-[var(--text-faint)] pt-1 border-t border-[var(--border-subtle)]">
                  {result.disclaimer}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
