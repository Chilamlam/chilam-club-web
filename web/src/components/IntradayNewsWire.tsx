import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  Newspaper,
  RefreshCw,
  Zap,
} from 'lucide-react'
import { apiGet } from '../lib/api'
import { useAutoRefresh } from '../lib/useAutoRefresh'

export interface FastNewsItem {
  id: string
  title: string
  summary?: string
  time: string
  url?: string
}

const MARKET_KEYWORDS = [
  '板块', '涨停', '跌停', '拉升', '走强', '跳水', '异动', 'ETF', '指数', '翻红', '大涨', '大跌',
  '主力', '资金', '净流入', '成交额', '放量', '冲高', '概念', '题材', '算力', '半导体', '芯片',
  '军工', '医药', '新能源', '光伏', '锂电', '机器人', 'AI', '人工智能', '中字头', '券商', '银行',
]

const POLICY_KEYWORDS = [
  '央行', '证监会', '财政部', '发改委', '工信部', '国务院', '降准', '降息', 'LPR', '美联储',
  '利率', '关税', '政策', '政治局', '会议', '印花税', '回购', '增持', '并购', '重组',
]

export function classifyNews(item: FastNewsItem, watchNames: string[]): {
  isWatch: boolean
  isPolicy: boolean
  isMarket: boolean
  matchedWatch?: string
} {
  const blob = `${item.title || ''} ${item.summary || ''}`
  const matchedWatch = watchNames.find((n) => n && n.length >= 2 && blob.includes(n))
  const isPolicy = POLICY_KEYWORDS.some((k) => blob.includes(k))
  const isMarket = MARKET_KEYWORDS.some((k) => blob.includes(k))
  return {
    isWatch: Boolean(matchedWatch),
    isPolicy,
    isMarket,
    matchedWatch,
  }
}

function fmtShortTime(raw: string): string {
  const s = String(raw || '').trim()
  if (s.length >= 19) return s.slice(11, 19)
  if (s.length >= 16) return s.slice(11, 16)
  return s
}

export function useIntradayNews(isLive: boolean, autoRefresh: boolean, enabled: boolean = true) {
  const [items, setItems] = useState<FastNewsItem[]>([])
  const [loading, setLoading] = useState(false)
  const [fetchedAt, setFetchedAt] = useState('')
  const [newIds, setNewIds] = useState<Set<string>>(() => new Set())
  const seenIdsRef = useRef<Set<string>>(new Set())
  const initializedRef = useRef(false)

  const refresh = useCallback(async (force = false, silent = false) => {
    if (!silent) setLoading(true)
    try {
      const res: any = await apiGet(`/api/v2/toolbox/news${force ? '?force=1' : ''}`)
      const list: FastNewsItem[] = Array.isArray(res?.items) ? res.items : []
      if (list.length) {
        if (initializedRef.current) {
          const fresh = new Set<string>()
          for (const it of list) {
            if (it.id && !seenIdsRef.current.has(it.id)) {
              fresh.add(it.id)
            }
          }
          if (fresh.size > 0) {
            setNewIds((prev) => new Set([...fresh, ...prev].slice(0, 12)))
          }
        } else {
          initializedRef.current = true
        }
        for (const it of list) {
          if (it.id) seenIdsRef.current.add(it.id)
        }
        setItems(list)
        setFetchedAt(String(res?.fetched_at || ''))
      }
    } catch {
      // Keep previous list on transient error
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!enabled) return
    refresh(false, false)
  }, [refresh, enabled])

  useAutoRefresh(() => refresh(false, true), 30_000, enabled && isLive && autoRefresh, 'news')

  return { items, loading, fetchedAt, newIds, refresh }
}

interface StripProps {
  items: FastNewsItem[]
  newIds: Set<string>
  watchNames: string[]
  onExpandFeed?: () => void
}

