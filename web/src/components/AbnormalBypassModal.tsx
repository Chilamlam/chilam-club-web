import { useEffect, useState } from 'react'
import { X, TrendingUp, SlidersHorizontal, RefreshCw, AlertTriangle } from 'lucide-react'
import { apiGet } from '../lib/api'
import { fmtNum, fmtPct, pctColorClass } from '../lib/format'

export interface BypassStep {
  wait_days: number
  wait_end_price: number
  wait_cum_pct: number
  max_boards: number
  boards_capped?: boolean
  max_safe_pct: number
  max_safe_price: number
  from_now_pct: number
  blocking_rule: string
  blocking_base_date?: string
  note?: string
}

export interface BypassPlan {
  wait_pct: number
  index_pct?: number
  summary: string
  best_x: number
  improved: boolean
  base_boards: number
  base_safe_pct: number
  steps: BypassStep[]
}

export interface BypassStockTarget {
  code: string
  name: string
  board?: string
  asof?: string
  close?: number
  dev_10d?: number
  dev_30d?: number
  ord_cnt_10d?: number
  same_dir_limit?: number
  bypass?: Record<string, BypassPlan>
}

interface AbnormalBypassModalProps {
  stock: BypassStockTarget | null
  initialWaitPct?: number
  onClose: () => void
}

const WAIT_PRESETS = [
  { label: '平盘绕 0%', value: 0 },
  { label: '微跌 -1%', value: -1 },
  { label: '小跌压 -2%', value: -2 },
  { label: '压盘 -3%', value: -3 },
  { label: '中阴压 -4%', value: -4 },
  { label: '深压 -5%', value: -5 },
]

