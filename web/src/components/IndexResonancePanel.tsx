import { useEffect, useMemo, useState } from 'react'
import {
  Activity,
  ArrowDownRight,
  ArrowUpRight,
  Flame,
  Info,
  RefreshCw,
  Shield,
  Star,
  Zap,
} from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet } from '../lib/api'
import { fmtNum, fmtPct, fmtYi, pctColorClass } from '../lib/format'
import { useAutoRefresh } from '../lib/useAutoRefresh'

interface IndexResonancePanelProps {
  mode: 'intraday' | 'review'
  isLive?: boolean
  autoRefresh?: boolean
  compact?: boolean
}

function confidenceBadgeClass(level: string, dir: string) {
  if (level === 'L3') {
    return dir === 'up'
      ? 'bg-red-500/15 text-up border border-red-500/40 font-bold'
      : 'bg-emerald-500/15 text-down border border-emerald-500/40 font-bold'
  }
  if (level === 'L2') {
    return 'badge-signal font-semibold'
  }
  return 'bg-[var(--bg-muted)] text-[var(--text-secondary)] border border-[var(--border-subtle)] font-medium'
}

function confidenceLabel(level: string) {
  if (level === 'L3') return 'L3 强共振'
  if (level === 'L2') return 'L2 共振'
  return 'L1 单指数'
}

function statusPill(row: any, direction: string) {
  if (direction === 'up') {
    if (row.hit_limit_up_in_wave && row.still_sealed_latest) {
      return <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-red-500/15 text-up border border-red-500/30">区间封板·封死</span>
    }
    if (row.hit_limit_up_in_wave && !row.still_sealed_latest) {
      return <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold badge-signal">区间封板·后炸</span>
    }
    if (row.status_latest === 'U') {
      return <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold badge-up">当前封板</span>
    }
    if (row.status_latest === 'Z') {
      return <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-[var(--bg-muted)] text-[var(--text-muted)]">曾触涨停</span>
    }
    return <span className="text-[10px] text-[var(--text-faint)]">—</span>
  }
  if (row.hit_limit_down_in_wave) {
    return <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-500/15 text-down border border-emerald-500/30">区间跌停</span>
  }
  if (row.broken_in_wave) {
    return <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold badge-signal">脉冲炸板</span>
  }
  if (row.interval_pct > 0.15) {
    return (
      <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-red-500/10 text-up border border-red-500/25">
        {row.hit_limit_up_in_wave ? '逆势封板' : '逆势抗跌'}
      </span>
    )
  }
  return <span className="text-[10px] text-[var(--text-faint)]">—</span>
}

