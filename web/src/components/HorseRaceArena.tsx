import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Crown,
  Flame,
  Plus,
  RefreshCw,
  Settings2,
  Sparkles,
  Cloud,
  HardDrive,
  Star,
  X,
} from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet, apiSend } from '../lib/api'
import { useAutoRefresh } from '../lib/useAutoRefresh'
import { StockSymbolInput } from './StockSymbolInput'
import {
  MultiStockIntradayChart,
  type MultiStockSeriesItem,
} from './MultiStockIntradayChart'
import type { WatchlistQuickItem } from './IndexResonancePanel'

type ArenaTrack = 'high_board' | 'first_to_second' | 'hot_rank'

interface SavedStockPick {
  code: string
  name: string
}

interface HorseRaceArenaProps {
  mode: 'race' | 'custom'
  isLive?: boolean
  autoRefresh?: boolean
  compact?: boolean
  watchlistItems?: WatchlistQuickItem[]
}

const LS_F2S_KEY = 'chilam_v2_desk_f2s_picks'
const LS_CUSTOM_KEY = 'chilam_v2_desk_custom_compare'

function readLocalPicks(key: string): SavedStockPick[] {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((x) => x && typeof x.code === 'string' && x.code.trim())
      .slice(0, 5)
      .map((x) => ({ code: x.code.trim().toUpperCase(), name: String(x.name || x.code).trim() }))
  } catch {
    return []
  }
}

function writeLocalPicks(key: string, items: SavedStockPick[]) {
  try {
    localStorage.setItem(key, JSON.stringify(items.slice(0, 5)))
  } catch {}
}

