import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  X,
  Newspaper,
  FileText,
  ExternalLink,
  Zap,
  Globe2,
  GitBranch,
  ArrowLeft,
  Sparkles,
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
} from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet, apiSend } from '../lib/api'
import { fmtPct, pctColorClass } from '../lib/format'

interface StockNewsModalProps {
  symbol: string | null
  stockName?: string
  onClose: () => void
}

export function StockNewsModal({ symbol, stockName, onClose }: StockNewsModalProps) {
  const navigate = useNavigate()
  const { openStock, setAuthOpen } = useApp()
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(false)

  // Inline Deep News Diffusion state
  const [customEvent, setCustomEvent] = useState('')
  const [mining, setMining] = useState(false)
  const [mineError, setMineError] = useState('')
  const [activeTitle, setActiveTitle] = useState('')
  const [mineResult, setMineResult] = useState<any>(null)

  useEffect(() => {
    if (!symbol) return
    let cancelled = false
    setLoading(true)
    setMineResult(null)
    setMineError('')
    setActiveTitle('')
    setCustomEvent('')
    apiGet(`/api/v2/stocks/${encodeURIComponent(symbol)}/news`)
      .then((res) => {
        if (!cancelled) setData(res)
      })
      .catch(() => {
        if (!cancelled) setData(null)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [symbol])

  if (!symbol) return null

  const titleName = data?.name || stockName || symbol
  const notices: any[] = data?.notices?.items || []
  const fast7d: any[] = data?.fast_news_7d?.items || []
  const extLinks: any[] = data?.external_links || []

  const runDeepDiffusion = async (payload: { news_id?: string; title: string; time?: string }) => {
    const cleanTitle = payload.title.trim()
    if (cleanTitle.length < 2) return
    setMining(true)
    setMineError('')
    setActiveTitle(cleanTitle)
    try {
      const res = await apiSend<any>('/api/v2/ai/mine-stock-news', 'POST', {
        symbol: data?.code || symbol,
        stock_name: titleName,
        news_id: payload.news_id || '',
        title: cleanTitle,
        time: payload.time || '',
        model_tier: 'flash',
      })
      setMineResult(res)
    } catch (e: any) {
      setMineError(e?.message || '深度扩散挖掘失败，请稍后重试')
      setMineResult(null)
    } finally {
      setMining(false)
    }
  }

  const jumpToFullWorkbench = (title: string, id?: string, time?: string) => {
    onClose()
    navigate(
      `/market?tab=mining&news_id=${encodeURIComponent(id || '')}&title=${encodeURIComponent(title)}&time=${encodeURIComponent(time || '')}`
    )
  }

  const ext = mineResult?.extraction || null
  const grounded = mineResult?.grounded || null
  const overseas = ext?.overseas_mapping || null

  return (
    <div className="fixed inset-0 z-[110] bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="w-full max-w-3xl max-h-[88vh] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <Newspaper className="w-4 h-4 text-[var(--accent)]" />
              <h3 className="text-base font-bold">{titleName} · 公告快讯与新闻扩散研究</h3>
              <span className="text-xs font-mono px-2 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-secondary)]">
                {data?.code || symbol}
              </span>
            </div>
            <p className="text-[11px] text-[var(--text-muted)] mt-1">
              点任意公告/快讯或手动输入今日发酵事件，一键原地深度挖掘事件细则、国内产业链扩散与海外映射（不跳出当前复盘页）。
            </p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-[var(--bg-muted)] text-[var(--text-muted)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Manual Event Input Strip for On-the-Fly News Diffusion */}
          <div className="p-3.5 rounded-xl bg-[var(--accent-soft)]/35 border border-[var(--accent)]/30 space-y-2">
            <div className="text-xs font-bold text-[var(--text-primary)] flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[var(--accent)]" />
              自定义发酵新闻一键深挖（适合复盘时手动输入当天政策/传闻/催化）
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={customEvent}
                onChange={(e) => setCustomEvent(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && customEvent.trim().length >= 2 && !mining) {
                    runDeepDiffusion({ title: customEvent })
                  }
                }}
                placeholder={`例如：${titleName} 今日发酵的政策/行业催化（如「上海出租车新政」「商业航天新订单」…）`}
                className="flex-1 px-3 py-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs outline-none focus:border-[var(--accent)]"
              />
              <button
                disabled={mining || customEvent.trim().length < 2}
                onClick={() => runDeepDiffusion({ title: customEvent })}
                className="shrink-0 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-[var(--accent)] text-white text-xs font-semibold hover:opacity-90 disabled:opacity-45 transition-opacity"
              >
                {mining ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Zap className="w-3.5 h-3.5" />}
                一键深度扩散
              </button>
            </div>
          </div>

          {/* Inline Deep Diffusion Report View */}
          {(mining || mineError || ext) && (
            <div className="rounded-2xl border border-[var(--accent)]/40 bg-[var(--bg-subtle)]/50 p-4 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-[var(--border-subtle)]">
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    onClick={() => {
                      setMineResult(null)
                      setMineError('')
                      setActiveTitle('')
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-xs font-medium hover:border-[var(--border-strong)]"
                  >
                    <ArrowLeft className="w-3 h-3" /> 收起研报
                  </button>
                  <span className="text-xs font-bold text-[var(--text-primary)] truncate max-w-md">
                    深挖事件：{activeTitle}
                  </span>
                </div>
                {mineResult && (
                  <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-1 text-down font-medium">
                      <CheckCircle2 className="w-3 h-3" />
                      {mineResult.cache_hit ? '命中缓存(不扣次)' : '已生成'}
                    </span>
                    {mineResult.llm?.model && <span>{mineResult.llm.model}</span>}
                    {mineResult.quota?.news_remaining !== undefined && (
                      <span>今日剩余 {mineResult.quota.news_remaining} 次</span>
                    )}
                  </div>
                )}
              </div>

              {mining ? (
                <div className="py-10 text-center space-y-2">
                  <RefreshCw className="w-5 h-5 animate-spin text-[var(--accent)] mx-auto" />
                  <div className="text-xs font-semibold text-[var(--text-primary)]">
                    正在结合国内外产业逻辑与站内真实盘面，深度拆解「{activeTitle}」的发酵扩散路径…
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">通常耗时 4~8 秒，自动匹配站内连板梯队与强势股池</div>
                </div>
              ) : mineError ? (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-up">
                  <div className="flex items-center gap-1.5 font-medium">
                    <AlertTriangle className="w-4 h-4 shrink-0" />
                    <span>{mineError}</span>
                  </div>
                  {mineError.includes('用完') && (
                    <button
                      onClick={() => setAuthOpen(true)}
                      className="px-3 py-1 rounded-lg bg-[var(--accent)] text-white text-xs font-semibold"
                    >
                      登录/升级额度
                    </button>
                  )}
                </div>
              ) : ext ? (
                <div className="space-y-4 text-xs">
                  {/* Top Grade & Summary */}
                  <div className="space-y-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      {ext.catalyst_grade && (
                        <span className="px-2 py-0.5 rounded-md badge-up font-bold">{ext.catalyst_grade}</span>
                      )}
                      {ext.direction && (
                        <span className="px-2 py-0.5 rounded-md badge-signal font-semibold">{ext.direction}</span>
                      )}
                      <span className="text-[var(--text-secondary)]">{ext.grade_reason}</span>
                    </div>

                    <div className="grid sm:grid-cols-2 gap-2.5">
                      <div className="p-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-1">
                        <div className="font-bold text-[var(--text-primary)]">事件具体情况与边际变化</div>
                        <p className="text-[var(--text-secondary)] leading-relaxed">
                          {ext.event_deep_dive || ext.core_logic}
                        </p>
                      </div>
                      <div className="p-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-1">
                        <div className="font-bold text-[var(--text-primary)]">为什么落到「{titleName}」</div>
                        <p className="text-[var(--text-secondary)] leading-relaxed">
                          {ext.stock_connection || ext.core_logic}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* Domestic Diffusion Tiers */}
                  {Array.isArray(ext.domestic_diffusion) && ext.domestic_diffusion.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                        <GitBranch className="w-3.5 h-3.5 text-[var(--accent)]" />
                        国内发酵与产业链扩散路径
                      </div>
                      <div className="space-y-1.5">
                        {ext.domestic_diffusion.map((d: any, idx: number) => (
                          <div
                            key={idx}
                            className="p-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                          >
                            <div className="space-y-0.5">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="px-1.5 py-0.5 rounded text-[10px] font-bold badge-accent">{d.tier}</span>
                                <span className="font-bold text-[var(--text-primary)]">{d.angle}</span>
                              </div>
                              <div className="text-[var(--text-secondary)]">{d.logic}</div>
                            </div>
                            {Array.isArray(d.keywords) && d.keywords.length > 0 && (
                              <div className="flex flex-wrap gap-1 shrink-0">
                                {d.keywords.map((kw: string) => (
                                  <span key={kw} className="px-1.5 py-0.5 rounded bg-[var(--bg-muted)] text-[10px] text-[var(--text-secondary)]">
                                    #{kw}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Overseas Mapping (Domestic + Global) */}
                  {overseas && (
                    <div className="p-3.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] space-y-2">
                      <div className="font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                        <Globe2 className="w-3.5 h-3.5 text-signal" />
                        国内外对照与海外映射
                      </div>
                      {overseas.overseas_benchmark && (
                        <p className="text-[var(--text-secondary)] leading-relaxed">{overseas.overseas_benchmark}</p>
                      )}
                      {Array.isArray(overseas.overseas_leaders) && overseas.overseas_leaders.length > 0 && (
                        <div className="grid sm:grid-cols-2 gap-2">
                          {overseas.overseas_leaders.map((ov: any, idx: number) => (
                            <div key={idx} className="p-2 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                              <div className="flex items-center justify-between gap-1">
                                <span className="font-bold text-[var(--text-primary)]">{ov.name}</span>
                                {ov.market && (
                                  <span className="text-[10px] px-1.5 py-0.2 rounded bg-[var(--bg-muted)] text-[var(--text-muted)]">
                                    {ov.market}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-[var(--text-secondary)] mt-0.5">{ov.logic}</div>
                            </div>
                          ))}
                        </div>
                      )}
                      {overseas.transmission_note && (
                        <div className="text-[11px] text-[var(--accent)] font-medium">
                          传导锚点：{overseas.transmission_note}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Zero-Hallucination Live Grounded A-share Stocks & ETFs */}
                  {grounded && ((grounded.ladder_matches || []).length > 0 || (grounded.stocks || []).length > 0 || (grounded.etfs || []).length > 0) && (
                    <div className="space-y-2">
                      <div className="font-bold text-[var(--text-primary)]">
                        站内真实盘面接地（零幻觉匹配 A 股连板 / 强势股 / ETF · 点击看诊股）
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {[...(grounded.ladder_matches || []), ...(grounded.stocks || [])]
                          .slice(0, 12)
                          .map((st: any) => (
                            <button
                              key={st.code}
                              onClick={() => openStock(st.code)}
                              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--accent)] text-xs transition-colors tabular-nums"
                            >
                              <span className="font-semibold text-[var(--text-primary)]">{st.name}</span>
                              {st.limit_times ? (
                                <span className="text-[10px] px-1 rounded badge-up font-bold">{st.limit_times}板</span>
                              ) : null}
                              {st.pct_chg != null && (
                                <span className={`font-bold ${pctColorClass(st.pct_chg)}`}>{fmtPct(st.pct_chg)}</span>
                              )}
                            </button>
                          ))}
                        {(grounded.etfs || []).slice(0, 4).map((etf: any) => (
                          <button
                            key={etf.code}
                            onClick={() => openStock(etf.code)}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] hover:border-[var(--accent)] text-xs transition-colors"
                          >
                            <span className="text-[10px] px-1 rounded bg-[var(--bg-muted)] text-[var(--text-muted)]">ETF</span>
                            <span className="font-semibold">{etf.name}</span>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Watch Focus & Falsification */}
                  <div className="grid sm:grid-cols-2 gap-2.5 text-[11px]">
                    {ext.watch_focus && (
                      <div className="p-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                        <span className="font-bold text-[var(--accent)]">复盘/竞价验证锚点：</span>
                        <span className="text-[var(--text-secondary)]">{ext.watch_focus}</span>
                      </div>
                    )}
                    {Array.isArray(ext.falsification) && ext.falsification.length > 0 && (
                      <div className="p-2.5 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                        <span className="font-bold text-up">证伪与防兑现：</span>
                        <span className="text-[var(--text-secondary)]">{ext.falsification.join('；')}</span>
                      </div>
                    )}
                  </div>
                </div>
              ) : null}
            </div>
          )}

          {loading ? (
            <div className="py-12 text-center text-xs text-[var(--text-muted)]">正在按需拉取近 7 日官方公告与关联快讯…</div>
          ) : (
            <>
              {/* External 1-Click Search Strip */}
              <div className="space-y-1.5">
                <div className="text-xs font-bold text-[var(--text-secondary)]">全网外链一键搜（零服务器消耗 · 自动带入股票名关键词）</div>
                <div className="flex flex-wrap gap-2">
                  {extLinks.map((lk) => (
                    <a
                      key={lk.label}
                      href={lk.url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] border border-[var(--border-subtle)] text-xs font-semibold transition-colors"
                    >
                      <span>{lk.label}</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  ))}
                </div>
              </div>

              {/* Section 1: Official Exchange Announcements */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-[var(--accent)]" />
                    交易所最新官方公告（{notices.length} 条）
                  </div>
                  <span className="text-[11px] text-[var(--text-faint)]">来源：东方财富公告直连 · 缓存 10 分钟</span>
                </div>
                {notices.length > 0 ? (
                  <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-hidden">
                    {notices.map((n) => (
                      <div key={n.id} className="p-3 bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 text-[11px]">
                            <span className="font-mono text-[var(--text-muted)]">{n.date}</span>
                            {n.within_7d && <span className="px-1.5 py-0.2 rounded badge-up font-bold text-[10px]">7日内</span>}
                            <span className="px-1.5 py-0.2 rounded bg-[var(--bg-muted)] text-[var(--text-secondary)] text-[10px]">{n.category}</span>
                          </div>
                          <a
                            href={n.url}
                            target="_blank"
                            rel="noreferrer"
                            className="text-xs font-medium text-[var(--text-primary)] hover:text-[var(--accent)] block mt-1 leading-snug"
                          >
                            {n.title}
                          </a>
                        </div>
                        <div className="shrink-0 flex items-center gap-1.5">
                          <button
                            disabled={mining}
                            onClick={() => runDeepDiffusion({ news_id: `ann_${n.id}`, title: n.title, time: n.date })}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg badge-accent hover:bg-[var(--accent)] hover:text-white text-[11px] font-semibold transition-colors"
                          >
                            <Zap className="w-3 h-3" /> 深度扩散
                          </button>
                          <button
                            onClick={() => jumpToFullWorkbench(n.title, `ann_${n.id}`, n.date)}
                            className="px-2 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-muted)] text-[10px] text-[var(--text-muted)]"
                            title="前往题材催化工作台查看完整行业象限图"
                          >
                            工作台
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-[var(--bg-subtle)] text-xs text-[var(--text-muted)]">
                    近期暂无抓取到官方公告，可点击上方「巨潮官方公告」或直接在顶部输入框输入发酵事件一键深挖。
                  </div>
                )}
              </div>

              {/* Section 2: Lightweight 7-Day Rolling Fast News Matches */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-bold text-[var(--text-primary)] flex items-center gap-1.5">
                    <Newspaper className="w-3.5 h-3.5 text-signal" />
                    站内 7 日滚动快讯关联（命中 {fast7d.length} 条）
                  </div>
                  <span className="text-[11px] text-[var(--text-faint)]">
                    轻量滚动本已收录 {data?.fast_news_7d?.archive_count || 0} 条
                  </span>
                </div>
                {fast7d.length > 0 ? (
                  <div className="divide-y divide-[var(--border-subtle)] border border-[var(--border-subtle)] rounded-xl overflow-hidden">
                    {fast7d.map((f) => (
                      <div key={f.id} className="p-3 bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] flex items-start justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 text-[10px]">
                            <span className="font-mono text-[var(--text-faint)]">{f.time}</span>
                            <span className="px-1.5 py-0.2 rounded badge-signal font-semibold">命中：{f.matched_keyword}</span>
                          </div>
                          <a
                            href={f.url}
                            target="_blank"
                            rel="noreferrer"
                            className="text-xs font-medium text-[var(--text-primary)] hover:text-[var(--accent)] block mt-1 leading-snug"
                          >
                            {f.title}
                          </a>
                        </div>
                        <div className="shrink-0 flex items-center gap-1.5">
                          <button
                            disabled={mining}
                            onClick={() => runDeepDiffusion({ news_id: f.id, title: f.title, time: f.time })}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg badge-accent hover:bg-[var(--accent)] hover:text-white text-[11px] font-semibold transition-colors"
                          >
                            <Zap className="w-3 h-3" /> 深度扩散
                          </button>
                          <button
                            onClick={() => jumpToFullWorkbench(f.title, f.id, f.time)}
                            className="px-2 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-muted)] text-[10px] text-[var(--text-muted)]"
                            title="前往题材催化工作台查看完整行业象限图"
                          >
                            工作台
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-[var(--bg-subtle)] text-xs text-[var(--text-muted)]">
                    当前 7 日轻量快讯本中暂未直接匹配到「{titleName}」字样，可在顶部输入今日发酵事件一键深度扩散，或点上方全网外链检索。
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
