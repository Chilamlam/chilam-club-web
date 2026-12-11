import { useEffect, useState } from 'react'
import { Zap, CheckCircle2, AlertTriangle, RefreshCw } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { fmtPct, pctColorClass } from '../lib/format'

interface StockAiPanelProps {
  code: string
  name?: string
  compact?: boolean
}

export function StockAiPanel({ code, name, compact = false }: StockAiPanelProps) {
  const { getStockAi, runStockAi, hydrateStockAi, openStock, setAuthOpen } = useApp()
  const task = getStockAi(code)
  const [elapsed, setElapsed] = useState(0)

  useEffect(() => {
    if (code) hydrateStockAi(code)
  }, [code, hydrateStockAi])

  useEffect(() => {
    if (!task?.loading || !task.startedAt) {
      setElapsed(0)
      return
    }
    setElapsed(Math.max(1, Math.floor((Date.now() - task.startedAt) / 1000)))
    const timer = window.setInterval(() => {
      setElapsed(Math.max(1, Math.floor((Date.now() - (task.startedAt || Date.now())) / 1000)))
    }, 1000)
    return () => window.clearInterval(timer)
  }, [task?.loading, task?.startedAt])

  if (!task || (!task.loading && !task.error && !task.result?.analysis)) {
    return null
  }

  return (
    <div className={`rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/45 space-y-2.5 text-xs ${compact ? 'p-3.5' : 'p-4 sm:p-5'}`}>
      {/* Loading state with live seconds + persistence reassurance */}
      {task.loading && (
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-bold text-[var(--accent)]">
              <Zap className="w-4 h-4 animate-pulse" />
              <span>AI 正在拆解「{name || code}」龙头定位与同逻辑扩散…</span>
            </div>
            <span className="font-mono text-xs font-semibold text-[var(--accent)] tabular-nums">已耗时 {elapsed}s</span>
          </div>
          <div className="h-1.5 rounded-full bg-[var(--bg-muted)] overflow-hidden">
            <div
              className="h-full bg-[var(--accent)] rounded-full transition-all duration-700"
              style={{ width: `${Math.min(92, 18 + elapsed * 10)}%` }}
            />
          </div>
          <p className="text-[11px] text-[var(--text-muted)]">
            💡 任务已在全局后台运行：<strong>你可以直接关闭抽屉或点「完整技术分析」看图</strong>，完成后会自动弹窗提醒并永久保留今日结果，绝不浪费额度。
          </p>
        </div>
      )}

      {/* Error state */}
      {!task.loading && task.error && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-up">
          <div className="flex items-center gap-1.5 font-medium">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{task.error}</span>
          </div>
          <div className="flex items-center gap-2">
            {task.error.includes('用完') && (
              <button
                onClick={() => setAuthOpen(true)}
                className="px-2.5 py-1 rounded-lg bg-[var(--accent)] text-white text-xs font-semibold"
              >
                登录解锁更多额度
              </button>
            )}
            <button
              onClick={() => runStockAi(code, name)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[var(--text-primary)] text-xs font-semibold"
            >
              <RefreshCw className="w-3 h-3" /> 重试
            </button>
          </div>
        </div>
      )}

      {/* Completed Result */}
      {!task.loading && task.result?.analysis && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2 py-0.5 rounded-md badge-up font-bold">{task.result.analysis.role_tag}</span>
              <span className="font-bold text-sm text-[var(--text-primary)]">
                {task.result.name || name || code} · AI 龙头定位与扩散拆解
              </span>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1 text-down font-medium">
                <CheckCircle2 className="w-3.5 h-3.5" />
                {task.result.quota_charged === false ? '已缓存回看(不扣次)' : '今日已保存(复看不扣次)'}
              </span>
              <span>
                {task.result.llm?.model}
                {task.result.llm?.seconds ? ` · ${task.result.llm.seconds}s` : ''}
                {task.result.quota?.stock_remaining !== undefined ? ` · 剩余 ${task.result.quota.stock_remaining} 次` : ''}
              </span>
            </div>
          </div>

          <p className="text-[13px] text-[var(--text-primary)] leading-relaxed">{task.result.analysis.role_reason}</p>
          <p className="text-xs text-[var(--text-secondary)] leading-relaxed">{task.result.analysis.price_structure}</p>

          {task.result.analysis.diffusion_clues?.length > 0 && (
            <div className="space-y-1.5 pt-1">
              <div className="font-bold text-[var(--accent)]">同逻辑扩散 / 补涨线索：</div>
              {task.result.analysis.diffusion_clues.map((c: any, idx: number) => (
                <div key={idx} className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] leading-relaxed">
                  <span className="font-semibold text-[var(--text-primary)]">{c.angle}：</span>
                  <span className="text-[var(--text-secondary)]">{c.logic}</span>
                  {c.peer_names?.length > 0 && (
                    <span className="ml-1 text-[var(--accent)] font-semibold">（{c.peer_names.join('、')}）</span>
                  )}
                </div>
              ))}
            </div>
          )}

          {task.result.peers?.length > 0 && (
            <div className="space-y-1.5 pt-0.5">
              <div className="text-[11px] font-semibold text-[var(--text-muted)]">同板块活跃对照（点击切换 K 线）：</div>
              <div className="flex flex-wrap gap-1.5">
                {task.result.peers.slice(0, 6).map((p: any) => (
                  <button
                    key={p.code}
                    onClick={() => openStock(p.code)}
                    className="px-2 py-1 rounded-lg bg-[var(--bg-surface)] hover:border-[var(--accent)] border border-[var(--border-subtle)] text-[11px] inline-flex items-center gap-1.5 tabular-nums transition-colors"
                  >
                    <span className="font-semibold text-[var(--text-primary)]">{p.name}</span>
                    {p.live_pct != null && (
                      <span className={`font-bold ${pctColorClass(p.live_pct)}`}>{fmtPct(p.live_pct)}</span>
                    )}
                    {p.limit_times && <span className="px-1 rounded badge-up text-[10px] font-bold">{p.limit_times}板</span>}
                  </button>
                ))}
              </div>
            </div>
          )}

          {task.result.analysis.key_levels && (
            <div className="grid sm:grid-cols-3 gap-2 pt-1 text-xs">
              <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                <div className="text-[11px] text-[var(--text-muted)] font-semibold">下方参考支撑</div>
                <div className="mt-0.5 text-[var(--text-primary)]">{task.result.analysis.key_levels.support}</div>
              </div>
              <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                <div className="text-[11px] text-[var(--text-muted)] font-semibold">上方参考压力</div>
                <div className="mt-0.5 text-[var(--text-primary)]">{task.result.analysis.key_levels.resistance}</div>
              </div>
              {task.result.analysis.key_levels.invalidation && (
                <div className="p-2.5 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                  <div className="text-[11px] text-down font-semibold">结构失效条件</div>
                  <div className="mt-0.5 text-[var(--text-primary)]">{task.result.analysis.key_levels.invalidation}</div>
                </div>
              )}
            </div>
          )}

          {task.result.analysis.risks?.length > 0 && (
            <div className="text-xs text-[var(--text-secondary)]">
              <strong className="text-signal">风险提示：</strong>
              {task.result.analysis.risks.join('；')}
            </div>
          )}

          <div className="text-xs text-[var(--text-secondary)]">
            <strong className="text-[var(--text-primary)]">次日观察锚点：</strong>
            {task.result.analysis.next_check}
          </div>
          <div className="text-[11px] text-[var(--text-faint)]">{task.result.disclaimer}</div>
        </>
      )}
    </div>
  )
}
