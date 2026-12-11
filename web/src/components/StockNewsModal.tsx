import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { X, Newspaper, FileText, ExternalLink, Zap } from 'lucide-react'
import { apiGet } from '../lib/api'

interface StockNewsModalProps {
  symbol: string | null
  stockName?: string
  onClose: () => void
}

export function StockNewsModal({ symbol, stockName, onClose }: StockNewsModalProps) {
  const navigate = useNavigate()
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!symbol) return
    let cancelled = false
    setLoading(true)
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

  const jumpToMine = (title: string, id?: string, time?: string) => {
    onClose()
    navigate(
      `/market?tab=mining&news_id=${encodeURIComponent(id || '')}&title=${encodeURIComponent(title)}&time=${encodeURIComponent(time || '')}`
    )
  }

  return (
    <div className="fixed inset-0 z-[110] bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="w-full max-w-2xl max-h-[85vh] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <Newspaper className="w-4 h-4 text-[var(--accent)]" />
              <h3 className="text-base font-bold">{titleName} · 近 7 日消息与公告回溯</h3>
              <span className="text-xs font-mono px-2 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-secondary)]">
                {data?.code || symbol}
              </span>
            </div>
            <p className="text-[11px] text-[var(--text-muted)] mt-1">
              按需直查交易所官方公告 + 站内轻量 7 日快讯本（零数据库负载）+ 一键全网外链检索，任意条目均可直接点「⚡ AI 归因」。
            </p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-[var(--bg-muted)] text-[var(--text-muted)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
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
                        <button
                          onClick={() => jumpToMine(n.title, `ann_${n.id}`, n.date)}
                          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg badge-accent hover:bg-[var(--accent)] hover:text-white text-[11px] font-semibold transition-colors"
                        >
                          <Zap className="w-3 h-3" /> AI 归因
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-[var(--bg-subtle)] text-xs text-[var(--text-muted)]">
                    近期暂无抓取到官方公告，可点击上方「巨潮官方公告」或「东方财富全网资讯」查看。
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
                        <button
                          onClick={() => jumpToMine(f.title, f.id, f.time)}
                          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg badge-accent hover:bg-[var(--accent)] hover:text-white text-[11px] font-semibold transition-colors"
                        >
                          <Zap className="w-3 h-3" /> AI 归因
                        </button>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-[var(--bg-subtle)] text-xs text-[var(--text-muted)]">
                    当前 7 日轻量快讯本中暂未直接匹配到「{titleName}」字样，可点击上方「财联社电报搜该股」或「东方财富全网资讯」全网回溯。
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
