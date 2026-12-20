import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Lock, Plus, X, Download, Save, RotateCcw, ChevronUp, ChevronDown, Columns3, Star, Filter, Trash2, Cloud, CheckSquare, CalendarPlus } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet } from '../lib/api'
import { fmtNum, pctColorClass } from '../lib/format'
import { matchesQuery } from '../lib/pinyinMatch'
import { useAutoRefresh } from '../lib/useAutoRefresh'

type FieldType = 'num' | 'enum' | 'multi' | 'bool'
interface FieldDef {
  key: string
  label: string
  group: string
  type: FieldType
  unit: string
  tier: 'free' | 'vip'
  digits: number | null
  hint: string
}
interface Cond {
  id: string
  field: string
  value: any
  mode?: 'any' | 'all'
}
interface SavedPreset {
  name: string
  conds: Omit<Cond, 'id'>[]
  exclude: { st: boolean; bj: boolean; new_days: number }
  sort?: { field: string; dir: 'asc' | 'desc' }
  cols?: string[]
  updated_at?: string
}
interface Meta {
  tier: 'free' | 'vip'
  logged_in: boolean
  limits: Record<'free' | 'vip', { max_conditions: number; max_rows: number; page_size: number; export: boolean; multi_concept: boolean; max_presets?: number }>
  fields: FieldDef[]
  default_columns: string[]
  enums: Record<string, string[]>
  sw_tree: Record<string, Record<string, string[]>>
  concepts: { name: string; count: number }[]
  info: { mode: string; data_date: string; quote_time?: string; rows: number }
}

const GROUP_ORDER = ['基础', '行业概念', '站内信号', '行情', '区间涨幅', '强度', '估值', '涨停']
const PCT_KEYS = new Set(['pct', 'pct_y', 'pct_2', 'ret_3', 'ret_5', 'ret_10', 'ret_20', 'ret_50', 'ret_60', 'ret_120', 'ret_250'])
const SAVED_KEY = 'chilam_v2_screener_saved'
const COLS_KEY = 'chilam_v2_screener_cols'

let _cid = 0
const nid = () => `c${Date.now().toString(36)}${(_cid++).toString(36)}`

const PRESETS: { name: string; desc: string; conds: Omit<Cond, 'id'>[] }[] = [
  { name: '放量大涨', desc: '涨幅≥5%、量比≥2、换手5–20%', conds: [{ field: 'pct', value: [5, null] }, { field: 'volume_ratio', value: [2, null] }, { field: 'turnover', value: [5, 20] }] },
  { name: '小市值活跃', desc: '流通市值≤50亿、换手≥8%、成交≥3亿', conds: [{ field: 'circ_mv_yi', value: [null, 50] }, { field: 'turnover', value: [8, null] }, { field: 'amount_yi', value: [3, null] }] },
  { name: '20日强势', desc: '20日涨幅≥30%、今日不跌', conds: [{ field: 'ret_20', value: [30, null] }, { field: 'pct', value: [0, null] }] },
  { name: '今日新进 RPS', desc: '今日初次入选 RPS 强势榜', conds: [{ field: 'rps_new_today', value: true }] },
  { name: '阶段新高突破', desc: '命中 60/120/250 日放量突破池且今日不跌', conds: [{ field: 'is_breakout', value: true }, { field: 'pct', value: [0, null] }] },
  { name: '站内战法共振', desc: '命中晚间六大战法池任一策略', conds: [{ field: 'in_strategy_pool', value: true }] },
  { name: '异动红线预警', desc: '明日涨停可触严重异动或今日压线', conds: [{ field: 'abnormal_alert', value: ['明日可触', '今日压线'] }] },
  { name: 'RPS 三线强势', desc: 'RPS50≥90、RPS120≥85、RPS250≥80', conds: [{ field: 'rps_50', value: [90, null] }, { field: 'rps_120', value: [85, null] }, { field: 'rps_250', value: [80, null] }] },
  { name: '连板接力', desc: '连板数≥2', conds: [{ field: 'limit_times', value: [2, null] }] },
  { name: '近期涨停活跃', desc: '近10日涨停≥2次', conds: [{ field: 'zt_10', value: [2, null] }] },
  { name: '低估高股息', desc: 'PE 0–15、股息率≥4%', conds: [{ field: 'pe_ttm', value: [0, 15] }, { field: 'dv_ttm', value: [4, null] }] },
  { name: '强势分歧低吸观察', desc: '昨日大涨≥5%、今日深水(-9%至-3%)、20日涨幅≥15%', conds: [{ field: 'pct_y', value: [5, null] }, { field: 'pct', value: [-9, -3] }, { field: 'ret_20', value: [15, null] }] },
  { name: '破净高股息小盘', desc: '流通市值≤80亿、PB<1、PE 0–20、股息率≥3%', conds: [{ field: 'circ_mv_yi', value: [null, 80] }, { field: 'pb', value: [0.01, 1] }, { field: 'pe_ttm', value: [0, 20] }, { field: 'dv_ttm', value: [3, null] }] },
]

function loadJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

async function postJSON(url: string, body: unknown, method: 'POST' | 'PUT' = 'POST') {
  const res = await fetch(url, {
    method,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  const data = await res.json().catch(() => ({}))
  return { ok: res.ok, status: res.status, data }
}

export function StockScreener() {
  const { openStock, watchlist, isWatched, toggleWatchlist, addWatchlistBatch, addReviewPlan, setAuthOpen, user, showToast } = useApp()
  const [urlParams] = useSearchParams()
  const [meta, setMeta] = useState<Meta | null>(null)
  const [metaErr, setMetaErr] = useState('')
  const [conds, setConds] = useState<Cond[]>([])
  const appliedUrlRef = useRef('')
  const [exclude, setExclude] = useState({ st: true, bj: false, new_days: 0 })
  const [watchlistOnly, setWatchlistOnly] = useState(false)
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<{ field: string; dir: 'asc' | 'desc' }>({ field: 'pct', dir: 'desc' })
  const [page, setPage] = useState(1)
  const [res, setRes] = useState<any>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState<{ msg: string; vip?: boolean } | null>(null)
  const [adding, setAdding] = useState(false)
  const [colsOpen, setColsOpen] = useState(false)
  const [cols, setCols] = useState<string[]>(() => loadJSON<string[]>(COLS_KEY, []))
  const [saved, setSaved] = useState<SavedPreset[]>(() => loadJSON(SAVED_KEY, []))
  const [cloudSynced, setCloudSynced] = useState(false)
  const [selectedCodes, setSelectedCodes] = useState<string[]>([])
  const reqSeq = useRef(0)

  const loadMeta = useCallback(() => {
    apiGet<Meta>('/api/v2/screener/meta')
      .then((m) => {
        setMeta(m)
        setMetaErr('')
      })
      .catch((e) => setMetaErr(e?.message || '选股数据加载失败'))
  }, [])
  useEffect(() => {
    loadMeta()
  }, [loadMeta, user?.is_vip, user?.logged_in])

  // 支持从资金流/全局搜索通过 ?concept=xxx 或 ?sw_l2=xxx 带入条件
  useEffect(() => {
    if (!meta) return
    const concept = (urlParams.get('concept') || '').trim()
    const swL2 = (urlParams.get('sw_l2') || '').trim()
    const key = `${concept}|${swL2}`
    if (!key || key === '|' || appliedUrlRef.current === key) return
    appliedUrlRef.current = key
    const next: Cond[] = []
    if (concept) {
      const exact = meta.concepts.find((c) => c.name === concept) || meta.concepts.find((c) => c.name.includes(concept) || concept.includes(c.name))
      if (exact) {
        next.push({ id: nid(), field: 'concepts', value: [exact.name], mode: 'any' })
      } else {
        setQ(concept)
      }
    }
    if (swL2) {
      const allL2: string[] = []
      Object.values(meta.sw_tree || {}).forEach((l2Map) => allL2.push(...Object.keys(l2Map)))
      const exactL2 = allL2.find((x) => x === swL2) || allL2.find((x) => x.includes(swL2) || swL2.includes(x))
      if (exactL2) {
        next.push({ id: nid(), field: 'sw_l2', value: [exactL2] })
      }
    }
    if (next.length) {
      setConds(next)
      setPage(1)
    }
  }, [meta, urlParams])

  // 登录后拉取云端方案并与本地方案合并
  useEffect(() => {
    if (!user?.logged_in) {
      setCloudSynced(false)
      return
    }
    apiGet<{ ok: boolean; presets?: SavedPreset[] }>('/api/v2/screener/presets')
      .then((d) => {
        if (!d?.ok || !Array.isArray(d.presets)) return
        setCloudSynced(true)
        if (d.presets.length) {
          setSaved((prev) => {
            const byName = new Map<string, SavedPreset>()
            for (const p of d.presets!) byName.set(p.name, p)
            for (const p of prev) if (!byName.has(p.name)) byName.set(p.name, p)
            const merged = Array.from(byName.values()).slice(0, 20)
            localStorage.setItem(SAVED_KEY, JSON.stringify(merged))
            return merged
          })
        }
      })
      .catch(() => {})
  }, [user?.logged_in])

  const isVip = meta?.tier === 'vip'
  const limits = meta ? meta.limits[isVip ? 'vip' : 'free'] : null
  const maxPresets = limits?.max_presets ?? (isVip ? 20 : 3)
  const fieldMap = useMemo(() => Object.fromEntries((meta?.fields || []).map((f) => [f.key, f])) as Record<string, FieldDef>, [meta])
  const activeCols = useMemo(() => {
    const base = cols.length ? cols : meta?.default_columns || []
    return base.filter((k) => fieldMap[k])
  }, [cols, meta, fieldMap])

  const runQuery = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (!meta) return
      const seq = ++reqSeq.current
      if (!opts?.silent) setLoading(true)
      const body = {
        conditions: conds.map(({ field, value, mode }) => ({ field, value, mode })),
        exclude,
        watchlist_only: watchlistOnly,
        watchlist_codes: watchlistOnly ? watchlist : undefined,
        q,
        sort,
        page,
        page_size: limits?.page_size,
      }
      const r = await postJSON('/api/v2/screener/query', body).catch(() => ({ ok: false, status: 0, data: { error: '网络异常' } }))
      if (seq !== reqSeq.current) return
      if (r.ok) {
        setRes(r.data)
        setErr(null)
        if (!opts?.silent) setSelectedCodes([])
      } else {
        setErr({ msg: r.data?.error || `筛选失败 (${r.status})`, vip: !!r.data?.vip_required })
      }
      setLoading(false)
    },
    [meta, conds, exclude, watchlistOnly, watchlist, q, sort, page, limits?.page_size],
  )

  useEffect(() => {
    if (!meta) return
    const t = setTimeout(() => runQuery(), 350)
    return () => clearTimeout(t)
  }, [runQuery, meta])

  useAutoRefresh(() => {
    if (res?.info?.mode === 'live') return runQuery({ silent: true })
  }, 30_000, res?.info?.mode === 'live')

  const updateCond = (id: string, patch: Partial<Cond>) => {
    setConds((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch } : c)))
    setPage(1)
  }
  const removeCond = (id: string) => {
    setConds((cs) => cs.filter((c) => c.id !== id))
    setPage(1)
  }
  const addCond = (f: FieldDef) => {
    setAdding(false)
    if (f.tier === 'vip' && !isVip) {
      setErr({ msg: `「${f.label}」为会员专属筛选条件。`, vip: true })
      return
    }
    if (limits && conds.length >= limits.max_conditions) {
      setErr({ msg: `免费版最多 ${limits.max_conditions} 个条件，开通会员可不限条件数。`, vip: !isVip })
      return
    }
    const init = f.type === 'num' ? [null, null] : f.type === 'bool' ? true : []
    setConds((cs) => [...cs, { id: nid(), field: f.key, value: init, mode: 'any' }])
    setPage(1)
  }
  const applyPreset = (p: { conds: Omit<Cond, 'id'>[]; exclude?: typeof exclude; sort?: { field: string; dir: 'asc' | 'desc' }; cols?: string[] }) => {
    const locked = p.conds.filter((c) => fieldMap[c.field]?.tier === 'vip')
    if (!isVip && locked.length) {
      setErr({ msg: `该模板包含会员条件：${locked.map((c) => fieldMap[c.field]?.label).join('、')}。`, vip: true })
      return
    }
    setConds(p.conds.map((c) => ({ ...c, id: nid(), value: Array.isArray(c.value) ? [...c.value] : c.value })))
    if (p.exclude) setExclude(p.exclude)
    if (p.sort?.field) setSort(p.sort)
    if (p.cols?.length) {
      setCols(p.cols)
      localStorage.setItem(COLS_KEY, JSON.stringify(p.cols))
    }
    setPage(1)
  }
  const reset = () => {
    setConds([])
    setExclude({ st: true, bj: false, new_days: 0 })
    setWatchlistOnly(false)
    setQ('')
    setSort({ field: 'pct', dir: 'desc' })
    setPage(1)
  }
  const persistPresets = async (next: SavedPreset[], toastLabel: string) => {
    setSaved(next)
    localStorage.setItem(SAVED_KEY, JSON.stringify(next))
    if (user?.logged_in) {
      const r = await postJSON('/api/v2/screener/presets', { presets: next }, 'PUT').catch(() => ({ ok: false, status: 0, data: {} }))
      if (r.ok) {
        setCloudSynced(true)
        showToast(`${toastLabel}（已云端同步）`)
        return
      }
      if (r.data?.vip_required) {
        setErr({ msg: r.data.error || '方案数量已达上限', vip: true })
        return
      }
    }
    showToast(`${toastLabel}（已存本机）`)
  }
  const saveCurrent = async () => {
    if (!meta?.logged_in) {
      setErr({ msg: '登录后即可云端保存选股方案（免费 3 套，会员 20 套）。', vip: false })
      setAuthOpen(true)
      return
    }
    const name = window.prompt('方案名称（最多 24 字）', `方案 ${saved.length + 1}`)
    if (!name || !name.trim()) return
    const cleanName = name.trim().slice(0, 24)
    const exists = saved.some((s) => s.name === cleanName)
    if (!exists && saved.length >= maxPresets) {
      setErr({
        msg: isVip ? `最多保存 ${maxPresets} 套方案，请先删除旧方案。` : `免费版最多保存 ${maxPresets} 套选股方案，开通会员可存 20 套。`,
        vip: !isVip,
      })
      return
    }
    const entry: SavedPreset = {
      name: cleanName,
      conds: conds.map(({ field, value, mode }) => ({ field, value, mode })),
      exclude,
      sort,
      cols: activeCols,
      updated_at: new Date().toISOString().slice(0, 19),
    }
    const next = [entry, ...saved.filter((s) => s.name !== cleanName)].slice(0, maxPresets)
    await persistPresets(next, `已保存方案「${cleanName}」`)
  }
  const deleteSaved = async (name: string) => {
    const next = saved.filter((s) => s.name !== name)
    await persistPresets(next, `已删除方案「${name}」`)
  }
  const toggleSelectCode = (code: string) => {
    setSelectedCodes((prev) => (prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code]))
  }
  const pageCodes: string[] = useMemo(() => (res?.rows || []).map((r: any) => r.code), [res])
  const allPageSelected = pageCodes.length > 0 && pageCodes.every((c) => selectedCodes.includes(c))
  const toggleSelectAllPage = () => {
    if (allPageSelected) setSelectedCodes((prev) => prev.filter((c) => !pageCodes.includes(c)))
    else setSelectedCodes((prev) => Array.from(new Set([...prev, ...pageCodes])))
  }
  const batchAddWatchlist = async () => {
    const targets = selectedCodes.length ? selectedCodes : pageCodes.slice(0, 20)
    if (!targets.length) return
    await addWatchlistBatch(targets)
    setSelectedCodes([])
  }
  const toggleCol = (k: string) => {
    const base = activeCols.includes(k) ? activeCols.filter((c) => c !== k) : [...activeCols, k]
    setCols(base)
    localStorage.setItem(COLS_KEY, JSON.stringify(base))
  }
  const doExport = async () => {
    if (!isVip) {
      setErr({ msg: '导出 CSV 为会员专属功能。', vip: true })
      return
    }
    const r = await fetch('/api/v2/screener/export', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ conditions: conds.map(({ field, value, mode }) => ({ field, value, mode })), exclude, q, sort }),
    })
    if (!r.ok) {
      const d = await r.json().catch(() => ({}))
      setErr({ msg: d?.error || '导出失败', vip: !!d?.vip_required })
      return
    }
    const blob = await r.blob()
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `选股结果_${new Date().toISOString().slice(0, 10)}.csv`
    a.click()
    URL.revokeObjectURL(a.href)
  }
  const clickSort = (k: string) => {
    if (fieldMap[k]?.type !== 'num') return
    setSort((s) => (s.field === k ? { field: k, dir: s.dir === 'desc' ? 'asc' : 'desc' } : { field: k, dir: 'desc' }))
    setPage(1)
  }

  if (metaErr) return <div className="card p-6 text-sm text-[var(--text-muted)]">{metaErr}</div>
  if (!meta) return <div className="h-72 card animate-pulse" />

  const grouped = GROUP_ORDER.map((g) => [g, meta.fields.filter((f) => f.group === g)] as const).filter(([, fs]) => fs.length)
  const info = res?.info || meta.info
  const modeLabel = info?.mode === 'live' ? `盘中实时 · ${info.quote_time?.slice(11) || ''}` : `收盘数据 · ${fmtDate(info?.data_date)}`

  return (
    <div className="space-y-4">
      {/* 条件区 */}
      <div className="card p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Filter className="w-4 h-4 text-[var(--accent)]" />
            <span className="font-bold text-sm">条件选股</span>
            <span className={`text-[11px] px-2 py-0.5 rounded-md font-semibold ${info?.mode === 'live' ? 'badge-up' : 'bg-[var(--bg-muted)] text-[var(--text-muted)]'}`}>{modeLabel}</span>
            <span className={`text-[11px] px-2 py-0.5 rounded-md font-semibold ${isVip ? 'badge-accent' : 'bg-[var(--bg-muted)] text-[var(--text-secondary)]'}`}>
              {isVip ? '会员 · 全部条件' : `免费版 · 最多 ${limits?.max_conditions} 个条件 / ${limits?.max_rows} 条结果`}
            </span>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <button onClick={reset} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] hover:border-[var(--accent)]">
              <RotateCcw className="w-3.5 h-3.5" />
              清空
            </button>
            <button onClick={saveCurrent} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] hover:border-[var(--accent)]">
              {cloudSynced ? <Cloud className="w-3.5 h-3.5 text-[var(--accent)]" /> : <Save className="w-3.5 h-3.5" />}
              保存方案 ({saved.length}/{maxPresets})
            </button>
          </div>
        </div>

        {/* 模板 */}
        <div className="flex flex-wrap gap-1.5">
          {PRESETS.map((p) => {
            const locked = !isVip && p.conds.some((c) => fieldMap[c.field]?.tier === 'vip')
            return (
              <button
                key={p.name}
                title={p.desc}
                onClick={() => applyPreset(p)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs bg-[var(--bg-subtle)] border border-[var(--border-subtle)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
              >
                {p.name}
                {locked && <Lock className="w-3 h-3 text-amber-500" />}
              </button>
            )
          })}
          {saved.map((s) => (
            <span key={s.name} className="inline-flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-lg text-xs badge-accent">
              <button onClick={() => applyPreset(s)}>{s.name}</button>
              <button onClick={() => deleteSaved(s.name)} className="p-0.5 opacity-60 hover:opacity-100">
                <Trash2 className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>

        {/* 已选条件 */}
        <div className="space-y-2">
          {conds.map((c) => (
            <CondRow key={c.id} cond={c} field={fieldMap[c.field]} meta={meta} conds={conds} isVip={isVip} onChange={(p) => updateCond(c.id, p)} onRemove={() => removeCond(c.id)} />
          ))}
          <div className="relative">
            <button
              onClick={() => setAdding((v) => !v)}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--accent)] text-white"
            >
              <Plus className="w-3.5 h-3.5" />
              添加条件
            </button>
            {adding && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setAdding(false)} />
                <div className="absolute z-50 mt-2 w-[min(92vw,640px)] max-h-[55vh] overflow-y-auto p-3 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-lg space-y-2.5">
                  {grouped.map(([g, fs]) => (
                    <div key={g} className="flex flex-wrap items-start gap-1.5">
                      <span className="w-16 shrink-0 text-[11px] text-[var(--text-muted)] pt-1">{g}</span>
                      <div className="flex flex-wrap gap-1.5 flex-1">
                        {fs.map((f) => {
                          const locked = f.tier === 'vip' && !isVip
                          return (
                            <button
                              key={f.key}
                              title={f.hint}
                              onClick={() => addCond(f)}
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-xs border ${locked ? 'border-dashed border-amber-400/60 text-[var(--text-muted)]' : 'border-[var(--border-subtle)] hover:border-[var(--accent)] hover:text-[var(--accent)]'}`}
                            >
                              {f.label}
                              {locked && <Lock className="w-3 h-3 text-amber-500" />}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>

        {/* 过滤 */}
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-3 border-t border-[var(--border-subtle)] text-xs">
          <label className="inline-flex items-center gap-1.5">
            <input type="checkbox" checked={exclude.st} onChange={(e) => { setExclude({ ...exclude, st: e.target.checked }); setPage(1) }} />
            剔除 ST
          </label>
          <label className="inline-flex items-center gap-1.5">
            <input type="checkbox" checked={exclude.bj} onChange={(e) => { setExclude({ ...exclude, bj: e.target.checked }); setPage(1) }} />
            剔除北交所
          </label>
          <label className="inline-flex items-center gap-1.5">
            <input type="checkbox" checked={exclude.new_days > 0} onChange={(e) => { setExclude({ ...exclude, new_days: e.target.checked ? 60 : 0 }); setPage(1) }} />
            剔除上市不足 60 天
          </label>
          <label className="inline-flex items-center gap-1.5 font-medium text-[var(--accent)]">
            <input type="checkbox" checked={watchlistOnly} onChange={(e) => { setWatchlistOnly(e.target.checked); setPage(1) }} />
            仅看自选 ({watchlist.length})
          </label>
          <input
            value={q}
            onChange={(e) => { setQ(e.target.value); setPage(1) }}
            placeholder="结果内搜拼音 / 代码 / 名称"
            className="ml-auto px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] outline-none w-44"
          />
        </div>
      </div>

      {err && (
        <div className="card p-3 text-xs flex flex-wrap items-center justify-between gap-2 border-amber-400/50">
          <span className="text-[var(--text-secondary)]">{err.msg}</span>
          <div className="flex gap-2">
            {err.vip && !meta.logged_in && (
              <button onClick={() => setAuthOpen(true)} className="px-3 py-1 rounded-lg border border-[var(--border-strong)] font-semibold">登录</button>
            )}
            {err.vip && (
              <Link to="/watchlist?tab=membership" className="px-3 py-1 rounded-lg bg-[var(--accent)] text-white font-semibold">开通会员解锁</Link>
            )}
            <button onClick={() => setErr(null)} className="p-1"><X className="w-3.5 h-3.5" /></button>
          </div>
        </div>
      )}

      {/* 结果 */}
      <div className="card p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span>
            共命中 <strong className="text-[var(--accent)] text-sm">{res?.total ?? '—'}</strong> 只
            {res?.limited && (
              <span className="ml-2 text-amber-600">免费版显示前 {res.visible_total} 只，<Link to="/watchlist?tab=membership" className="underline">开通会员</Link>查看全部</span>
            )}
            {loading && <span className="ml-2 text-[var(--text-faint)]">筛选中…</span>}
          </span>
          <div className="flex flex-wrap gap-2 relative">
            <button
              onClick={batchAddWatchlist}
              disabled={!pageCodes.length}
              title={selectedCodes.length ? `将已勾选的 ${selectedCodes.length} 只加入自选` : '将本页前 20 只一键加入自选'}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] hover:border-[var(--accent)] disabled:opacity-40"
            >
              <CheckSquare className="w-3.5 h-3.5 text-amber-500" />
              {selectedCodes.length ? `加入自选 (${selectedCodes.length})` : '本页加自选'}
            </button>
            <button onClick={() => setColsOpen((v) => !v)} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] hover:border-[var(--accent)]">
              <Columns3 className="w-3.5 h-3.5" />
              显示列
            </button>
            <button onClick={doExport} className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] hover:border-[var(--accent)]">
              <Download className="w-3.5 h-3.5" />
              导出 CSV{!isVip && <Lock className="w-3 h-3 text-amber-500" />}
            </button>
            {colsOpen && (
              <>
                <div className="fixed inset-0 z-40" onClick={() => setColsOpen(false)} />
                <div className="absolute right-0 top-9 z-50 w-[min(92vw,520px)] max-h-[55vh] overflow-y-auto p-3 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-lg space-y-2">
                  {grouped.map(([g, fs]) => (
                    <div key={g} className="flex flex-wrap items-center gap-1.5">
                      <span className="w-16 text-[11px] text-[var(--text-muted)]">{g}</span>
                      {fs.filter((f) => f.type !== 'bool').map((f) => (
                        <button
                          key={f.key}
                          onClick={() => toggleCol(f.key)}
                          className={`px-2 py-0.5 rounded-md border ${activeCols.includes(f.key) ? 'badge-accent border-transparent' : 'border-[var(--border-subtle)] text-[var(--text-muted)]'}`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs tabular-nums whitespace-nowrap">
            <thead>
              <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                <th className="py-2 pr-2 w-7">
                  <input type="checkbox" checked={allPageSelected} onChange={toggleSelectAllPage} title="全选本页" />
                </th>
                <th className="py-2 pr-3 sticky left-0 bg-[var(--bg-surface)]">标的</th>
                {activeCols.map((k) => {
                  const f = fieldMap[k]
                  const sortable = f.type === 'num'
                  return (
                    <th key={k} onClick={() => clickSort(k)} className={`py-2 px-2 ${f.type === 'num' ? 'text-right' : ''} ${sortable ? 'cursor-pointer hover:text-[var(--accent)]' : ''}`}>
                      {f.label}
                      {f.unit && f.unit !== '%' ? <span className="text-[var(--text-faint)]">({f.unit})</span> : null}
                      {sort.field === k && (sort.dir === 'desc' ? <ChevronDown className="inline w-3 h-3" /> : <ChevronUp className="inline w-3 h-3" />)}
                    </th>
                  )
                })}
                <th className="py-2 text-right">自选</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {(res?.rows || []).map((r: any) => (
                <tr key={r.code} onClick={() => openStock(r.code)} className="hover:bg-[var(--bg-subtle)] cursor-pointer">
                  <td className="py-2 pr-2" onClick={(e) => e.stopPropagation()}>
                    <input type="checkbox" checked={selectedCodes.includes(r.code)} onChange={() => toggleSelectCode(r.code)} />
                  </td>
                  <td className="py-2 pr-3 sticky left-0 bg-[var(--bg-surface)]">
                    <div className="font-semibold text-[var(--text-primary)]">{r.name}</div>
                    <div className="flex items-center gap-1 flex-wrap">
                      <span className="text-[10px] font-mono text-[var(--text-muted)]">{r.code}</span>
                      {(r.signal_tags || []).slice(0, 2).map((t: string) => (
                        <span
                          key={t}
                          className={`text-[9px] px-1 py-0.2 rounded font-semibold ${t.startsWith('异动:') ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300' : 'bg-blue-500/12 text-blue-600 dark:text-blue-300'}`}
                        >
                          {t}
                        </span>
                      ))}
                    </div>
                  </td>
                  {activeCols.map((k) => (
                    <td key={k} className={`py-2 px-2 ${fieldMap[k].type === 'num' ? 'text-right' : 'text-[var(--text-secondary)]'}`}>
                      <Cell f={fieldMap[k]} v={r[k]} />
                    </td>
                  ))}
                  <td className="py-2 text-right">
                    <div className="inline-flex items-center gap-0.5">
                      <button
                        onClick={(e) => {
                          e.stopPropagation()
                          addReviewPlan({
                            code: r.code,
                            name: r.name,
                            source: '条件选股',
                            entry_price: typeof r.price === 'number' ? r.price : null,
                            note: (r.signal_tags || []).join(' / '),
                          })
                        }}
                        title="加入次日复盘跟踪计划"
                        className="p-1 text-[var(--text-faint)] hover:text-[var(--accent)]"
                      >
                        <CalendarPlus className="w-3.5 h-3.5" />
                      </button>
                      <button onClick={(e) => { e.stopPropagation(); toggleWatchlist(r.code) }} title="自选" className="p-1">
                        <Star className={`w-3.5 h-3.5 ${isWatched(r.code) ? 'fill-amber-500 text-amber-500' : 'text-[var(--text-faint)]'}`} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {res && !res.rows?.length && (
                <tr>
                  <td colSpan={activeCols.length + 3} className="py-10 text-center text-[var(--text-muted)]">没有符合条件的股票，试试放宽条件</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {res && res.pages > 1 && (
          <div className="flex items-center justify-end gap-2 text-xs">
            <button disabled={page <= 1} onClick={() => setPage(page - 1)} className="px-2.5 py-1 rounded-lg border border-[var(--border-strong)] disabled:opacity-40">上一页</button>
            <span>{res.page} / {res.pages}</span>
            <button disabled={page >= res.pages} onClick={() => setPage(page + 1)} className="px-2.5 py-1 rounded-lg border border-[var(--border-strong)] disabled:opacity-40">下一页</button>
          </div>
        )}
        <p className="text-[11px] text-[var(--text-faint)]">
          数据：Tushare 日线/每日指标/申万行业/东财概念（{fmtDate(meta.info?.data_date)} 收盘），盘中价格、涨幅、成交额、换手与区间涨幅按 30 秒行情快照实时重算；量比、自由流通换手、近 N 日涨停次数为收盘口径。仅供研究，不构成投资建议。
        </p>
      </div>
    </div>
  )
}

function fmtDate(d?: string) {
  if (!d || d.length < 8) return d || '—'
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`
}

function Cell({ f, v }: { f: FieldDef; v: any }) {
  if (f.type === 'num') {
    if (v === null || v === undefined) return <span className="text-[var(--text-faint)]">—</span>
    const txt = fmtNum(v, f.digits ?? 2)
    if (PCT_KEYS.has(f.key)) return <span className={`font-semibold ${pctColorClass(v)}`}>{v > 0 ? '+' : ''}{txt}%</span>
    return <span>{txt}{f.unit === '%' ? '%' : ''}</span>
  }
  if (f.key === 'concepts') {
    const arr: string[] = v || []
    return <span title={arr.join('、')}>{arr.slice(0, 3).join('、')}{arr.length > 3 ? ` 等${arr.length}个` : ''}</span>
  }
  if (f.key === 'limit_status' && v) {
    return <span className={`px-1.5 py-0.5 rounded font-semibold ${v === '涨停' ? 'badge-up' : v === '跌停' ? 'text-down' : 'text-signal'}`}>{v}</span>
  }
  if (f.key === 'abnormal_alert' && v) {
    return <span className={`px-1.5 py-0.5 rounded font-semibold ${v === '明日可触' ? 'bg-rose-500/15 text-rose-600 dark:text-rose-300' : v === '今日压线' ? 'bg-amber-500/15 text-amber-600 dark:text-amber-300' : 'bg-[var(--bg-muted)] text-[var(--text-secondary)]'}`}>{v}</span>
  }
  return <span>{v === true ? '是' : v === false ? '' : v || '—'}</span>
}

function CondRow({ cond, field, meta, conds, isVip, onChange, onRemove }: {
  cond: Cond
  field?: FieldDef
  meta: Meta
  conds: Cond[]
  isVip: boolean
  onChange: (p: Partial<Cond>) => void
  onRemove: () => void
}) {
  const val = cond.value
  const options = useMemo(() => {
    if (!field) return []
    if (field.key === 'sw_l1') return Object.keys(meta.sw_tree)
    if (field.key === 'sw_l2' || field.key === 'sw_l3') {
      const l1 = (conds.find((c) => c.field === 'sw_l1')?.value as string[]) || []
      const l2sel = (conds.find((c) => c.field === 'sw_l2')?.value as string[]) || []
      const out: string[] = []
      for (const [k1, v1] of Object.entries(meta.sw_tree)) {
        if (l1.length && !l1.includes(k1)) continue
        for (const [k2, v2] of Object.entries(v1)) {
          if (field.key === 'sw_l2') out.push(k2)
          else if (!l2sel.length || l2sel.includes(k2)) out.push(...v2)
        }
      }
      return Array.from(new Set(out))
    }
    if (field.key === 'concepts') return meta.concepts.map((c) => c.name)
    return meta.enums[field.key] || []
  }, [field, meta, conds])
  if (!field) return null

  return (
    <div className="flex flex-wrap items-center gap-2 p-2 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs">
      <span className="font-semibold min-w-[5.5rem]" title={field.hint}>{field.label}</span>
      {field.type === 'num' && (
        <>
          <NumInput value={val?.[0]} onChange={(x) => onChange({ value: [x, val?.[1] ?? null] })} placeholder="不限" />
          <span className="text-[var(--text-muted)]">至</span>
          <NumInput value={val?.[1]} onChange={(x) => onChange({ value: [val?.[0] ?? null, x] })} placeholder="不限" />
          {field.unit && <span className="text-[var(--text-muted)]">{field.unit}</span>}
        </>
      )}
      {field.type === 'bool' && (
        <select value={val ? '1' : '0'} onChange={(e) => onChange({ value: e.target.value === '1' })} className="px-2 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)]">
          <option value="1">是</option>
          <option value="0">否</option>
        </select>
      )}
      {(field.type === 'enum' || field.type === 'multi') && (
        <ChipPicker
          options={options}
          values={(val as string[]) || []}
          single={field.type === 'multi' && !isVip}
          onChange={(v) => onChange({ value: v })}
        />
      )}
      {field.type === 'multi' && isVip && (val?.length || 0) > 1 && (
        <select value={cond.mode || 'any'} onChange={(e) => onChange({ mode: e.target.value as any })} className="px-2 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)]">
          <option value="any">满足任一（并集）</option>
          <option value="all">同时满足（交集）</option>
        </select>
      )}
      <button onClick={onRemove} className="ml-auto p-1 text-[var(--text-muted)] hover:text-[var(--text-primary)]"><X className="w-3.5 h-3.5" /></button>
    </div>
  )
}

function NumInput({ value, onChange, placeholder }: { value: any; onChange: (v: number | null) => void; placeholder?: string }) {
  const [txt, setTxt] = useState(value ?? '')
  useEffect(() => setTxt(value ?? ''), [value])
  return (
    <input
      value={txt}
      inputMode="decimal"
      placeholder={placeholder}
      onChange={(e) => {
        const t = e.target.value
        setTxt(t)
        if (t.trim() === '') onChange(null)
        else if (!Number.isNaN(Number(t)) && t.trim() !== '-') onChange(Number(t))
      }}
      className="w-20 px-2 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] outline-none text-right"
    />
  )
}

function ChipPicker({ options, values, single, onChange }: { options: string[]; values: string[]; single?: boolean; onChange: (v: string[]) => void }) {
  const [kw, setKw] = useState('')
  const [open, setOpen] = useState(false)
  const filtered = useMemo(() => {
    const k = kw.trim()
    return options.filter((o) => !values.includes(o) && (!k || matchesQuery(k, o))).slice(0, 60)
  }, [options, values, kw])
  const pick = (o: string) => {
    onChange(single ? [o] : [...values, o])
    setKw('')
    setOpen(false)
  }
  return (
    <div className="relative flex flex-wrap items-center gap-1">
      {values.map((v) => (
        <span key={v} className="inline-flex items-center gap-0.5 pl-2 pr-1 py-0.5 rounded-md badge-accent">
          {v}
          <button onClick={() => onChange(values.filter((x) => x !== v))}><X className="w-3 h-3" /></button>
        </span>
      ))}
      <input
        value={kw}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onChange={(e) => { setKw(e.target.value); setOpen(true) }}
        placeholder={single && values.length ? '替换…' : '搜索选择…'}
        className="w-32 px-2 py-1 rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] outline-none"
      />
      {single && <span className="text-[10px] text-[var(--text-faint)] inline-flex items-center gap-0.5"><Lock className="w-3 h-3 text-amber-500" />多选需会员</span>}
      {open && filtered.length > 0 && (
        <div className="absolute z-30 top-8 left-0 w-56 max-h-64 overflow-y-auto rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] shadow-lg">
          {filtered.map((o) => (
            <button key={o} onMouseDown={(e) => e.preventDefault()} onClick={() => pick(o)} className="block w-full text-left px-2.5 py-1.5 hover:bg-[var(--bg-subtle)]">
              {o}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
