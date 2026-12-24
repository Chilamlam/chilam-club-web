/** Typed API client with in-RAM SWR TTL cache, ETag/304 support, in-flight dedup & local persistence. */

interface CacheEntry {
  data: any
  etag?: string
  expiresAt: number
}

const _getCache = new Map<string, CacheEntry>()
const _inFlight = new Map<string, Promise<any>>()

function _ttlForUrl(url: string): number {
  if (
    url.includes('refresh=1') ||
    url.includes('force=1') ||
    url.startsWith('/api/v2/auth/') ||
    url.startsWith('/api/v2/search') ||
    url.startsWith('/api/v2/desk/') ||
    url.startsWith('/api/v2/admin/') ||
    url.startsWith('/api/v2/member/') ||
    url.startsWith('/api/v2/screener/presets') ||
    url.startsWith('/api/v2/review/plans') ||
    url.startsWith('/api/v2/ai/')
  ) {
    return 0
  }
  if (
    url.startsWith('/api/v2/cockpit') ||
    url.startsWith('/api/v2/market') ||
    url.startsWith('/api/v2/resonance') ||
    url.startsWith('/api/v2/auction') ||
    url.startsWith('/api/v2/intraday-chart') ||
    url.startsWith('/api/v2/options/')
  ) {
    return 6_000
  }
  return 18_000
}

export function clearApiCache(prefix?: string) {
  if (!prefix) {
    _getCache.clear()
    return
  }
  for (const k of Array.from(_getCache.keys())) {
    if (k.startsWith(prefix)) _getCache.delete(k)
  }
}

export async function apiGet<T = any>(url: string): Promise<T> {
  const ttl = _ttlForUrl(url)
  const now = Date.now()
  const cached = _getCache.get(url)
  if (ttl > 0 && cached && now < cached.expiresAt) {
    return cached.data as T
  }

  const pending = _inFlight.get(url)
  if (pending) return pending as Promise<T>

  const headers: Record<string, string> = {}
  if (cached?.etag && !url.includes('refresh=1') && !url.includes('force=1')) {
    headers['If-None-Match'] = cached.etag
  }

  const req = (async () => {
    try {
      const res = await fetch(url, { credentials: 'include', headers })
      if (res.status === 304 && cached) {
        cached.expiresAt = Date.now() + Math.max(ttl, 5_000)
        return cached.data as T
      }
      if (!res.ok) {
        let msg = `请求失败 (${res.status})`
        try {
          const body = await res.json()
          if (body?.error) msg = body.error
        } catch {}
        throw new Error(msg)
      }
      const data = await res.json()
      const etag = res.headers.get('etag') || undefined
      if (ttl > 0 || etag) {
        if (_getCache.size > 160) {
          const firstKey = _getCache.keys().next().value
          if (firstKey !== undefined) _getCache.delete(firstKey)
        }
        _getCache.set(url, { data, etag, expiresAt: Date.now() + ttl })
      }
      return data as T
    } finally {
      _inFlight.delete(url)
    }
  })()

  _inFlight.set(url, req)
  return req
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
  if (url.startsWith('/api/v2/auth/') || url.startsWith('/api/v2/watchlist')) {
    clearApiCache()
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
