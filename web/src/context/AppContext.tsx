import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import {
  apiGet,
  apiSend,
  loadLocalNotes,
  loadLocalWatchlist,
  loadTheme,
  saveLocalNotes,
  saveLocalWatchlist,
  saveTheme,
  type LocalResearchNote,
} from '../lib/api'

export interface UserProfile {
  logged_in: boolean
  user_id?: number
  email?: string
  is_admin: boolean
  is_vip: boolean
  vip_tier?: 'free' | 'basic' | 'pro'
  vip_plan_name?: string
  vip_remaining_days?: number
  vip_expires_at?: string | null
  wx_bound?: boolean
  wx_uid_tail?: string
  watchlist?: string[]
  plans?: Record<string, { name: string; tier?: string; months: number; price_cny: number }>
  supabase_ready?: boolean
}

export interface StockAiTask {
  code: string
  name?: string
  loading: boolean
  startedAt?: number
  result?: any
  error?: string
  date?: string
}

const STOCK_AI_STORAGE_KEY = 'chilam_stock_ai_v1'

function todayKey(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function normCodeKey(code: string): string {
  return (code || '').trim().toUpperCase()
}

function loadSavedStockAi(): Record<string, StockAiTask> {
  try {
    const raw = localStorage.getItem(STOCK_AI_STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return {}
    const today = todayKey()
    const clean: Record<string, StockAiTask> = {}
    for (const [k, v] of Object.entries(parsed)) {
      const item = v as StockAiTask
      if (item && item.date === today && item.result?.analysis) {
        clean[k] = { ...item, loading: false, error: undefined }
      }
    }
    return clean
  } catch {
    return {}
  }
}

function persistStockAi(map: Record<string, StockAiTask>) {
  try {
    const today = todayKey()
    const toSave: Record<string, StockAiTask> = {}
    for (const [k, v] of Object.entries(map)) {
      if (v && v.result?.analysis) {
        toSave[k] = { code: v.code, name: v.name, loading: false, result: v.result, date: v.date || today }
      }
    }
    localStorage.setItem(STOCK_AI_STORAGE_KEY, JSON.stringify(toSave))
  } catch {}
}

export interface ReviewPlanItem {
  id: string
  code: string
  name: string
  source: string
  added_date: string
  entry_price?: number | null
  trigger_cond?: string
  invalid_cond?: string
  note?: string
  status: 'watching' | 'triggered' | 'invalidated' | 'closed'
  latest_price?: number | null
  today_pct?: number | null
  since_pct?: number | null
}

const REVIEW_PLANS_KEY = 'chilam_v2_review_plans'

function dedupWatchlist(codes: string[]): string[] {
  const byBare = new Map<string, string>()
  for (const raw of codes) {
    const norm = String(raw || '').trim().toUpperCase()
    if (!norm) continue
    const bare = norm.split('.')[0]
    const prev = byBare.get(bare)
    // Prefer suffixed form (e.g. 603259.SH over bare 603259)
    if (!prev || (!prev.includes('.') && norm.includes('.'))) {
      byBare.set(bare, norm)
    }
  }
  return Array.from(byBare.values())
}

function loadLocalReviewPlans(): ReviewPlanItem[] {
  try {
    const raw = localStorage.getItem(REVIEW_PLANS_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function saveLocalReviewPlans(plans: ReviewPlanItem[]) {
  try {
    localStorage.setItem(REVIEW_PLANS_KEY, JSON.stringify(plans))
  } catch {}
}

interface AppContextValue {
  user: UserProfile | null
  refreshUser: () => Promise<void>
  watchlist: string[]
  isWatched: (code: string) => boolean
  toggleWatchlist: (code: string) => Promise<void>
  addWatchlistBatch: (codes: string[]) => Promise<number>
  reviewPlans: ReviewPlanItem[]
  addReviewPlan: (item: { code: string; name?: string; source?: string; entry_price?: number | null; note?: string }) => Promise<void>
  updateReviewPlan: (id: string, patch: Partial<ReviewPlanItem>) => Promise<void>
  removeReviewPlan: (id: string) => Promise<void>
  refreshReviewPlans: () => Promise<void>
  notes: LocalResearchNote[]
  addNote: (note: Omit<LocalResearchNote, 'id' | 'createdAt' | 'status'>) => void
  updateNoteStatus: (id: string, status: LocalResearchNote['status']) => void
  deleteNote: (id: string) => void
  drawerSymbol: string | null
  openStock: (code: string) => void
  closeStock: () => void
  searchOpen: boolean
  setSearchOpen: (v: boolean) => void
  authOpen: boolean
  setAuthOpen: (v: boolean) => void
  passwordOpen: boolean
  setPasswordOpen: (v: boolean) => void
  feedbackOpen: boolean
  setFeedbackOpen: (v: boolean) => void
  wishOpen: boolean
  setWishOpen: (v: boolean) => void
  theme: 'light' | 'dark'
  toggleTheme: () => void
  toast: string | null
  showToast: (msg: string) => void
  getStockAi: (code: string) => StockAiTask | undefined
  runStockAi: (code: string, name?: string) => Promise<void>
  hydrateStockAi: (code: string) => Promise<void>
}

const AppContext = createContext<AppContextValue | null>(null)

/** Isolated overlay for toast & AI-ready banners so notifications trigger 0 re-renders across the app tree. */
function GlobalNotifications({ onOpenStock }: { onOpenStock: (code: string) => void }) {
  const [toast, setToast] = useState<string | null>(null)
  const [aiReadyNotice, setAiReadyNotice] = useState<{ code: string; name: string } | null>(null)

  useEffect(() => {
    const onToast = (e: Event) => {
      const msg = (e as CustomEvent<string>).detail
      if (!msg) return
      setToast(msg)
      window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2800)
    }
    const onAiReady = (e: Event) => {
      const detail = (e as CustomEvent<{ code: string; name: string }>).detail
      if (!detail?.code) return
      setAiReadyNotice(detail)
      window.setTimeout(() => setAiReadyNotice((cur) => (cur?.code === detail.code ? null : cur)), 9000)
    }
    window.addEventListener('chilam:toast', onToast)
    window.addEventListener('chilam:ai-ready', onAiReady)
    return () => {
      window.removeEventListener('chilam:toast', onToast)
      window.removeEventListener('chilam:ai-ready', onAiReady)
    }
  }, [])

  return (
    <>
      {aiReadyNotice && (
        <div className="fixed bottom-20 lg:bottom-6 right-4 sm:right-6 z-[125] flex items-center gap-3 px-4 py-3 rounded-xl bg-[#0f1d33] text-white shadow-2xl border border-blue-400/40 text-xs sm:text-sm">
          <span>
            ✅ <strong>{aiReadyNotice.name}</strong> AI 拆解已完成并已保存
          </span>
          <button
            onClick={() => {
              onOpenStock(aiReadyNotice.code)
              setAiReadyNotice(null)
            }}
            className="px-2.5 py-1 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white text-xs font-bold"
          >
            立即查看 →
          </button>
          <button
            onClick={() => setAiReadyNotice(null)}
            className="text-slate-400 hover:text-white text-xs px-1"
            aria-label="关闭提醒"
          >
            ✕
          </button>
        </div>
      )}
      {toast && (
        <div className="fixed bottom-20 lg:bottom-6 left-1/2 -translate-x-1/2 z-[120] px-4 py-2 rounded-full text-sm font-medium bg-[#0f1d33] text-white shadow-lg border border-white/10">
          {toast}
        </div>
      )}
    </>
  )
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null)
  const [watchlist, setWatchlist] = useState<string[]>(() => dedupWatchlist(loadLocalWatchlist()))
  const [reviewPlans, setReviewPlans] = useState<ReviewPlanItem[]>(() => loadLocalReviewPlans())
  const [notes, setNotes] = useState<LocalResearchNote[]>(() => loadLocalNotes())
  const [drawerSymbol, setDrawerSymbol] = useState<string | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [authOpen, setAuthOpen] = useState(false)
  const [passwordOpen, setPasswordOpen] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [wishOpen, setWishOpen] = useState(false)
  const [theme, setTheme] = useState<'light' | 'dark'>(() => loadTheme())
  const [stockAiMap, setStockAiMap] = useState<Record<string, StockAiTask>>(() => loadSavedStockAi())

  const showToast = useCallback((msg: string) => {
    window.dispatchEvent(new CustomEvent('chilam:toast', { detail: msg }))
  }, [])

  const getStockAi = useCallback(
    (code: string) => {
      const k = normCodeKey(code)
      return k ? stockAiMap[k] : undefined
    },
    [stockAiMap]
  )

  const hydrateStockAi = useCallback(async (code: string) => {
    const k = normCodeKey(code)
    if (!k) return
    let alreadyHave = false
    setStockAiMap((prev) => {
      if (prev[k]?.loading || prev[k]?.result?.analysis) alreadyHave = true
      return prev
    })
    if (alreadyHave) return
    try {
      const res: any = await apiGet(`/api/v2/ai/stock-cache/${encodeURIComponent(k)}`)
      if (res?.cached && res?.analysis) {
        setStockAiMap((prev) => {
          if (prev[k]?.loading) return prev
          const next = {
            ...prev,
            [k]: { code: k, name: res.name || k, loading: false, result: res, date: todayKey() },
          }
          persistStockAi(next)
          return next
        })
      }
    } catch {}
  }, [])

  const runStockAi = useCallback(
    async (code: string, name?: string) => {
      const k = normCodeKey(code)
      if (!k) return
      let skip = false
      setStockAiMap((prev) => {
        if (prev[k]?.loading) {
          skip = true
          return prev
        }
        return {
          ...prev,
          [k]: {
            ...(prev[k] || { code: k }),
            code: k,
            name: name || prev[k]?.name || k,
            loading: true,
            startedAt: Date.now(),
            error: undefined,
          },
        }
      })
      if (skip) return

      try {
        const res: any = await apiSend('/api/v2/ai/mine-stock', 'POST', { symbol: k, model_tier: 'flash' })
        const dispName = res?.name || name || k
        setStockAiMap((prev) => {
          const next = {
            ...prev,
            [k]: { code: k, name: dispName, loading: false, result: res, error: undefined, date: todayKey() },
          }
          persistStockAi(next)
          return next
        })
        window.dispatchEvent(new CustomEvent('chilam:ai-ready', { detail: { code: k, name: dispName } }))
      } catch (ex: any) {
        const msg = ex?.message || 'AI 龙头拆解失败，请稍后重试'
        setStockAiMap((prev) => ({
          ...prev,
          [k]: { ...(prev[k] || { code: k }), code: k, name: name || k, loading: false, error: msg },
        }))
      }
    },
    []
  )

  useEffect(() => {
    saveTheme(theme)
  }, [theme])

  const refreshUser = useCallback(async () => {
    try {
      const me = await apiGet<UserProfile>('/api/v2/auth/me')
      setUser(me)
      if (me.logged_in && Array.isArray(me.watchlist)) {
        const merged = dedupWatchlist([...me.watchlist, ...loadLocalWatchlist()])
        saveLocalWatchlist(merged)
        setWatchlist((prev) => (prev.length === merged.length && prev.every((v, i) => v === merged[i]) ? prev : merged))
      }
    } catch {
      setUser({ logged_in: false, is_admin: false, is_vip: false })
    }
  }, [])

  useEffect(() => {
    refreshUser()
  }, [refreshUser])

  // Single shared SSE push bridge: converts 18 req/min blind polling into 1 push channel (auto-fallback if unavailable)
  useEffect(() => {
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') return
    let es: EventSource | null = null
    let reconnectTimer: number | undefined

    const connect = () => {
      if (document.visibilityState !== 'visible' || es) return
      try {
        const src = new EventSource('/api/v2/stream', { withCredentials: true })
        es = src
        src.addEventListener('ready', () => {
          ;(window as any).__chilamSseConnected = true
        })
        src.addEventListener('tick', (ev: MessageEvent) => {
          try {
            const detail = JSON.parse(ev.data || '{}')
            window.dispatchEvent(new CustomEvent('chilam:live-tick', { detail }))
          } catch {}
        })
        src.onerror = () => {
          ;(window as any).__chilamSseConnected = false
          src.close()
          if (es === src) es = null
          if (document.visibilityState === 'visible') {
            reconnectTimer = window.setTimeout(connect, 10_000)
          }
        }
      } catch {
        ;(window as any).__chilamSseConnected = false
      }
    }

    const onVis = () => {
      if (document.visibilityState === 'visible') {
        connect()
      } else if (es) {
        ;(window as any).__chilamSseConnected = false
        es.close()
        es = null
      }
    }

    connect()
    document.addEventListener('visibilitychange', onVis)
    return () => {
      ;(window as any).__chilamSseConnected = false
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer)
      document.removeEventListener('visibilitychange', onVis)
      es?.close()
      es = null
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen((v) => !v)
      } else if (e.key === 'Escape') {
        setSearchOpen(false)
        setDrawerSymbol(null)
        setFeedbackOpen(false)
        setWishOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const isWatched = useCallback(
    (code: string) => {
      const norm = code.trim().toUpperCase()
      return watchlist.some((c) => c.toUpperCase() === norm || c.split('.')[0] === norm.split('.')[0])
    },
    [watchlist]
  )

  const toggleWatchlist = useCallback(
    async (code: string) => {
      const norm = code.trim().toUpperCase()
      if (!norm) return
      const exists = watchlist.some((c) => c.toUpperCase() === norm || c.split('.')[0] === norm.split('.')[0])
      const next = exists
        ? watchlist.filter((c) => c.toUpperCase() !== norm && c.split('.')[0] !== norm.split('.')[0])
        : [norm, ...watchlist].slice(0, 50)
      setWatchlist(next)
      saveLocalWatchlist(next)
      showToast(exists ? `已移出自选：${norm}` : `已加入自选：${norm}`)
      if (user?.logged_in && user?.supabase_ready) {
        try {
          await apiSend('/api/v2/watchlist', 'PUT', { codes: next })
        } catch {}
      }
    },
    [watchlist, user, showToast]
  )

  const addWatchlistBatch = useCallback(
    async (codes: string[]) => {
      const existingBare = new Set(watchlist.map((c) => c.trim().toUpperCase().split('.')[0]))
      const toAdd: string[] = []
      for (const raw of codes) {
        const norm = raw.trim().toUpperCase()
        const bare = norm.split('.')[0]
        if (!norm || existingBare.has(bare)) continue
        existingBare.add(bare)
        toAdd.push(norm)
      }
      if (!toAdd.length) {
        showToast('所选标的均已在自选股中')
        return 0
      }
      const next = [...toAdd, ...watchlist].slice(0, 100)
      setWatchlist(next)
      saveLocalWatchlist(next)
      showToast(`已批量加入自选：新增 ${toAdd.length} 只`)
      if (user?.logged_in && user?.supabase_ready) {
        try {
          await apiSend('/api/v2/watchlist', 'PUT', { codes: next })
        } catch {}
      }
      return toAdd.length
    },
    [watchlist, user, showToast]
  )

  const syncReviewPlansToCloud = useCallback(
    async (next: ReviewPlanItem[]) => {
      if (!user?.logged_in) return
      try {
        const res = await apiSend<{ ok: boolean; plans?: ReviewPlanItem[] }>('/api/v2/review/plans', 'PUT', { plans: next })
        if (res?.ok && Array.isArray(res.plans)) {
          setReviewPlans(res.plans)
          saveLocalReviewPlans(res.plans)
        }
      } catch {}
    },
    [user?.logged_in]
  )

  const refreshReviewPlans = useCallback(async () => {
    if (!user?.logged_in) return
    try {
      const res = await apiGet<{ ok: boolean; plans?: ReviewPlanItem[] }>('/api/v2/review/plans')
      if (res?.ok && Array.isArray(res.plans)) {
        const local = loadLocalReviewPlans()
        const byId = new Map<string, ReviewPlanItem>()
        for (const p of res.plans) byId.set(p.id, p)
        for (const p of local) if (!byId.has(p.id)) byId.set(p.id, p)
        const merged = Array.from(byId.values()).slice(0, 50)
        setReviewPlans(merged)
        saveLocalReviewPlans(merged)
      }
    } catch {}
  }, [user?.logged_in])

  // Review plans are loaded lazily when visiting /review (eliminates wasted homepage fetch on login)

  const addReviewPlan = useCallback(
    async (item: { code: string; name?: string; source?: string; entry_price?: number | null; note?: string }) => {
      const code = item.code.trim().toUpperCase()
      if (!code) return
      const today = new Date().toISOString().slice(0, 10)
      const bare = code.split('.')[0]
      const exists = reviewPlans.some((p) => p.code.split('.')[0] === bare && p.added_date === today)
      if (exists) {
        showToast(`${item.name || code} 已在今日复盘计划中`)
        return
      }
      const entry: ReviewPlanItem = {
        id: `${bare}_${today}`,
        code,
        name: item.name || code,
        source: item.source || '选股加入',
        added_date: today,
        entry_price: item.entry_price ?? null,
        trigger_cond: '',
        invalid_cond: '',
        note: item.note || '',
        status: 'watching',
      }
      const next = [entry, ...reviewPlans].slice(0, 50)
      setReviewPlans(next)
      saveLocalReviewPlans(next)
      showToast(`已加入次日复盘计划：${entry.name}`)
      await syncReviewPlansToCloud(next)
    },
    [reviewPlans, showToast, syncReviewPlansToCloud]
  )

  const updateReviewPlan = useCallback(
    async (id: string, patch: Partial<ReviewPlanItem>) => {
      const next = reviewPlans.map((p) => (p.id === id ? { ...p, ...patch } : p))
      setReviewPlans(next)
      saveLocalReviewPlans(next)
      await syncReviewPlansToCloud(next)
    },
    [reviewPlans, syncReviewPlansToCloud]
  )

  const removeReviewPlan = useCallback(
    async (id: string) => {
      const next = reviewPlans.filter((p) => p.id !== id)
      setReviewPlans(next)
      saveLocalReviewPlans(next)
      showToast('已移出复盘计划')
      await syncReviewPlansToCloud(next)
    },
    [reviewPlans, showToast, syncReviewPlansToCloud]
  )

  const addNote = useCallback(
    (note: Omit<LocalResearchNote, 'id' | 'createdAt' | 'status'>) => {
      const created: LocalResearchNote = {
        ...note,
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        status: '观察中',
        createdAt: new Date().toISOString().slice(0, 16).replace('T', ' '),
      }
      const next = [created, ...notes]
      setNotes(next)
      saveLocalNotes(next)
      showToast(`已保存研究笔记：${note.name || note.code}`)
    },
    [notes, showToast]
  )

  const updateNoteStatus = useCallback(
    (id: string, status: LocalResearchNote['status']) => {
      const next = notes.map((n) => (n.id === id ? { ...n, status } : n))
      setNotes(next)
      saveLocalNotes(next)
    },
    [notes]
  )

  const deleteNote = useCallback(
    (id: string) => {
      const next = notes.filter((n) => n.id !== id)
      setNotes(next)
      saveLocalNotes(next)
    },
    [notes]
  )

  const toggleTheme = useCallback(() => {
    setTheme((t) => (t === 'light' ? 'dark' : 'light'))
  }, [])

  const openStock = useCallback((code: string) => setDrawerSymbol(code), [])
  const closeStock = useCallback(() => setDrawerSymbol(null), [])

  const contextValue = useMemo<AppContextValue>(
    () => ({
      user,
      refreshUser,
      watchlist,
      isWatched,
      toggleWatchlist,
      addWatchlistBatch,
      reviewPlans,
      addReviewPlan,
      updateReviewPlan,
      removeReviewPlan,
      refreshReviewPlans,
      notes,
      addNote,
      updateNoteStatus,
      deleteNote,
      drawerSymbol,
      openStock,
      closeStock,
      searchOpen,
      setSearchOpen,
      authOpen,
      setAuthOpen,
      passwordOpen,
      setPasswordOpen,
      feedbackOpen,
      setFeedbackOpen,
      wishOpen,
      setWishOpen,
      theme,
      toggleTheme,
      toast: null,
      showToast,
      getStockAi,
      runStockAi,
      hydrateStockAi,
    }),
    [
      user,
      refreshUser,
      watchlist,
      isWatched,
      toggleWatchlist,
      addWatchlistBatch,
      reviewPlans,
      addReviewPlan,
      updateReviewPlan,
      removeReviewPlan,
      refreshReviewPlans,
      notes,
      addNote,
      updateNoteStatus,
      deleteNote,
      drawerSymbol,
      openStock,
      closeStock,
      searchOpen,
      authOpen,
      passwordOpen,
      feedbackOpen,
      wishOpen,
      theme,
      toggleTheme,
      showToast,
      getStockAi,
      runStockAi,
      hydrateStockAi,
    ]
  )

  return (
    <AppContext.Provider value={contextValue}>
      {children}
      <GlobalNotifications onOpenStock={openStock} />
    </AppContext.Provider>
  )
}

export function useApp() {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp must be used inside AppProvider')
  return ctx
}
