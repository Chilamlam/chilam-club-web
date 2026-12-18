import React, { useEffect, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import { apiGet } from '../lib/api'
import { fmtPct, pctColorClass } from '../lib/format'

interface SearchItem {
  code: string
  name: string
  industry?: string
  kind?: string
  close?: number | null
  pct_chg?: number | null
  badges?: Array<{ label: string; tone?: string }>
}

interface StockSymbolInputProps {
  value: string
  onChange: (val: string) => void
  onSelect: (code: string, name?: string) => void
  placeholder?: string
  className?: string
}

/**
 * Smart stock/ETF/HK/US symbol input with real-time pinyin/name/code autocomplete
 * backed by /api/v2/search (supports 拼音首字母如 kly、全拼如 kailaiying、中文、代码、港美股).
 */
export function StockSymbolInput({
  value,
  onChange,
  onSelect,
  placeholder = '搜拼音首字母(kly)/全拼/中文/代码(002821/NVDA)',
  className = '',
}: StockSymbolInputProps) {
  const [items, setItems] = useState<SearchItem[]>([])
  const [open, setOpen] = useState(false)
  const [activeIdx, setActiveIdx] = useState(0)
  const [loading, setLoading] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const q = value.trim()
    if (!q) {
      setItems([])
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      setLoading(true)
      apiGet<{ items: SearchItem[] }>(`/api/v2/search?q=${encodeURIComponent(q)}&limit=10`)
        .then((res) => {
          if (cancelled) return
          const filtered = (res?.items || []).filter(
            (it) => it.kind !== 'industry' && it.kind !== 'concept'
          )
          setItems(filtered.slice(0, 8))
          setActiveIdx(0)
        })
        .catch(() => {
          if (!cancelled) setItems([])
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, 140)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [value])

  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      if (boxRef.current && !boxRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [])

  const pick = (item: SearchItem) => {
    onChange(`${item.name} ${item.code}`)
    setOpen(false)
    onSelect(item.code, item.name)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!open || !items.length) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      setActiveIdx((i) => (i + 1) % items.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      setActiveIdx((i) => (i - 1 + items.length) % items.length)
    } else if (e.key === 'Escape') {
      setOpen(false)
    } else if (e.key === 'Enter' && items[activeIdx]) {
      e.preventDefault()
      pick(items[activeIdx])
    }
  }

  return (
    <div ref={boxRef} className={`relative ${className}`}>
      <Search className="w-3.5 h-3.5 text-[var(--text-muted)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
      <input
        value={value}
        onFocus={() => {
          if (value.trim()) setOpen(true)
        }}
        onChange={(e) => {
          onChange(e.target.value)
          setOpen(true)
        }}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        autoComplete="off"
        className="w-full pl-8 pr-3 py-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs outline-none focus:border-[var(--accent)]"
      />
      {open && value.trim() && (items.length > 0 || loading) && (
        <div className="absolute left-0 right-0 top-full mt-1 z-50 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-lg overflow-hidden max-h-72 overflow-y-auto">
          {loading && items.length === 0 ? (
            <div className="px-3 py-2.5 text-xs text-[var(--text-muted)]">正在匹配股票（支持拼音首字母/全拼/中文/代码）…</div>
          ) : (
            items.map((it, idx) => (
              <button
                key={it.code}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault()
                  pick(it)
                }}
                onMouseEnter={() => setActiveIdx(idx)}
                className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-xs transition-colors ${
                  idx === activeIdx ? 'bg-[var(--accent-soft)]/50' : 'hover:bg-[var(--bg-subtle)]'
                }`}
              >
                <div className="min-w-0 flex items-center gap-2">
                  <span className="font-semibold text-[var(--text-primary)] truncate">{it.name}</span>
                  <span className="font-mono text-[11px] text-[var(--text-muted)] shrink-0">{it.code}</span>
                  {it.industry && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-muted)] truncate hidden sm:inline">
                      {it.industry}
                    </span>
                  )}
                </div>
                {it.pct_chg != null && (
                  <span className={`font-bold tabular-nums shrink-0 ${pctColorClass(it.pct_chg)}`}>
                    {fmtPct(it.pct_chg)}
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      )}
    </div>
  )
}