export function HorseRaceArena({
  mode,
  isLive = false,
  autoRefresh = true,
  compact = false,
  watchlistItems = [],
}: HorseRaceArenaProps) {
  const { user, showToast } = useApp()
  const isVip = Boolean(user?.logged_in && (user?.is_vip || user?.is_admin))

  const [track, setTrack] = useState<ArenaTrack>('high_board')
  const [raceData, setRaceData] = useState<any>(null)
  const [raceLoading, setRaceLoading] = useState(false)

  // User customizable picks
  const [f2sUseCustom, setF2sUseCustom] = useState(false)
  const [f2sPicks, setF2sPicks] = useState<SavedStockPick[]>(() => readLocalPicks(LS_F2S_KEY))
  const [customPicks, setCustomPicks] = useState<SavedStockPick[]>(() => readLocalPicks(LS_CUSTOM_KEY))
  const [f2sConfigOpen, setF2sConfigOpen] = useState(false)
  const [addInput, setAddInput] = useState('')
  const [cloudSynced, setCloudSynced] = useState(false)
  const [cloudSaving, setCloudSaving] = useState(false)

  // Batch chart state
  const [batchItems, setBatchItems] = useState<any[]>([])
  const [chartLoading, setChartLoading] = useState(false)

  // Load horse-race track metadata
  const loadRaceMeta = useCallback(async (force = false) => {
    setRaceLoading(true)
    try {
      const res = await apiGet<any>(`/api/v2/cockpit/horse-race${force ? '?refresh=1' : ''}`)
      setRaceData(res)
    } catch {
      // Keep previous
    } finally {
      setRaceLoading(false)
    }
  }, [])

  useEffect(() => {
    loadRaceMeta(false)
  }, [loadRaceMeta])

  // Hydrate cloud preferences for VIP users only
  useEffect(() => {
    if (!isVip) {
      setCloudSynced(false)
      return
    }
    let cancelled = false
    apiGet<any>('/api/v2/desk/prefs')
      .then((res) => {
        if (cancelled || !res?.cloud_sync_enabled) return
        setCloudSynced(true)
        if (Array.isArray(res.first_to_second_picks) && res.first_to_second_picks.length > 0) {
          setF2sPicks(res.first_to_second_picks)
          writeLocalPicks(LS_F2S_KEY, res.first_to_second_picks)
        }
        if (Array.isArray(res.custom_compare) && res.custom_compare.length > 0) {
          setCustomPicks(res.custom_compare)
          writeLocalPicks(LS_CUSTOM_KEY, res.custom_compare)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [isVip])

  const persistPrefs = useCallback(
    async (nextF2s: SavedStockPick[], nextCustom: SavedStockPick[]) => {
      writeLocalPicks(LS_F2S_KEY, nextF2s)
      writeLocalPicks(LS_CUSTOM_KEY, nextCustom)
      if (!isVip) return
      setCloudSaving(true)
      try {
        const res = await apiSend<any>('/api/v2/desk/prefs', 'PUT', {
          first_to_second_picks: nextF2s,
          custom_compare: nextCustom,
        })
        if (res?.ok && res?.synced) {
          setCloudSynced(true)
        }
      } catch {
        // Local copy already saved
      } finally {
        setCloudSaving(false)
      }
    },
    [isVip]
  )

  // Determine active symbols + metadata for the current view
  const activeTargets = useMemo<
    Array<{ code: string; name: string; tag?: string; subTag?: string }>
  >(() => {
    if (mode === 'custom') {
      return customPicks.map((p) => ({ code: p.code, name: p.name, tag: '自选同屏' }))
    }
    if (!raceData) return []
    if (track === 'high_board') {
      return (raceData.high_board_default || []).slice(0, 5).map((x: any) => ({
        code: x.code,
        name: x.name,
        tag: x.tag || `${x.limit_times}板`,
        subTag: x.theme || `首封 ${String(x.first_time || '').slice(0, 5)}`,
      }))
    }
    if (track === 'first_to_second') {
      if (f2sUseCustom && f2sPicks.length > 0) {
        return f2sPicks.slice(0, 5).map((p) => ({
          code: p.code,
          name: p.name,
          tag: '自设1进2',
        }))
      }
      return (raceData.first_to_second_default || []).slice(0, 5).map((x: any) => ({
        code: x.code,
        name: x.name,
        tag: `首封 ${String(x.first_time || '').slice(0, 5)}`,
        subTag: x.theme || '昨日首板',
      }))
    }
    // hot_rank
    return (raceData.hot_rank?.top5 || []).slice(0, 5).map((x: any) => ({
      code: x.code,
      name: x.name,
      tag: `综合#${x.rank}`,
      subTag: (x.platforms || []).join('+'),
    }))
  }, [mode, track, raceData, f2sUseCustom, f2sPicks, customPicks])

  const symbolKey = activeTargets.map((t) => t.code).join(',')

  const loadBatchCharts = useCallback(
    async (force = false, silent = false) => {
      if (!symbolKey) {
        setBatchItems([])
        return
      }
      if (!silent) setChartLoading(true)
      try {
        const sp = new URLSearchParams({ symbols: symbolKey, period: 'min' })
        if (force) sp.set('refresh', '1')
        const res = await apiGet<any>(`/api/v2/intraday-chart/batch?${sp.toString()}`)
        const incoming: any[] = res?.items || []
        setBatchItems((prev) => {
          const prevMap = new Map(prev.map((x: any) => [String(x.symbol || '').toUpperCase(), x]))
          return incoming.map((it: any) => {
            const sym = String(it.symbol || '').toUpperCase()
            const old = prevMap.get(sym)
            if ((!it.points || it.points.length === 0) && old?.points?.length > 0) {
              return { ...it, points: old.points, prev_close: it.prev_close ?? old.prev_close, name: old.name || it.name }
            }
            return it
          })
        })
      } catch {
        // Keep previous
      } finally {
        if (!silent) setChartLoading(false)
      }
    },
    [symbolKey]
  )

  useEffect(() => {
    loadBatchCharts(false, false)
  }, [loadBatchCharts])

  useAutoRefresh(
    () => loadBatchCharts(false, true),
    30_000,
    Boolean(isLive && autoRefresh && symbolKey)
  )

  const chartSeries = useMemo<MultiStockSeriesItem[]>(() => {
    const bySym = new Map(batchItems.map((b: any) => [String(b.symbol || '').toUpperCase(), b]))
    return activeTargets.map((t) => {
      const b = bySym.get(t.code.toUpperCase()) || {}
      const resolvedName =
        b.name && String(b.name).toUpperCase() !== t.code.toUpperCase()
          ? b.name
          : t.name || t.code
      return {
        symbol: t.code,
        name: resolvedName,
        tag: t.tag,
        subTag: t.subTag,
        price: b.price,
        pct_chg: b.pct_chg,
        prev_close: b.prev_close,
        amount_yi: b.amount_yi,
        turnover: b.turnover,
        points: b.points || [],
      }
    })
  }, [activeTargets, batchItems])

  // Handlers for adding/removing stocks
  const addCustomStock = (code: string, name: string) => {
    const c = code.trim().toUpperCase()
    if (!c) return
    if (customPicks.some((x) => x.code === c)) {
      showToast(`${name || c} 已在同屏列表中`)
      return
    }
    if (customPicks.length >= 5) {
      showToast('自定义同屏最多同时叠加 5 只个股，请先移除 1 只')
      return
    }
    const next = [...customPicks, { code: c, name: name || c }]
    setCustomPicks(next)
    setAddInput('')
    persistPrefs(f2sPicks, next)
  }

  const removeCustomStock = (code: string) => {
    const next = customPicks.filter((x) => x.code !== code)
    setCustomPicks(next)
    persistPrefs(f2sPicks, next)
  }

  const toggleF2sPick = (code: string, name: string) => {
    const c = code.trim().toUpperCase()
    if (!c) return
    const exists = f2sPicks.some((x) => x.code === c)
    let next: SavedStockPick[]
    if (exists) {
      next = f2sPicks.filter((x) => x.code !== c)
    } else {
      if (f2sPicks.length >= 5) {
        showToast('自设一进二关注池最多选择 5 只')
        return
      }
      next = [...f2sPicks, { code: c, name: name || c }]
    }
    setF2sPicks(next)
    if (next.length > 0) setF2sUseCustom(true)
    persistPrefs(next, customPicks)
  }

  const hotSources: string[] = raceData?.hot_rank?.active_sources || []
  const allFirstBoards: any[] = raceData?.first_to_second || []

  return (
    <div className="space-y-3">
      {/* Sub-header & Track Switcher */}
      {mode === 'race' ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1 p-0.5 rounded-xl bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-xs">
            <button
              onClick={() => setTrack('high_board')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-semibold transition-colors ${
                track === 'high_board'
                  ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Crown className="w-3.5 h-3.5" />
              高标竞争
              {raceData?.max_height ? (
                <span className="text-[10px] opacity-75">
                  ({raceData.max_height}
                  {raceData.second_height ? `/${raceData.second_height}` : ''}板)
                </span>
              ) : null}
            </button>
            <button
              onClick={() => setTrack('first_to_second')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-semibold transition-colors ${
                track === 'first_to_second'
                  ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" />
              一进二大赛
            </button>
            <button
              onClick={() => setTrack('hot_rank')}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg font-semibold transition-colors ${
                track === 'hot_rank'
                  ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Flame className="w-3.5 h-3.5" />
              人气股大赛
            </button>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap text-xs">
            {track === 'first_to_second' && (
              <>
                <div className="inline-flex items-center p-0.5 rounded-lg bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-[11px]">
                  <button
                    onClick={() => setF2sUseCustom(false)}
                    className={`px-2 py-0.5 rounded-md font-medium ${
                      !f2sUseCustom
                        ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] font-semibold'
                        : 'text-[var(--text-muted)]'
                    }`}
                  >
                    默认首封前5
                  </button>
                  <button
                    onClick={() => {
                      setF2sUseCustom(true)
                      if (f2sPicks.length === 0) setF2sConfigOpen(true)
                    }}
                    className={`px-2 py-0.5 rounded-md font-medium ${
                      f2sUseCustom
                        ? 'bg-[var(--bg-surface)] text-[var(--accent)] font-semibold'
                        : 'text-[var(--text-muted)]'
                    }`}
                  >
                    我的关注 ({f2sPicks.length}/5)
                  </button>
                </div>
                <button
                  onClick={() => setF2sConfigOpen((v) => !v)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] text-[11px] font-semibold"
                >
                  <Settings2 className="w-3 h-3" />
                  设置一进二
                </button>
              </>
            )}

            {track === 'hot_rank' && hotSources.length > 0 && (
              <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-muted)] text-[var(--text-secondary)]">
                已融合：{hotSources.join(' · ')}
              </span>
            )}

            <button
              onClick={() => {
                loadRaceMeta(true)
                loadBatchCharts(true, false)
              }}
              disabled={chartLoading || raceLoading}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-subtle)] text-[11px] font-medium text-[var(--text-secondary)]"
            >
              <RefreshCw className={`w-3 h-3 ${chartLoading || raceLoading ? 'animate-spin' : ''}`} />
              刷新
            </button>
          </div>
        </div>
      ) : (
        /* Custom 5-stock overlay controls */
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-1 min-w-[220px] max-w-md">
              <div className="flex-1">
                <StockSymbolInput
                  value={addInput}
                  onChange={setAddInput}
                  onSelect={(code, name) => addCustomStock(code, name || code)}
                  placeholder="搜索代码 / 名称 / 拼音加入同屏（最多5只）…"
                />
              </div>
              <span className="text-xs font-mono text-[var(--text-muted)] shrink-0">
                {customPicks.length} / 5
              </span>
            </div>

            <div className="flex items-center gap-2 text-[11px]">
              {isVip ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md badge-accent font-medium">
                  <Cloud className="w-3 h-3" />
                  {cloudSaving ? '同步中…' : cloudSynced ? '会员云端已同步' : '会员云端同步'}
                </span>
              ) : (
                <span
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--bg-muted)] text-[var(--text-muted)]"
                  title="升级付费会员后，自定义同屏与一进二关注池可跨设备云端同步"
                >
                  <HardDrive className="w-3 h-3" />
                  本地保存（会员可云端同步）
                </span>
              )}
              <button
                onClick={() => loadBatchCharts(true, false)}
                disabled={chartLoading}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-subtle)] font-medium text-[var(--text-secondary)]"
              >
                <RefreshCw className={`w-3 h-3 ${chartLoading ? 'animate-spin' : ''}`} />
                刷新
              </button>
            </div>
          </div>

          {/* Quick-add strip from Watchlist */}
          {watchlistItems.length > 0 && customPicks.length < 5 && (
            <div className="flex items-center gap-1.5 flex-wrap text-[11px]">
              <span className="text-[var(--text-muted)] inline-flex items-center gap-1">
                <Star className="w-3 h-3 text-amber-500" /> 自选快加：
              </span>
              {watchlistItems.slice(0, 8).map((w) => {
                const already = customPicks.some((p) => p.code === w.code.toUpperCase())
                return (
                  <button
                    key={w.code}
                    disabled={already}
                    onClick={() => addCustomStock(w.code, w.name || w.code)}
                    className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md border transition-colors ${
                      already
                        ? 'opacity-45 bg-[var(--bg-muted)] border-[var(--border-subtle)] cursor-default'
                        : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] hover:border-[var(--accent)] hover:text-[var(--accent)]'
                    }`}
                  >
                    <Plus className="w-2.5 h-2.5" />
                    {w.name || w.code}
                  </button>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* Expandable 1-to-2 custom picker drawer */}
      {mode === 'race' && track === 'first_to_second' && f2sConfigOpen && (
        <div className="p-3 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-2.5 text-xs">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="font-bold text-[var(--text-primary)]">
              提前设置关注的一进二机会（已选 {f2sPicks.length}/5）
            </div>
            <div className="flex items-center gap-2">
              {isVip ? (
                <span className="text-[11px] text-[var(--accent)] inline-flex items-center gap-1">
                  <Cloud className="w-3 h-3" /> 会员云端自动同步
                </span>
              ) : (
                <span className="text-[11px] text-[var(--text-muted)] inline-flex items-center gap-1">
                  <HardDrive className="w-3 h-3" /> 本地保存（会员可云端同步）
                </span>
              )}
              <button
                onClick={() => setF2sConfigOpen(false)}
                className="p-1 rounded hover:bg-[var(--bg-muted)] text-[var(--text-muted)]"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          <div className="max-w-sm">
            <StockSymbolInput
              value={addInput}
              onChange={setAddInput}
              onSelect={(code, name) => {
                toggleF2sPick(code, name || code)
                setAddInput('')
              }}
              placeholder="也可直接搜索任意股票加入一进二池…"
            />
          </div>

          {allFirstBoards.length > 0 && (
            <div className="space-y-1">
              <div className="text-[11px] text-[var(--text-muted)]">
                昨日首板池（按昨日涨停时间排序 · 点击勾选/取消）：
              </div>
              <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto pr-1">
                {allFirstBoards.slice(0, 40).map((s: any) => {
                  const selected = f2sPicks.some((p) => p.code === s.code)
                  return (
                    <button
                      key={s.code}
                      onClick={() => toggleF2sPick(s.code, s.name)}
                      className={`px-2 py-1 rounded-lg border text-[11px] transition-colors ${
                        selected
                          ? 'bg-[var(--accent)] text-white border-[var(--accent)] font-semibold'
                          : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--accent)]/50'
                      }`}
                    >
                      {s.name}
                      <span className="ml-1 opacity-75 font-mono text-[10px]">
                        {String(s.first_time || '').slice(0, 5)}
                      </span>
                    </button>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Multi-Stock Normalized Overlay Chart */}
      <MultiStockIntradayChart
        items={chartSeries}
        loading={chartLoading || (raceLoading && !raceData)}
        height={compact ? 256 : 290}
        emptyHint={
          mode === 'custom'
            ? '在上方搜索或点击自选股，最多加入 5 只标的同屏叠加查看分时强弱关系'
            : '当前赛道暂无标的，可点击右上角刷新或切换赛道'
        }
        onRemove={mode === 'custom' ? removeCustomStock : undefined}
      />
    </div>
  )
}
