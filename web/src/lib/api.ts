/** Typed API client + local persistence for guest watchlist & research notes. */

export async function apiGet<T = any>(url: string): Promise<T> {
  const res = await fetch(url, { credentials: 'include' })
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`
    try {
      const body = await res.json()
      if (body?.error) msg = body.error
    } catch {}
    throw new Error(msg)
  }
  return res.json()
}

export async function apiSend<T = any>(url: string, method: 'POST' | 'PUT' | 'DELETE', body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: 'include',
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data?.error || `请求失败 (${res.status})`)
  }
  return data
}

const WL_KEY = 'chilam_v2_watchlist'
const NOTES_KEY = 'chilam_v2_notes'
const THEME_KEY = 'chilam_v2_theme'

export interface LocalResearchNote {
  id: string
  code: string
  name: string
  style: 'short' | 'trend' | 'fundamental'
  thesis: string
  targetUp?: string
  stopDown?: string
  reviewDate?: string
  status: '观察中' | '已执行' | '已结束'
  createdAt: string
}

export function loadLocalWatchlist(): string[] {
  try {
    const raw = localStorage.getItem(WL_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    if (Array.isArray(parsed)) return parsed.filter((x) => typeof x === 'string')
  } catch {}
  return []
}

export function saveLocalWatchlist(codes: string[]) {
  try {
    localStorage.setItem(WL_KEY, JSON.stringify(Array.from(new Set(codes)).slice(0, 50)))
  } catch {}
}

export function loadLocalNotes(): LocalResearchNote[] {
  try {
    const raw = localStorage.getItem(NOTES_KEY)
    const parsed = raw ? JSON.parse(raw) : null
    if (Array.isArray(parsed)) return parsed
  } catch {}
  return []
}

export function saveLocalNotes(notes: LocalResearchNote[]) {
  try {
    localStorage.setItem(NOTES_KEY, JSON.stringify(notes.slice(0, 200)))
  } catch {}
}

export function loadTheme(): 'light' | 'dark' {
  try {
    const t = localStorage.getItem(THEME_KEY)
    if (t === 'dark' || t === 'light') return t
  } catch {}
  return 'light'
}

export function saveTheme(theme: 'light' | 'dark') {
  try {
    localStorage.setItem(THEME_KEY, theme)
    document.documentElement.setAttribute('data-theme', theme)
  } catch {}
}
