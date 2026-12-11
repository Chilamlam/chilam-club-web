import React, { createContext, useCallback, useContext, useEffect, useState } from 'react'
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
  vip_remaining_days?: number
  vip_expires_at?: string | null
  wx_bound?: boolean
  watchlist?: string[]
  plans?: Record<string, { name: string; months: number; price_cny: number }>
  supabase_ready?: boolean
}

interface AppContextValue {
  user: UserProfile | null
  refreshUser: () => Promise<void>
  watchlist: string[]
  isWatched: (code: string) => boolean
  toggleWatchlist: (code: string) => Promise<void>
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
  feedbackOpen: boolean
  setFeedbackOpen: (v: boolean) => void
  theme: 'light' | 'dark'
  toggleTheme: () => void
  toast: string | null
  showToast: (msg: string) => void
}

const AppContext = createContext<AppContextValue | null>(null)

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null)
  const [watchlist, setWatchlist] = useState<string[]>(() => loadLocalWatchlist())
  const [notes, setNotes] = useState<LocalResearchNote[]>(() => loadLocalNotes())
  const [drawerSymbol, setDrawerSymbol] = useState<string | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [authOpen, setAuthOpen] = useState(false)
  const [feedbackOpen, setFeedbackOpen] = useState(false)
  const [theme, setTheme] = useState<'light' | 'dark'>(() => loadTheme())
  const [toast, setToast] = useState<string | null>(null)

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2800)
  }, [])

  useEffect(() => {
    saveTheme(theme)
  }, [theme])

  const refreshUser = useCallback(async () => {
    try {
      const me = await apiGet<UserProfile>('/api/v2/auth/me')
      setUser(me)
      if (me.logged_in && Array.isArray(me.watchlist)) {
        const merged = Array.from(new Set([...me.watchlist, ...loadLocalWatchlist()]))
        setWatchlist(merged)
        saveLocalWatchlist(merged)
      }
    } catch {
      setUser({ logged_in: false, is_admin: false, is_vip: false })
    }
  }, [])

  useEffect(() => {
    refreshUser()
  }, [refreshUser])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen((v) => !v)
      } else if (e.key === 'Escape') {
        setSearchOpen(false)
        setDrawerSymbol(null)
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

  return (
    <AppContext.Provider
      value={{
        user,
        refreshUser,
        watchlist,
        isWatched,
        toggleWatchlist,
        notes,
        addNote,
        updateNoteStatus,
        deleteNote,
        drawerSymbol,
        openStock: (code: string) => setDrawerSymbol(code),
        closeStock: () => setDrawerSymbol(null),
        searchOpen,
        setSearchOpen,
        authOpen,
        setAuthOpen,
        feedbackOpen,
        setFeedbackOpen,
        theme,
        toggleTheme,
        toast,
        showToast,
      }}
    >
      {children}
      {toast && (
        <div className="fixed bottom-20 lg:bottom-6 left-1/2 -translate-x-1/2 z-[120] px-4 py-2 rounded-full text-sm font-medium bg-[#0f1d33] text-white shadow-lg border border-white/10">
          {toast}
        </div>
      )}
    </AppContext.Provider>
  )
}

export function useApp() {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error('useApp must be used inside AppProvider')
  return ctx
}