export function IntradayNewsStrip({ items, newIds, watchNames, onExpandFeed }: StripProps) {
  const topItems = useMemo(() => items.slice(0, 10), [items])
  const [idx, setIdx] = useState(0)
  const [paused, setPaused] = useState(false)

  useEffect(() => {
    setIdx(0)
  }, [topItems[0]?.id])

  useEffect(() => {
    if (paused || topItems.length <= 1) return
    const timer = window.setInterval(() => {
      setIdx((cur) => (cur + 1) % topItems.length)
    }, 6000)
    return () => window.clearInterval(timer)
  }, [paused, topItems.length])

  if (!topItems.length) return null
  const cur = topItems[idx % topItems.length]
  const cls = classifyNews(cur, watchNames)
  const isFresh = newIds.has(cur.id)

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="card px-3 py-1.5 flex items-center justify-between gap-2 text-xs overflow-hidden"
    >
      <div className="flex items-center gap-2 min-w-0 flex-1">
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-red-500/12 text-up text-[10px] font-bold shrink-0">
          <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
          快讯
        </span>
        <span className="font-mono text-[11px] text-[var(--text-muted)] shrink-0 tabular-nums">
          {fmtShortTime(cur.time)}
        </span>
        {isFresh && (
          <span className="px-1 py-0.5 rounded bg-[var(--accent)] text-white text-[9px] font-bold shrink-0">
            NEW
          </span>
        )}
        {cls.isWatch && (
          <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-semibold shrink-0">
            自选·{cls.matchedWatch}
          </span>
        )}
        {!cls.isWatch && cls.isPolicy && (
          <span className="px-1.5 py-0.5 rounded bg-red-500/10 text-up text-[10px] font-semibold shrink-0">
            政策
          </span>
        )}
        {!cls.isWatch && !cls.isPolicy && cls.isMarket && (
          <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)]/40 text-[var(--accent)] text-[10px] font-semibold shrink-0">
            盘面
          </span>
        )}
        <a
          href={cur.url || '#'}
          target="_blank"
          rel="noreferrer"
          className="truncate font-medium text-[var(--text-primary)] hover:text-[var(--accent)] transition-colors"
          title={cur.title}
        >
          {cur.title}
        </a>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <Link
          to={`/market?tab=mining&news_id=${encodeURIComponent(cur.id || '')}&title=${encodeURIComponent(cur.title || '')}`}
          className="hidden sm:inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] hover:bg-[var(--accent-soft)]/40 text-[10px] font-semibold text-[var(--accent)]"
          title="用 AI 拆解此条快讯关联的 A 股题材与龙头"
        >
          <Zap className="w-2.5 h-2.5" />
          AI挖题材
        </Link>
        <div className="inline-flex items-center gap-0.5 text-[var(--text-muted)]">
          <button
            onClick={() => setIdx((curIdx) => (curIdx - 1 + topItems.length) % topItems.length)}
            className="p-0.5 rounded hover:bg-[var(--bg-subtle)]"
            title="上一条"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <span className="text-[10px] font-mono tabular-nums">
            {(idx % topItems.length) + 1}/{topItems.length}
          </span>
          <button
            onClick={() => setIdx((curIdx) => (curIdx + 1) % topItems.length)}
            className="p-0.5 rounded hover:bg-[var(--bg-subtle)]"
            title="下一条"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
        {onExpandFeed && (
          <button
            onClick={onExpandFeed}
            className="text-[11px] font-semibold text-[var(--accent)] hover:underline ml-0.5"
          >
            电报流
          </button>
        )}
      </div>
    </div>
  )
}

interface FeedProps {
  items: FastNewsItem[]
  loading: boolean
  newIds: Set<string>
  watchNames: string[]
  onRefresh: () => void
  expanded: boolean
  onToggleExpand: () => void
}