export function IndexResonancePanel({
  mode,
  isLive = false,
  autoRefresh = true,
  compact = false,
}: IndexResonancePanelProps) {
  const { openStock, isWatched, toggleWatchlist } = useApp()
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [selectedDate, setSelectedDate] = useState('')
  const [dirFilter, setDirFilter] = useState<'all' | 'up' | 'down'>('all')
  const [indexFilter, setIndexFilter] = useState<string>('')
  const [levelFilter, setLevelFilter] = useState<'all' | 'L2' | 'L3'>('all')
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null)
  const [carrierTab, setCarrierTab] = useState<'top' | 'sealed' | 'resilient'>('top')
  const [showMethod, setShowMethod] = useState(false)

  const load = async (force = false, silent = false) => {
    if (!silent) setLoading(true)
    try {
      const sp = new URLSearchParams()
      if (selectedDate) sp.set('date', selectedDate)
      if (dirFilter !== 'all') sp.set('direction', dirFilter)
      if (indexFilter) sp.set('index', indexFilter)
      if (levelFilter !== 'all') sp.set('min_level', levelFilter)
      if (force) sp.set('refresh', '1')
      const qs = sp.toString() ? `?${sp.toString()}` : ''
      const res = await apiGet(`/api/v2/resonance${qs}`)
      setData(res)
    } catch {
      // Keep previous data on transient error
    } finally {
      if (!silent) setLoading(false)
    }
  }

  useEffect(() => {
    load(false, false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate, dirFilter, indexFilter, levelFilter])

  useAutoRefresh(() => load(false, true), 30_000, mode === 'intraday' && isLive && autoRefresh)

  const events: any[] = useMemo(() => data?.events || [], [data])

  const activeEvent = useMemo(() => {
    if (!events.length) return null
    if (selectedEventId) {
      const found = events.find((e) => e.event_id === selectedEventId)
      if (found) return found
    }
    return events[0]
  }, [events, selectedEventId])

  // Reset carrier sub-tab cleanly when switching between up/down events
  useEffect(() => {
    if (!activeEvent) return
    if (activeEvent.direction === 'up' && carrierTab === 'resilient') {
      setCarrierTab('top')
    }
  }, [activeEvent?.event_id, activeEvent?.direction, carrierTab])

  const carrierRows: any[] = useMemo(() => {
    if (!activeEvent) return []
    if (activeEvent.direction === 'up') {
      if (carrierTab === 'sealed') return activeEvent.sealed_carriers || []
      return activeEvent.top_carriers || []
    }
    if (carrierTab === 'sealed') return activeEvent.limit_down_or_broken || []
    if (carrierTab === 'resilient') return activeEvent.resilient_carriers || []
    return activeEvent.top_carriers || []
  }, [activeEvent, carrierTab])

  const indexes: any[] = data?.indexes || []
  const summary = data?.summary || {}
  const method = data?.methodology || {}

  return (
    <div className="card p-4 space-y-3.5">
      {/* Header Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1.5 font-bold text-sm sm:text-base text-[var(--text-primary)]">
            <Activity className="w-4 h-4 text-[var(--accent)]" />
            宽基指数共振选股雷达
          </span>
          <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--text-muted)] tabular-nums">
            {data?.trade_date || '—'} · {data?.tape_minutes ? `已录 ${data.tape_minutes} 分钟` : data?.phase || '等待开盘'}
          </span>
          {summary.l3_events > 0 && (
            <span className="text-[11px] px-2 py-0.5 rounded-md badge-up font-bold tabular-nums">
              L3 强共振 {summary.l3_events} 次
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {mode === 'review' && data?.available_dates?.length > 0 && (
            <select
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="px-2.5 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-mono"
            >
              <option value="">最新交易日</option>
              {data.available_dates.map((d: string) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          )}
          <button
            onClick={() => setShowMethod((v) => !v)}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
          >
            <Info className="w-3 h-3" />
            口径
          </button>
          <button
            onClick={() => load(true, false)}
            disabled={loading}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] text-[11px] font-medium"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
            刷新
          </button>
        </div>
      </div>

      {/* Methodology Strip */}
      {showMethod && (
        <div className="p-3 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] space-y-1">
          <div><strong className="text-[var(--text-primary)]">波段窗口：</strong>{method.window || '1 分钟切片动态滚动聚合（2~8 分钟波段）'}</div>
          <div><strong className="text-[var(--text-primary)]">量能门槛：</strong>{method.volume_rule}</div>
          <div><strong className="text-[var(--text-primary)]">自适应动量：</strong>{method.momentum_rule}</div>
          <div><strong className="text-[var(--text-primary)]">共振分级：</strong>{method.confidence_rule}</div>
        </div>
      )}

      {/* 6 Broad-Base Index Interactive Filter Bar */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 tabular-nums">
        {indexes.map((idx: any) => {
          const active = indexFilter === idx.ts_code
          const hasPulse = (idx.up_pulses || 0) + (idx.down_pulses || 0) > 0
          return (
            <button
              key={idx.ts_code}
              onClick={() => setIndexFilter(active ? '' : idx.ts_code)}
              className={`text-left px-2.5 py-2 rounded-xl border transition-all ${
                active
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]/30 shadow-xs'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 hover:border-[var(--border-strong)]'
              }`}
              title={`点击筛选 ${idx.name} 相关脉冲（成分股 ${idx.constituent_count || '—'} 只）`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-xs font-semibold text-[var(--text-primary)] truncate">{idx.name}</span>
                {hasPulse && (
                  <span className="inline-flex items-center gap-0.5 text-[10px] font-bold">
                    {idx.up_pulses > 0 && <span className="text-up">↑{idx.up_pulses}</span>}
                    {idx.down_pulses > 0 && <span className="text-down">↓{idx.down_pulses}</span>}
                  </span>
                )}
              </div>
              <div className="mt-1 flex items-baseline justify-between gap-1">
                <span className={`text-sm font-bold ${pctColorClass(idx.pct_chg)}`}>
                  {idx.pct_chg != null ? fmtPct(idx.pct_chg) : '—'}
                </span>
                <span className="text-[10px] text-[var(--text-muted)]">
                  {idx.price != null ? fmtNum(idx.price, 1) : '待采'}
                </span>
              </div>
            </button>
          )
        })}
      </div>

      {/* Filter Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1 flex-wrap">
          {([
            ['all', `全部 (${summary.total_events || 0})`],
            ['up', `向上脉冲 (${summary.up_events || 0})`],
            ['down', `向下脉冲 (${summary.down_events || 0})`],
          ] as const).map(([k, lbl]) => (
            <button
              key={k}
              onClick={() => setDirFilter(k)}
              className={`px-2.5 py-1 rounded-lg font-medium transition-colors ${
                dirFilter === k
                  ? k === 'up'
                    ? 'badge-up font-semibold'
                    : k === 'down'
                    ? 'badge-down font-semibold'
                    : 'bg-[var(--accent)] text-white'
                  : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1">
          {([
            ['all', '全置信度'],
            ['L2', 'L2+ 共振'],
            ['L3', '仅 L3 强共振'],
          ] as const).map(([k, lbl]) => (
            <button
              key={k}
              onClick={() => setLevelFilter(k)}
              className={`px-2 py-1 rounded-lg text-[11px] font-medium border transition-colors ${
                levelFilter === k
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]/30 text-[var(--accent)] font-semibold'
                  : 'border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
              }`}
            >
              {lbl}
            </button>
          ))}
          {indexFilter && (
            <button
              onClick={() => setIndexFilter('')}
              className="px-2 py-1 rounded-lg text-[11px] text-[var(--accent)] hover:underline"
            >
              清除指数筛选
            </button>
          )}
        </div>
      </div>

      {/* Main Split: Pulse Timeline (Left) + Constituent Carriers (Right) */}
      {!events.length ? (
        <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-subtle)]/50 p-6 text-center space-y-1.5">
          <div className="text-sm font-semibold text-[var(--text-primary)]">
            {data?.tape_minutes > 0
              ? '当前筛选条件下暂未触发显著宽基放量脉冲'
              : '等待盘中 1 分钟切片采集启动'}
          </div>
          <p className="text-xs text-[var(--text-muted)] max-w-xl mx-auto leading-relaxed">
            {data?.tape_minutes > 0
              ? `今日已持续录制 ${data.tape_minutes} 分钟宽基与成分股切片（成分股覆盖 ${data.constituents_ready || 0}/6）。一旦任意宽基出现放量 ≥ 1.6x 且波动率标准化动量 ≥ 2.2σ 的向上/向下波段，将自动在此呈现并穿透对应情绪载体。`
              : '交易时段（09:30–11:30 / 13:00–15:00）盘中 30s 采集守护进程将自动记录 6 大宽基与成分股 1 分钟切片，盘中实时触发脉冲、盘后自动沉淀供复盘。'}
          </p>
        </div>
      ) : (
        <div className={`grid gap-3.5 ${compact ? 'xl:grid-cols-12' : 'lg:grid-cols-12'}`}>
          {/* Left: Pulse Timeline */}
          <div className={`${compact ? 'xl:col-span-5' : 'lg:col-span-5'} space-y-2 max-h-[540px] overflow-y-auto pr-0.5`}>
            {events.map((ev: any) => {
              const selected = activeEvent?.event_id === ev.event_id
              const isUp = ev.direction === 'up'
              const sealedCnt = (ev.sealed_carriers || []).length
              const ldCnt = (ev.limit_down_or_broken || []).length
              const resCnt = (ev.resilient_carriers || []).length
              return (
                <button
                  key={ev.event_id}
                  onClick={() => setSelectedEventId(ev.event_id)}
                  className={`w-full text-left p-3 rounded-xl border transition-all space-y-1.5 ${
                    selected
                      ? isUp
                        ? 'border-red-500/50 bg-red-500/[0.06] shadow-xs'
                        : 'border-emerald-500/50 bg-emerald-500/[0.06] shadow-xs'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 hover:border-[var(--border-strong)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 tabular-nums">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className={`inline-flex items-center gap-0.5 text-xs font-bold ${isUp ? 'text-up' : 'text-down'}`}>
                        {isUp ? <ArrowUpRight className="w-3.5 h-3.5" /> : <ArrowDownRight className="w-3.5 h-3.5" />}
                        {ev.t_start}–{ev.t_end}
                      </span>
                      <span className="text-[10px] text-[var(--text-muted)]">{ev.duration_min}m</span>
                      <span className={`text-[10px] px-1.5 py-0.5 rounded ${confidenceBadgeClass(ev.confidence_level, ev.direction)}`}>
                        {confidenceLabel(ev.confidence_level)} · {ev.confidence_score}
                      </span>
                      {ev.is_opening && (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-muted)]">开盘</span>
                      )}
                    </div>
                    <span className={`text-xs font-bold ${isUp ? 'text-up' : 'text-down'}`}>
                      {fmtPct(ev.lead_wave_pct)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium text-[var(--text-primary)] truncate">{ev.style_tag}</span>
                    <span className="text-[var(--text-muted)] shrink-0 tabular-nums">
                      均量 {ev.avg_vol_ratio}x · {ev.avg_price_z}σ
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-1 tabular-nums">
                    {(ev.indexes || []).map((p: any) => (
                      <span
                        key={p.index_code}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[10px]"
                      >
                        <span className="text-[var(--text-secondary)]">{p.index_name}</span>
                        <span className={`font-semibold ${isUp ? 'text-up' : 'text-down'}`}>{fmtPct(p.wave_pct)}</span>
                        <span className="text-[var(--text-faint)]">{p.avg_vol_ratio}x</span>
                      </span>
                    ))}
                  </div>

                  <div className="flex items-center gap-2 text-[10px] text-[var(--text-muted)] pt-0.5">
                    {isUp ? (
                      <>
                        <span className={sealedCnt > 0 ? 'text-up font-semibold' : ''}>
                          区间封板载体 {sealedCnt} 只
                        </span>
                        <span>·</span>
                        <span>成分样本 {ev.constituent_count || 0}</span>
                      </>
                    ) : (
                      <>
                        <span className={ldCnt > 0 ? 'text-down font-semibold' : ''}>
                          跌停/炸板 {ldCnt} 只
                        </span>
                        <span>·</span>
                        <span className={resCnt > 0 ? 'text-up font-semibold' : ''}>
                          逆势抗跌 {resCnt} 只
                        </span>
                      </>
                    )}
                  </div>
                </button>
              )
            })}
          </div>

          {/* Right: Carrier Table for Active Event */}
          {activeEvent && (
            <div className={`${compact ? 'xl:col-span-7' : 'lg:col-span-7'} rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3 flex flex-col gap-2.5`}>
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className={`text-sm font-bold ${activeEvent.direction === 'up' ? 'text-up' : 'text-down'}`}>
                      {activeEvent.t_start}–{activeEvent.t_end} {activeEvent.direction === 'up' ? '向上脉冲情绪载体' : '向下脉冲载体穿透'}
                    </span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded ${confidenceBadgeClass(activeEvent.confidence_level, activeEvent.direction)}`}>
                      {confidenceLabel(activeEvent.confidence_level)} · {activeEvent.confidence_score}分
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    参与宽基：{(activeEvent.indexes || []).map((p: any) => `${p.index_name}(${fmtPct(p.wave_pct)})`).join(' · ')}
                  </div>
                </div>

                {/* Carrier Sub-Tabs */}
                <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-muted)] text-[11px]">
                  {activeEvent.direction === 'up' ? (
                    <>
                      <button
                        onClick={() => setCarrierTab('top')}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-semibold transition-colors ${
                          carrierTab === 'top' ? 'bg-[var(--bg-surface)] text-up shadow-xs' : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        <Flame className="w-3 h-3" />
                        涨幅 Top 10
                      </button>
                      <button
                        onClick={() => setCarrierTab('sealed')}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-semibold transition-colors ${
                          carrierTab === 'sealed' ? 'bg-[var(--bg-surface)] text-up shadow-xs' : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        <Zap className="w-3 h-3" />
                        区间封板 ({(activeEvent.sealed_carriers || []).length})
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        onClick={() => setCarrierTab('top')}
                        className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                          carrierTab === 'top' ? 'bg-[var(--bg-surface)] text-down shadow-xs' : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        领跌 Top 10
                      </button>
                      <button
                        onClick={() => setCarrierTab('sealed')}
                        className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                          carrierTab === 'sealed' ? 'bg-[var(--bg-surface)] text-down shadow-xs' : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        跌停/炸板 ({(activeEvent.limit_down_or_broken || []).length})
                      </button>
                      <button
                        onClick={() => setCarrierTab('resilient')}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-semibold transition-colors ${
                          carrierTab === 'resilient' ? 'bg-[var(--bg-surface)] text-up shadow-xs' : 'text-[var(--text-secondary)]'
                        }`}
                      >
                        <Shield className="w-3 h-3" />
                        逆势抗跌 ({(activeEvent.resilient_carriers || []).length})
                      </button>
                    </>
                  )}
                </div>
              </div>

              {!carrierRows.length ? (
                <div className="py-8 text-center text-xs text-[var(--text-muted)]">
                  该波段下暂无符合此子分类的成分股标的。
                </div>
              ) : (
                <div className="overflow-x-auto max-h-[450px] overflow-y-auto">
                  <table className="w-full text-xs tabular-nums">
                    <thead className="sticky top-0 bg-[var(--bg-surface)] text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                      <tr>
                        <th className="text-left py-1.5 pl-1 font-medium">标的 / 行业</th>
                        <th className="text-left py-1.5 font-medium">所属宽基</th>
                        <th className="text-right py-1.5 font-medium">区间涨跌</th>
                        <th className="text-right py-1.5 font-medium">区间额</th>
                        <th className="text-right py-1.5 font-medium">{mode === 'review' ? '收盘涨跌' : '当前涨跌'}</th>
                        <th className="text-right py-1.5 pr-1 font-medium">载体状态</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]/70">
                      {carrierRows.map((r: any, idx: number) => {
                        const watched = isWatched(r.code)
                        return (
                          <tr
                            key={`${r.ts_code}-${idx}`}
                            onClick={() => openStock(r.code)}
                            className="hover:bg-[var(--bg-subtle)] cursor-pointer transition-colors"
                          >
                            <td className="py-2 pl-1">
                              <div className="flex items-center gap-1.5">
                                <button
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    toggleWatchlist(r.code)
                                  }}
                                  className="text-[var(--text-faint)] hover:text-amber-500"
                                  title={watched ? '移出自选' : '加入自选'}
                                >
                                  <Star className={`w-3.5 h-3.5 ${watched ? 'fill-amber-400 text-amber-400' : ''}`} />
                                </button>
                                <div>
                                  <div className="font-semibold text-[var(--text-primary)] leading-tight">{r.name}</div>
                                  <div className="text-[10px] text-[var(--text-muted)] font-mono">
                                    {r.code} · {r.industry}
                                  </div>
                                </div>
                              </div>
                            </td>
                            <td className="py-2">
                              <div className="flex flex-wrap gap-1">
                                {(r.indexes || []).slice(0, 2).map((iname: string) => (
                                  <span
                                    key={iname}
                                    className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[10px] text-[var(--text-secondary)]"
                                  >
                                    {iname}
                                  </span>
                                ))}
                              </div>
                            </td>
                            <td className={`py-2 text-right font-bold ${pctColorClass(r.interval_pct)}`}>
                              {fmtPct(r.interval_pct)}
                            </td>
                            <td className="py-2 text-right text-[var(--text-secondary)]">
                              {fmtYi(r.interval_amount_yi, 2)}
                            </td>
                            <td className={`py-2 text-right font-semibold ${pctColorClass(r.latest_pct)}`}>
                              {fmtPct(r.latest_pct)}
                            </td>
                            <td className="py-2 pr-1 text-right">
                              {statusPill(r, activeEvent.direction)}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
