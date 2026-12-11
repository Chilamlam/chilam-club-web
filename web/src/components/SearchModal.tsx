import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Search, Star, X, ArrowUpRight, Layers } from 'lucide-react'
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

export function SearchModal() {
  const { searchOpen, setSearchOpen, openStock, isWatched, toggleWatchlist } = useApp()
  const navigate = useNavigate()
  const [q, setQ] = useState('')
  const [items, setItems] = useState<SearchItem[]>([])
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
        const res = await apiGet<{ items: SearchItem[] }>(`/api/v2/search?q=${encodeURIComponent(q)}&limit=16`)
        if (!cancelled) {
          setItems(res.items || [])
          setActiveIdx(0)
        }
      } catch {
        if (!cancelled) setItems([])
      } finally {
        if (!cancelled) setLoading(false)
      }
    }, q ? 120 : 0)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [q, searchOpen])

  if (!searchOpen) return null

  const pick = (item: SearchItem | string) => {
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

  return (
    <div
      className="fixed inset-0 z-[100] bg-black/50 backdrop-blur-[2px] flex items-start justify-center pt-[10vh] px-4"
      onClick={() => setSearchOpen(false)}
    >
      <div
        className="w-full max-w-xl rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden"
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
                setActiveIdx((i) => Math.min(i + 1, Math.max(0, items.length - 1)))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setActiveIdx((i) => Math.max(i - 1, 0))
              } else if (e.key === 'Enter' && items[activeIdx]) {
                e.preventDefault()
                pick(items[activeIdx])
              }
            }}
            placeholder="输入股票、ETF、申万行业或概念拼音首字母（如 gzmt / ylqx / 医疗器械 / 600519）"
            className="w-full bg-transparent outline-none text-sm text-[var(--text-primary)] placeholder:text-[var(--text-faint)]"
          />
          <button
            onClick={() => setSearchOpen(false)}
            className="p-1 rounded-md hover:bg-[var(--bg-muted)] text-[var(--text-muted)]"
            aria-label="关闭搜索"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[60vh] overflow-y-auto divide-y divide-[var(--border-subtle)]">
          {loading && items.length === 0 && (
            <div className="py-10 text-center text-xs text-[var(--text-muted)]">正在检索全市场标的…</div>
          )}
          {!loading && items.length === 0 && (
            <div className="py-10 text-center text-xs text-[var(--text-muted)]">
              未找到匹配标的；可直接输入 6 位代码（如 600519）或美/港股代码回车查看实时行情
              {q.trim() && (
                <div className="mt-3">
                  <button
                    onClick={() => pick(q.trim().toUpperCase())}
                    className="px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white text-xs font-medium"
                  >
                    直查「{q.trim().toUpperCase()}」实时行情 →
                  </button>
                </div>
              )}
            </div>
          )}
          {items.map((item, idx) => {
            const isSector = item.kind === 'industry' || item.kind === 'concept'
            const watched = !isSector && isWatched(item.code)
            return (
              <div
                key={`${item.kind}_${item.code}`}
                onMouseEnter={() => setActiveIdx(idx)}
                onClick={() => pick(item)}
                className={`flex items-center justify-between gap-3 px-4 py-2.5 cursor-pointer transition-colors ${
                  idx === activeIdx ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-subtle)]'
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
                    <div className="flex items-center gap-2.5 tabular-nums">
                      {item.pct_chg !== null && item.pct_chg !== undefined && (
                        <span className={`text-xs font-bold ${pctColorClass(item.pct_chg)}`}>{fmtPct(item.pct_chg)}</span>
                      )}
                      <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] text-xs font-semibold">
                        <Layers className="w-3 h-3" /> 看成分股
                      </span>
                    </div>
                  ) : (
                    <>
                      <div className="text-right tabular-nums">
                        <div className="text-sm font-semibold">{fmtNum(item.close)}</div>
                        {item.pct_chg !== null && (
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

        <div className="px-4 py-2 bg-[var(--bg-subtle)] border-t border-[var(--border-subtle)] flex items-center justify-between text-[11px] text-[var(--text-muted)]">
          <span>支持沪深京 A 股、ETF、申万 124 行业与 400+ 概念板块拼音秒搜</span>
          <span>↑↓ 选择 · Enter 直达 K 线或成分股 · Esc 关闭</span>
        </div>
      </div>
    </div>
  )
}