export function AbnormalBypassModal({
  stock,
  initialWaitPct = 0,
  onClose,
}: AbnormalBypassModalProps) {
  const [waitPct, setWaitPct] = useState<number>(initialWaitPct)
  const [customInput, setCustomInput] = useState<string>(String(initialWaitPct))
  const [indexPct, setIndexPct] = useState<number>(0)
  const [livePlan, setLivePlan] = useState<BypassPlan | null>(null)
  const [liveAsof, setLiveAsof] = useState<string>('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    setWaitPct(initialWaitPct)
    setCustomInput(String(initialWaitPct))
    setIndexPct(0)
    setLivePlan(null)
    setLiveAsof('')
    setError('')
  }, [stock?.code, initialWaitPct])

  const presetKey = Math.abs(waitPct) < 1e-6 ? '0' : String(waitPct)
  const precomputed = indexPct === 0 ? stock?.bypass?.[presetKey] || null : null

  useEffect(() => {
    if (!stock?.code) return
    if (precomputed) {
      setLivePlan(null)
      setError('')
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    setError('')
    const sp = new URLSearchParams({
      wait_pct: String(waitPct),
      index_pct: String(indexPct),
      max_wait: '5',
      name: stock.name || '',
    })
    apiGet<any>(`/api/v2/stocks/${encodeURIComponent(stock.code)}/abnormal-bypass?${sp.toString()}`)
      .then((res) => {
        if (cancelled) return
        if (res?.ok && res?.plan) {
          setLivePlan(res.plan)
          setLiveAsof(String(res.asof || ''))
        } else {
          setLivePlan(null)
          setError(res?.error || '推演失败，请稍后重试')
        }
      })
      .catch((e: any) => {
        if (!cancelled) {
          setLivePlan(null)
          setError(e?.message || '推演接口请求失败')
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [stock?.code, stock?.name, waitPct, indexPct, precomputed])

  if (!stock) return null

  const plan = precomputed || livePlan

  const applyCustomWait = () => {
    const val = Number(customInput)
    if (!Number.isFinite(val)) return
    const clamped = Math.max(-10, Math.min(5, Number(val.toFixed(1))))
    setWaitPct(clamped)
    setCustomInput(String(clamped))
  }

  return (
    <div
      className="fixed inset-0 z-[115] bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[88vh] rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <TrendingUp className="w-4 h-4 text-[var(--accent)]" />
              <h3 className="text-base font-bold">{stock.name} · 绕异动 / 压异动路径推演</h3>
              <span className="text-xs font-mono px-2 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-secondary)]">
                {stock.code}
              </span>
              {stock.board && (
                <span className="text-xs px-2 py-0.5 rounded badge-accent font-medium">{stock.board}</span>
              )}
            </div>
            <p className="text-[11px] text-[var(--text-muted)] mt-1">
              模拟先横盘或每日小跌压异动 X 个交易日，滚出早期低点基数或旧普通异动后，在不触发严重异动前提下最多可连封的涨停板数与安全空间。
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-muted)] text-[var(--text-muted)]"
            aria-label="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Controls */}
        <div className="px-5 py-3 bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)] space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs font-semibold text-[var(--text-secondary)] inline-flex items-center gap-1 mr-1">
                <SlidersHorizontal className="w-3.5 h-3.5" />
                绕异动方式：
              </span>
              {WAIT_PRESETS.map((p) => (
                <button
                  key={p.value}
                  onClick={() => {
                    setWaitPct(p.value)
                    setCustomInput(String(p.value))
                  }}
                  className={`px-2.5 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                    Math.abs(waitPct - p.value) < 1e-6
                      ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                      : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 text-xs">
              <span className="text-[var(--text-muted)]">自定义日涨跌</span>
              <input
                type="number"
                step="0.5"
                min="-10"
                max="5"
                value={customInput}
                onChange={(e) => setCustomInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') applyCustomWait()
                }}
                className="w-16 px-2 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-right font-mono text-xs"
              />
              <span className="text-[var(--text-muted)]">%</span>
              <button
                onClick={applyCustomWait}
                className="px-2 py-1 rounded-lg bg-[var(--bg-muted)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] font-semibold text-xs"
              >
                推演
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
            <div className="flex items-center gap-3 flex-wrap tabular-nums">
              {(liveAsof || stock.asof) && <span>基准日：<strong className="text-[var(--text-primary)]">{liveAsof || stock.asof}</strong></span>}
              {stock.close != null && <span>最新价：<strong className="text-[var(--text-primary)]">{fmtNum(stock.close, 2)}</strong></span>}
              {stock.dev_10d != null && <span>10日偏离：<strong className="text-up">{fmtPct(stock.dev_10d, 1, false)}</strong></span>}
              {stock.dev_30d != null && <span>30日偏离：<strong>{fmtPct(stock.dev_30d, 1, false)}</strong></span>}
              {stock.ord_cnt_10d != null && (
                <span>10日普通异动：<strong>{stock.ord_cnt_10d}/{stock.same_dir_limit || 4}次</strong></span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              <span>基准指数日假设：</span>
              {[-1, 0, 1].map((ix) => (
                <button
                  key={ix}
                  onClick={() => setIndexPct(ix)}
                  className={`px-2 py-0.5 rounded text-[11px] font-mono border ${
                    indexPct === ix
                      ? 'badge-accent border-[var(--accent)]/40 font-bold'
                      : 'bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)]'
                  }`}
                >
                  {ix === 0 ? '平盘 0%' : `${ix > 0 ? '+' : ''}${ix}%/日`}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {loading ? (
            <div className="py-12 text-center text-xs text-[var(--text-muted)] flex items-center justify-center gap-2">
              <RefreshCw className="w-4 h-4 animate-spin text-[var(--accent)]" />
              正在按交易所偏离规则推演未来 0~5 日绕异动阶梯…
            </div>
          ) : error ? (
            <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/25 text-xs text-up flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          ) : plan ? (
            <>
              {/* Headline expectation banner */}
              <div
                className={`p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 ${
                  plan.improved
                    ? 'bg-[var(--accent-soft)]/50 border-[var(--accent)]/35'
                    : 'bg-[var(--bg-subtle)] border-[var(--border-subtle)]'
                }`}
              >
                <div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    当前模拟口径：每日 {waitPct === 0 ? '平盘 0%' : `${waitPct > 0 ? '+' : ''}${waitPct}%`} 控盘 · 基准指数 {indexPct === 0 ? '0%' : `${indexPct > 0 ? '+' : ''}${indexPct}%/日`}
                  </div>
                  <div className="text-sm sm:text-base font-bold text-[var(--text-primary)] mt-0.5">
                    {plan.summary}
                  </div>
                </div>
                <span className="text-[11px] px-2.5 py-1 rounded-full bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)] font-medium">
                  {precomputed ? '⚡ 预计算秒开' : '🔄 实时推演'}
                </span>
              </div>

              {/* 0..5 Day Ladder Table */}
              <div className="overflow-x-auto border border-[var(--border-subtle)] rounded-xl">
                <table className="w-full text-xs sm:text-[13px] tabular-nums">
                  <thead>
                    <tr className="bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left text-xs">
                      <th className="py-2.5 px-3 font-medium">绕异动天数</th>
                      <th className="py-2.5 px-2 text-right font-medium">控盘后价位 / 累计</th>
                      <th className="py-2.5 px-2 text-right font-medium">最多可连板</th>
                      <th className="py-2.5 px-2 text-right font-medium">安全上涨空间</th>
                      <th className="py-2.5 px-2 text-right font-medium">相对今日总空间</th>
                      <th className="py-2.5 px-2 font-medium">瓶颈规则</th>
                      <th className="py-2.5 px-3 font-medium">窗口变化说明</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {plan.steps.map((s) => {
                      const isBest = plan.improved && s.wait_days === plan.best_x
                      return (
                        <tr
                          key={s.wait_days}
                          className={isBest ? 'bg-[var(--accent-soft)]/35 font-medium' : 'hover:bg-[var(--bg-subtle)]/60'}
                        >
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="flex items-center gap-1.5">
                              <span className="font-bold text-[var(--text-primary)]">
                                {s.wait_days === 0 ? '不绕（明日拉）' : `再绕 ${s.wait_days} 天`}
                              </span>
                              {isBest && (
                                <span className="text-[10px] px-1.5 py-0.5 rounded badge-accent font-bold">
                                  拐点
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-2 text-right whitespace-nowrap">
                            <div className="font-semibold">{fmtNum(s.wait_end_price, 2)}</div>
                            <div className={`text-[11px] ${pctColorClass(s.wait_cum_pct)}`}>
                              {s.wait_days === 0 ? '基准' : fmtPct(s.wait_cum_pct)}
                            </div>
                          </td>
                          <td className="py-2.5 px-2 text-right whitespace-nowrap">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded font-bold ${
                                s.max_boards >= 2
                                  ? 'badge-up'
                                  : s.max_boards === 1
                                  ? 'badge-signal'
                                  : 'bg-[var(--bg-muted)] text-[var(--text-secondary)]'
                              }`}
                            >
                              {s.boards_capped ? '3板+' : `${s.max_boards} 板`}
                            </span>
                          </td>
                          <td className="py-2.5 px-2 text-right whitespace-nowrap">
                            <div className="font-bold text-up">
                              {s.boards_capped ? `≥+${fmtNum(s.max_safe_pct, 1)}%` : `+${fmtNum(s.max_safe_pct, 1)}%`}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)]">至 {fmtNum(s.max_safe_price, 2)}</div>
                          </td>
                          <td className={`py-2.5 px-2 text-right whitespace-nowrap font-semibold ${pctColorClass(s.from_now_pct)}`}>
                            {fmtPct(s.from_now_pct, 1)}
                          </td>
                          <td className="py-2.5 px-2 whitespace-nowrap">
                            <div className="text-xs font-medium text-[var(--text-primary)]">{s.blocking_rule || '—'}</div>
                            {s.blocking_base_date && (
                              <div className="text-[10px] text-[var(--text-faint)]">基数 {s.blocking_base_date}</div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-xs text-[var(--text-secondary)]">{s.note || '—'}</td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>

              <div className="text-[11px] text-[var(--text-faint)] leading-relaxed">
                注：推演基于交易所公开偏离值公式（主板 10日100% / 30日200% / 10日4次20%异动；双创 10日3次30%；北交所 10日3次40%），已区分沪市（3日普通异动逐日偏离累加，且10日/30日严重异动独立重置）与深市（区间复利差值，触发严重异动同步清零）。超过3板统一以「3板+」封顶，仅作预期管理参考，不构成监管认定或交易建议。
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  )
}