export function IntradayNewsFeedCard({
  items,
  loading,
  newIds,
  watchNames,
  onRefresh,
  expanded,
  onToggleExpand,
}: FeedProps) {
  const [filter, setFilter] = useState<'all' | 'focus' | 'watch'>('all')

  const enriched = useMemo(
    () => items.map((it) => ({ item: it, cls: classifyNews(it, watchNames) })),
    [items, watchNames]
  )

  const focusCount = useMemo(
    () => enriched.filter((x) => x.cls.isMarket || x.cls.isPolicy || x.cls.isWatch).length,
    [enriched]
  )
  const watchCount = useMemo(() => enriched.filter((x) => x.cls.isWatch).length, [enriched])

  const visible = useMemo(() => {
    if (filter === 'focus') return enriched.filter((x) => x.cls.isMarket || x.cls.isPolicy || x.cls.isWatch)
    if (filter === 'watch') return enriched.filter((x) => x.cls.isWatch)
    return enriched
  }, [enriched, filter])

  return (
    <div className="card p-3.5 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1.5 font-bold text-sm text-[var(--text-primary)]">
            <Newspaper className="w-4 h-4 text-[var(--accent)]" />
            7×24 盘中实时快讯电报
          </span>
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/12 text-down font-semibold">
            30s 滚动刷新
          </span>
          <div className="flex items-center gap-1 text-[11px]">
            {([
              ['all', `全部 (${items.length})`],
              ['focus', `盘面/政策精选 (${focusCount})`],
              ...(watchNames.length ? ([['watch', `关联自选 (${watchCount})`]] as const) : []),
            ] as const).map(([k, lbl]) => (
              <button
                key={k}
                onClick={() => setFilter(k as any)}
                className={`px-2 py-0.5 rounded-md font-medium transition-colors ${
                  filter === k
                    ? 'bg-[var(--accent)] text-white font-semibold'
                    : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="flex items-center gap-1.5 text-[11px]">
          <button
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-[var(--border-subtle)] hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
          <button
            onClick={onToggleExpand}
            className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md border border-[var(--border-subtle)] hover:bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
          >
            {expanded ? '收起' : '展开'}
            {expanded ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>
          <Link to="/toolbox?tab=news" className="font-semibold text-[var(--accent)] hover:underline">
            7日归档 →
          </Link>
        </div>
      </div>

      {expanded && (
        <>
          {!visible.length ? (
            <div className="py-6 text-center text-xs text-[var(--text-muted)]">
              {loading ? '正在拉取最新实时快讯…' : '当前筛选条件下暂无快讯条目，可切换至「全部」。'}
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]/70 max-h-[268px] overflow-y-auto pr-1">
              {visible.slice(0, 30).map(({ item, cls }) => {
                const isFresh = newIds.has(item.id)
                return (
                  <div
                    key={item.id}
                    className={`py-2 flex items-start justify-between gap-3 text-xs transition-colors hover:bg-[var(--bg-subtle)]/60 px-1.5 rounded-lg ${
                      isFresh ? 'bg-[var(--accent-soft)]/15' : ''
                    }`}
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono text-[11px] text-[var(--text-muted)] tabular-nums shrink-0">
                          {fmtShortTime(item.time)}
                        </span>
                        {isFresh && (
                          <span className="px-1 py-0.2 rounded bg-[var(--accent)] text-white text-[9px] font-bold">
                            NEW
                          </span>
                        )}
                        {cls.isWatch && (
                          <span className="px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px] font-semibold">
                            自选·{cls.matchedWatch}
                          </span>
                        )}
                        {cls.isPolicy && (
                          <span className="px-1.5 py-0.2 rounded bg-red-500/10 text-up text-[10px] font-semibold">
                            政策
                          </span>
                        )}
                        {!cls.isPolicy && cls.isMarket && (
                          <span className="px-1.5 py-0.2 rounded bg-[var(--accent-soft)]/35 text-[var(--accent)] text-[10px] font-semibold">
                            盘面
                          </span>
                        )}
                      </div>
                      <div className="text-[var(--text-primary)] leading-snug font-medium">
                        {item.title}
                      </div>
                      {item.summary && (
                        <div className="text-[11px] text-[var(--text-muted)] line-clamp-1">{item.summary}</div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
                      <Link
                        to={`/market?tab=mining&news_id=${encodeURIComponent(item.id || '')}&title=${encodeURIComponent(item.title || '')}`}
                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] border border-[var(--border-subtle)] hover:border-[var(--accent)] text-[10px] font-semibold text-[var(--accent)]"
                        title="AI 拆解关联题材与受益股"
                      >
                        <Zap className="w-2.5 h-2.5" />
                        挖题材
                      </Link>
                      {item.url && (
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noreferrer"
                          className="p-1 rounded hover:bg-[var(--bg-muted)] text-[var(--text-muted)]"
                          title="查看原文"
                        >
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </>
      )}
    </div>
  )
}
