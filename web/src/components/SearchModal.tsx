import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Search, Star, X, ArrowUpRight, Layers, Newspaper, Zap, ExternalLink, ArrowLeftRight, Filter } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet } from '../lib/api'
import { fmtNum, fmtPct, pctColorClass, toneClass } from '../lib/format'

interface SearchItem {
  code: string
  name: string
  industry: string
  kind: string
  close: number | null
  pct_chg: number | null
  badges: { label: string; tone: string }[]
}

interface SearchNewsItem {
  id: string
  title: string
  summary: string
  time: string
  url: string
  source?: string
  matched_keyword?: string
}

type SearchScope = 'all' | 'market' | 'news'

type UnifiedRow =
  | { kind: 'market'; data: SearchItem }
  | { kind: 'news'; data: SearchNewsItem }

export function SearchModal() {
  const { searchOpen, setSearchOpen, openStock, isWatched, toggleWatchlist } = useApp()
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const [scope, setScope] = useState<SearchScope>('all')
  const [items, setItems] = useState<SearchItem[]>([])
  const [newsItems, setNewsItems] = useState<SearchNewsItem[]>([])
  const [archiveCount, setArchiveCount] = useState(0)
  const [loading, setLoading] = useState(false)
  const [activeIdx, setActiveIdx] = useState(0)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (!searchOpen) return
    setActiveIdx(0)
    setTimeout(() => inputRef.current?.focus(), 30)
  }, [searchOpen])

  useEffect(() => {
    if (!searchOpen) return
    let cancelled = false
    setLoading(true)
    const timer = window.setTimeout(async () => {
      try {
        const res = await apiGet<{
          items?: SearchItem[]
          news?: SearchNewsItem[]
          news_archive_count?: number
        }>(`/api/v2/search?q=${encodeURIComponent(q)}&limit=12&news_limit=10`)
        if (!cancelled) {
          setItems(res.items || [])
          setNewsItems(res.news || [])
          setArchiveCount(res.news_archive_count || 0)
          setActiveIdx(0)
        }
      } catch {
        if (!cancelled) {
          setItems([])
          setNewsItems([])
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    }, q ? 120 : 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [q, searchOpen])

  const shownMarket = useMemo(() => {
    if (scope === 'news') return []
    return scope === 'all' ? items.slice(0, 8) : items
  }, [items, scope])

  const shownNews = useMemo(() => {
    if (scope === 'market') return []
    return scope === 'all' ? newsItems.slice(0, q.trim() ? 6 : 4) : newsItems
  }, [newsItems, scope, q])

  const unifiedRows = useMemo<UnifiedRow[]>(() => {
    const rows: UnifiedRow[] = []
    for (const it of shownMarket) rows.push({ kind: 'market', data: it })
    for (const nw of shownNews) rows.push({ kind: 'news', data: nw })
    return rows
  }, [shownMarket, shownNews])

  if (!searchOpen) return null

  const pickMarket = (item: SearchItem | string) => {
    setSearchOpen(false)
    if (typeof item === 'string') {
      openStock(item)
      return
    }
    if (item.kind === 'industry') {
      navigate(`/market?tab=industry&drill=${encodeURIComponent(item.code)}`)
      return
    }
    if (item.kind === 'concept') {
      navigate(`/market?tab=themes&concept=${encodeURIComponent(item.code || item.name)}`)
      return
    }
    openStock(item.code)
  }

  const openNewsInToolbox = (keyword?: string) => {
    setSearchOpen(false)
    const term = (keyword ?? q).trim()
    navigate(term ? `/toolbox?tab=news&q=${encodeURIComponent(term)}` : '/toolbox?tab=news')
  }

  const mineNews = (nw: SearchNewsItem) => {
    setSearchOpen(false)
    navigate(
      `/market?tab=mining&news_id=${encodeURIComponent(nw.id || '')}&title=${encodeURIComponent(nw.title || '')}&time=${encodeURIComponent(nw.time || '')}`
    )
  }

  const pickRow = (row: UnifiedRow) => {
    if (row.kind === 'market') {
      pickMarket(row.data)
      return
    }
    const nw = row.data
    if (nw.url) {
      window.open(nw.url, '_blank', 'noopener,noreferrer')
      setSearchOpen(false)
    } else {
      openNewsInToolbox(q.trim() || nw.matched_keyword || nw.title.slice(0, 12))
    }
  }

  const hasAny = unifiedRows.length > 0
  const marketOffset = 0
  const newsOffset = shownMarket.length

  return (
    <div
      className="fixed inset-0 z-[100] bg-black/50 backdrop-blur-[2px] flex items-start justify-center pt-[8vh] px-4"
      onClick={() => setSearchOpen(false)}
    >
      <div
        className="w-full max-w-2xl rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-[var(--border-subtle)]">
          <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setActiveIdx((i) => Math.min(i + 1, Math.max(0, unifiedRows.length - 1)))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActiveIdx((i) => Math.max(i - 1, 0))
              } else if (e.key === 'Enter' && unifiedRows[activeIdx]) {
                e.preventDefault()
                pickRow(unifiedRows[activeIdx])
              }
            }}
            placeholder="智能搜索：A股 / 宽基指数 / ETF / 可转债 / 行业概念 / 快讯（如 zz1000 / sdzz / gzmt / 600519）"
            className="w-full bg-transparent outline-none text-sm text-[var(--text-primary)] placeholder:text-[var(--text-faint)]"
          />
          {q && (
            <button
              onClick={() => setQ('')}
              className="text-[11px] px-2 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-muted)] hover:text-[var(--text-primary)] shrink-0"
            >
              清空
            </button>
          )}
          <button
            onClick={() => setSearchOpen(false)}
            className="p-1 rounded-md hover:bg-[var(--bg-muted)] text-[var(--text-muted)] shrink-0"
            aria-label="关闭搜索"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scope Filter Pills */}
        <div className="px-4 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-1">
            {([
              ['all', `全部 (${items.length + newsItems.length})`],
              ['market', `标的 & 板块 (${items.length})`],
              ['news', `关联快讯 (${newsItems.length})`],
            ] as const).map(([sk, label]) => (
              <button
                key={sk}
                type="button"
                onClick={() => {
                  setScope(sk)
                  setActiveIdx(0)
                }}
                className={`px-2.5 py-1 rounded-lg font-semibold transition-colors cursor-pointer ${
                  scope === sk
                    ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs border border-[var(--border-subtle)]'
                    : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
          {archiveCount > 0 && (
            <span className="text-[11px] text-[var(--text-faint)] tabular-nums">
              已接入近 7 日 {archiveCount} 条快讯索引
            </span>
          )}
        </div>

        <div className="max-h-[62vh] overflow-y-auto">
          {loading && !hasAny && (
            <div className="py-10 text-center text-xs text-[var(--text-muted)]">正在检索全市场标的与近 7 日快讯…</div>
          )}

          {!loading && !hasAny && (
            <div className="py-10 px-4 text-center text-xs text-[var(--text-muted)]">
              未找到匹配标的或近 7 日快讯；可直接输入 6 位代码（如 600519）回车查行情，或到资讯雷达搜索
              {q.trim() && (
                <div className="mt-3 flex items-center justify-center gap-2 flex-wrap">
                  <button
                    onClick={() => pickMarket(q.trim().toUpperCase())}
                    className="px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white text-xs font-medium cursor-pointer"
                  >
                    直查「{q.trim().toUpperCase()}」实时行情 →
                  </button>
                  <button
                    onClick={() => openNewsInToolbox()}
                    className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-primary)] text-xs font-medium cursor-pointer"
                  >
                    去资讯雷达查「{q.trim()}」→
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Section 1: Stocks / ETFs / Industries / Concepts */}
          {shownMarket.length > 0 && (
            <div>
              {scope === 'all' && (
                <div className="px-4 py-1.5 text-[11px] font-semibold text-[var(--text-muted)] bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)] flex items-center justify-between">
                  <span>{q.trim() ? '标的与板块匹配' : '热门活跃标的'}</span>
                  {items.length > shownMarket.length && (
                    <button
                      type="button"
                      onClick={() => setScope('market')}
                      className="text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      查看全部 {items.length} 项 →
                    </button>
                  )}
                </div>
              )}
              <div className="divide-y divide-[var(--border-subtle)]">
                {shownMarket.map((item, idx) => {
                  const rowIdx = marketOffset + idx
                  const isSector = item.kind === 'industry' || item.kind === 'concept'
                  const watched = !isSector && isWatched(item.code)
                  return (
                    <div
                      key={`${item.kind}_${item.code}`}
                      onMouseEnter={() => setActiveIdx(rowIdx)}
                      onClick={() => pickMarket(item)}
                      className={`flex items-center justify-between gap-3 px-4 py-2.5 cursor-pointer transition-colors ${
                        rowIdx === activeIdx ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-subtle)]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-sm text-[var(--text-primary)]">{item.name}</span>
                          <span className="text-xs font-mono text-[var(--text-muted)]">{item.code}</span>
                          {item.kind === 'industry' ? (
                            <span className="text-[11px] px-1.5 py-0.5 rounded badge-signal font-semibold">
                              {item.industry || '申万行业'}
                            </span>
                          ) : item.kind === 'concept' ? (
                            <span className="text-[11px] px-1.5 py-0.5 rounded badge-accent font-semibold">
                              {item.industry || '概念板块'}
                            </span>
                          ) : item.kind === 'index' ? (
                            <span className="text-[11px] px-1.5 py-0.5 rounded bg-indigo-500/15 text-indigo-600 dark:text-indigo-300 font-semibold">
                              {item.industry || '宽基指数'}
                            </span>
                          ) : item.kind === 'bond' ? (
                            <span className="text-[11px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold">
                              {item.industry || '可转债'}
                            </span>
                          ) : item.kind === 'etf' ? (
                            <span className="text-[11px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 font-semibold">
                              {item.industry || 'ETF'}
                            </span>
                          ) : item.industry ? (
                            <span className="text-[11px] px-1.5 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-secondary)]">
                              {item.industry}
                            </span>
                          ) : null}
                          {item.badges?.slice(0, 2).map((b) => (
                            <span key={b.label} className={`text-[11px] px-1.5 py-0.5 rounded font-medium ${toneClass(b.tone)}`}>
                              {b.label}
                            </span>
                          ))}
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        {isSector ? (
                          <div className="flex items-center gap-1.5 tabular-nums">
                            {item.pct_chg !== null && item.pct_chg !== undefined && (
                              <span className={`text-xs font-bold mr-1 ${pctColorClass(item.pct_chg)}`}>{fmtPct(item.pct_chg)}</span>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                setSearchOpen(false)
                                const mfScope = item.kind === 'industry' ? 'industry' : 'concept'
                                navigate(`/market?tab=moneyflow&scope=${mfScope}&q=${encodeURIComponent(item.name)}`)
                              }}
                              title="查看该板块主力资金流向"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-subtle)] hover:border-[var(--accent)] hover:text-[var(--accent)] text-[var(--text-secondary)] text-xs font-medium cursor-pointer"
                            >
                              <ArrowLeftRight className="w-3 h-3" /> 资金流
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation()
                                setSearchOpen(false)
                                const paramKey = item.kind === 'industry' ? 'sw_l2' : 'concept'
                                navigate(`/stocks?tab=screener&${paramKey}=${encodeURIComponent(item.name)}`)
                              }}
                              title="带入条件选股器筛选"
                              className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-subtle)] hover:border-[var(--accent)] hover:text-[var(--accent)] text-[var(--text-secondary)] text-xs font-medium cursor-pointer"
                            >
                              <Filter className="w-3 h-3" /> 选股
                            </button>
                            <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] text-xs font-semibold">
                              <Layers className="w-3 h-3" /> 成分股
                            </span>
                          </div>
                        ) : (
                          <>
                            <div className="text-right tabular-nums">
                              <div className="text-sm font-semibold">
                                {item.close !== null && item.close !== undefined
                                  ? fmtNum(item.close, item.kind === 'etf' ? 3 : 2)
                                  : '—'}
                              </div>
                              {item.pct_chg !== null && item.pct_chg !== undefined && (
                                <div className={`text-xs font-medium ${pctColorClass(item.pct_chg)}`}>{fmtPct(item.pct_chg)}</div>
                              )}
                            </div>
                            <button
                              onClick={(e) => {
                                e.stopPropagation()
                                toggleWatchlist(item.code)
                              }}
                              title={watched ? '移出自选' : '加入自选'}
                              className={`p-1.5 rounded-lg border transition-colors ${
                                watched
                                  ? 'border-amber-400/50 bg-amber-500/10 text-amber-500'
                                  : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-amber-500'
                              }`}
                            >
                              <Star className={`w-3.5 h-3.5 ${watched ? 'fill-amber-500' : ''}`} />
                            </button>
                            <ArrowUpRight className="w-4 h-4 text-[var(--text-faint)]" />
                          </>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {/* Section 2: Flash News (7-day rolling archive + live feed) */}
          {shownNews.length > 0 && (
            <div className={shownMarket.length > 0 ? 'border-t border-[var(--border-strong)]' : ''}>
              <div className="px-4 py-1.5 text-[11px] font-semibold text-[var(--text-muted)] bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)] flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5">
                  <Newspaper className="w-3.5 h-3.5 text-[var(--accent)]" />
                  {q.trim() ? '关联 7×24 快讯（近 7 日归档）' : '最新 7×24 快讯'}
                </span>
                <button
                  type="button"
                  onClick={() => openNewsInToolbox()}
                  className="text-[var(--accent)] hover:underline cursor-pointer"
                >
                  {q.trim() ? `在资讯雷达查全部「${q.trim()}」→` : '打开资讯雷达 →'}
                </button>
              </div>
              <div className="divide-y divide-[var(--border-subtle)]">
                {shownNews.map((nw, idx) => {
                  const rowIdx = newsOffset + idx
                  return (
                    <div
                      key={`news_${nw.id}_${idx}`}
                      onMouseEnter={() => setActiveIdx(rowIdx)}
                      onClick={() => pickRow({ kind: 'news', data: nw })}
                      className={`flex items-start justify-between gap-3 px-4 py-2.5 cursor-pointer transition-colors ${
                        rowIdx === activeIdx ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-subtle)]'
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap text-[11px]">
                          <span className="font-mono text-[var(--text-faint)]">{nw.time ? nw.time.slice(5, 16) : ''}</span>
                          <span className="px-1.5 py-0.2 rounded bg-blue-500/10 text-blue-600 dark:text-blue-300 font-medium">快讯</span>
                          {nw.matched_keyword && (
                            <span className="px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-600 dark:text-amber-300 font-medium">
                              命中：{nw.matched_keyword}
                            </span>
                          )}
                        </div>
                        <div className="text-xs sm:text-sm font-medium text-[var(--text-primary)] leading-snug line-clamp-2">
                          {nw.title}
                        </div>
                        {nw.summary && nw.summary !== nw.title && (
                          <div className="text-[11px] text-[var(--text-muted)] line-clamp-1">{nw.summary}</div>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation()
                            mineNews(nw)
                          }}
                          title="将此条快讯送入催化挖掘台做 AI 受益标的映射"
                          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg badge-accent text-[11px] font-semibold hover:bg-[var(--accent)] hover:text-white transition-colors cursor-pointer"
                        >
                          <Zap className="w-3 h-3" /> 挖掘
                        </button>
                        {nw.url && <ExternalLink className="w-3.5 h-3.5 text-[var(--text-faint)]" />}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>

        <div className="px-4 py-2 bg-[var(--bg-subtle)] border-t border-[var(--border-subtle)] flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
          <span>支持 A 股、宽基指数、全市场 ETF、可转债、申万行业、东财概念与近 7 日 7×24 快讯联动秒搜</span>
          <span className="shrink-0">↑↓ 选择 · Enter 直达 · Esc 关闭</span>
        </div>
      </div>
    </div>
  )
}
