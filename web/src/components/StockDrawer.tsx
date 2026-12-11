import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Star, X, ExternalLink, BookmarkPlus, Activity, Sparkles, Zap, Newspaper } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet, apiSend } from '../lib/api'
import { fmtNum, fmtPct, fmtYi, pctColorClass, toneClass } from '../lib/format'
import { EChart } from './EChart'
import { StockNewsModal } from './StockNewsModal'

export function StockDrawer() {
  const { drawerSymbol, closeStock, isWatched, toggleWatchlist, addNote } = useApp()
  const navigate = useNavigate()
  const [period, setPeriod] = useState<'day' | 'week' | 'm30'>('day')
  const [showChan, setShowChan] = useState(true)
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(false)
  const [noteOpen, setNoteOpen] = useState(false)
  const [thesis, setThesis] = useState('')
  const [style, setStyle] = useState<'short' | 'trend' | 'fundamental'>('trend')
  const [targetUp, setTargetUp] = useState('')
  const [stopDown, setStopDown] = useState('')
  const [aiResult, setAiResult] = useState<any>(null)
  const [aiLoading, setAiLoading] = useState(false)
  const [aiError, setAiError] = useState('')
  const [newsOpen, setNewsOpen] = useState(false)

  useEffect(() => {
    if (!drawerSymbol) return
    let cancelled = false
    setLoading(true)
    setNoteOpen(false)
    setAiResult(null)
    setAiError('')
    apiGet(`/api/v2/stocks/${encodeURIComponent(drawerSymbol)}?period=${period}&tech=1`)
      .then((res) => {
        if (!cancelled) setData(res)
      })
      .catch(() => {
        if (!cancelled) setData(null)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [drawerSymbol, period])

  const klineOption = useMemo(() => {
    const bars: any[] = data?.kline?.bars || []
    if (!bars.length) return null
    const slice = bars.slice(-90)
    const dates = slice.map((b) => b.date)
    const ohlc = slice.map((b) => [b.open, b.close, b.low, b.high])
    const closes = slice.map((b) => b.close)
    const ma = (n: number) =>
      closes.map((_, i) => {
        if (i < n - 1) return null
        const sum = closes.slice(i - n + 1, i + 1).reduce((a, b) => a + (b || 0), 0)
        return Number((sum / n).toFixed(3))
      })

    const dateSet = new Set(dates)
    const markLineData: any[] = []
    const markAreaData: any[] = []

    if (showChan && data?.kline?.tech) {
      for (const s of data.kline.tech.strokes || []) {
        if (dateSet.has(s.start_date) && dateSet.has(s.end_date)) {
          markLineData.push([
            { coord: [s.start_date, s.start_price] },
            { coord: [s.end_date, s.end_price] },
          ])
        }
      }
      for (const pv of data.kline.tech.pivots || []) {
        if (dateSet.has(pv.start_date) && dateSet.has(pv.end_date)) {
          markAreaData.push([
            { coord: [pv.start_date, pv.zd], itemStyle: { color: 'rgba(217, 119, 6, 0.13)', borderColor: '#d97706', borderWidth: 1 } },
            { coord: [pv.end_date, pv.zg] },
          ])
        }
      }
    }

    return {
      animation: false,
      grid: { left: 48, right: 16, top: 20, bottom: 28 },
      tooltip: { trigger: 'axis', axisPointer: { type: 'cross' } },
      xAxis: { type: 'category', data: dates, axisLabel: { fontSize: 10, color: '#66758f' } },
      yAxis: { scale: true, splitLine: { lineStyle: { color: 'rgba(148,163,184,0.16)' } }, axisLabel: { fontSize: 10, color: '#66758f' } },
      series: [
        {
          name: 'K线',
          type: 'candlestick',
          data: ohlc,
          itemStyle: { color: '#d83a52', color0: '#16896a', borderColor: '#d83a52', borderColor0: '#16896a' },
          markLine: markLineData.length
            ? { symbol: ['none', 'none'], silent: true, lineStyle: { color: '#2563eb', width: 1.4, type: 'solid' }, data: markLineData }
            : undefined,
          markArea: markAreaData.length ? { silent: true, data: markAreaData } : undefined,
        },
        { name: 'MA5', type: 'line', data: ma(5), smooth: false, showSymbol: false, lineStyle: { width: 1, color: '#f59e0b' } },
        { name: 'MA20', type: 'line', data: ma(20), smooth: false, showSymbol: false, lineStyle: { width: 1.2, color: '#8b5cf6' } },
      ],
    }
  }, [data, showChan])

  if (!drawerSymbol) return null

  const code = data?.code || drawerSymbol
  const name = data?.name || drawerSymbol
  const q = data?.quote || {}
  const snap = data?.local_snapshot || {}
  const hits = data?.hits || {}
  const price = q.status === 'ok' ? q.price : snap.close
  const pct = q.status === 'ok' ? q.pct_chg : snap.pct_chg
  const watched = isWatched(code)

  const runStockAi = async () => {
    setAiLoading(true)
    setAiError('')
    try {
      const res = await apiSend('/api/v2/ai/mine-stock', 'POST', { symbol: code, model_tier: 'flash' })
      setAiResult(res)
    } catch (ex: any) {
      setAiError(ex.message || 'AI 龙头拆解失败')
    } finally {
      setAiLoading(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[95] bg-black/40 backdrop-blur-[1px] flex justify-end" onClick={closeStock}>
      <aside
        className="w-full max-w-lg h-full bg-[var(--bg-surface)] border-l border-[var(--border-subtle)] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h2 className="text-lg font-bold tracking-tight text-[var(--text-primary)] truncate">{name}</h2>
              <span className="text-xs font-mono px-2 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-secondary)]">{code}</span>
              {data?.industry && (
                <span className="text-xs px-2 py-0.5 rounded badge-accent font-medium">{data.industry}</span>
              )}
            </div>
            <div className="mt-1.5 flex items-baseline gap-3 tabular-nums">
              <span className={`text-2xl font-bold ${pctColorClass(pct)}`}>{fmtNum(price, 2)}</span>
              <span className={`text-sm font-semibold ${pctColorClass(pct)}`}>{fmtPct(pct)}</span>
              <span className="text-[11px] text-[var(--text-muted)]">
                {q.status === 'ok' ? `实时 ${q.quote_time || ''}` : `本地快照 ${snap.date || ''}`}
              </span>
            </div>
          </div>
          <button onClick={closeStock} className="p-1.5 rounded-lg hover:bg-[var(--bg-muted)] text-[var(--text-muted)]" aria-label="关闭">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Action Strip */}
        <div className="px-5 py-2.5 bg-[var(--bg-subtle)] border-b border-[var(--border-subtle)] flex items-center gap-2 flex-wrap">
          <button
            onClick={() => toggleWatchlist(code)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
              watched
                ? 'border-amber-400/60 bg-amber-500/15 text-amber-600 dark:text-amber-400'
                : 'border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent)]'
            }`}
          >
            <Star className={`w-3.5 h-3.5 ${watched ? 'fill-amber-500' : ''}`} />
            {watched ? '已在自选' : '加入自选'}
          </button>
          <button
            onClick={() => setNoteOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent)]"
          >
            <BookmarkPlus className="w-3.5 h-3.5" />
            记一条研究笔记
          </button>
          <button
            onClick={runStockAi}
            disabled={aiLoading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white transition-colors"
          >
            <Zap className="w-3.5 h-3.5" />
            {aiLoading ? 'AI 拆解中…' : 'AI 龙头与扩散'}
          </button>
          <button
            onClick={() => setNewsOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:border-[var(--accent)]"
          >
            <Newspaper className="w-3.5 h-3.5" />
            近7日消息
          </button>
          <button
            onClick={() => {
              closeStock()
              navigate(`/stocks?tab=tech&symbol=${encodeURIComponent(code)}`)
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--accent)] text-white hover:bg-[var(--accent-strong)] ml-auto"
          >
            <Activity className="w-3.5 h-3.5" />
            完整技术分析
            <ExternalLink className="w-3 h-3" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* AI Leader & Diffusion Card */}
          {aiError && (
            <div className="p-3 rounded-xl bg-[var(--up-soft)] text-xs text-up">{aiError}</div>
          )}
          {aiResult?.analysis && (
            <div className="p-4 rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/50 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="px-2 py-0.5 rounded-md badge-up font-bold">{aiResult.analysis.role_tag}</span>
                  <span className="font-bold text-[var(--text-primary)]">AI 龙头定位与扩散拆解</span>
                </div>
                <span className="text-[10px] text-[var(--text-faint)]">
                  {aiResult.llm?.model} · 剩余 {aiResult.quota?.stock_remaining ?? '—'} 次
                </span>
              </div>
              <p className="text-[var(--text-primary)] leading-relaxed">{aiResult.analysis.role_reason}</p>
              <p className="text-[var(--text-secondary)] leading-relaxed">{aiResult.analysis.price_structure}</p>
              {aiResult.analysis.diffusion_clues?.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <div className="font-bold text-[var(--accent)]">同逻辑扩散 / 补涨线索：</div>
                  {aiResult.analysis.diffusion_clues.map((c: any, idx: number) => (
                    <div key={idx} className="p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                      <span className="font-semibold">{c.angle}：</span>
                      <span className="text-[var(--text-secondary)]">{c.logic}</span>
                      {c.peer_names?.length > 0 && (
                        <span className="ml-1 text-[var(--accent)] font-medium">（{c.peer_names.join('、')}）</span>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {aiResult.analysis.key_levels && (
                <div className="grid grid-cols-2 gap-1.5 pt-1 text-[11px]">
                  <div className="p-2 rounded-lg bg-[var(--bg-surface)]"><strong>下方参考：</strong>{aiResult.analysis.key_levels.support}</div>
                  <div className="p-2 rounded-lg bg-[var(--bg-surface)]"><strong>上方参考：</strong>{aiResult.analysis.key_levels.resistance}</div>
                </div>
              )}
              <div className="text-[11px] text-[var(--text-muted)]">
                <strong>次日观察：</strong>{aiResult.analysis.next_check}
              </div>
              <div className="text-[10px] text-[var(--text-faint)]">{aiResult.disclaimer}</div>
            </div>
          )}
          {/* Quick Research Note Form */}
          {noteOpen && (
            <div className="p-4 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] space-y-3">
              <div className="text-xs font-semibold text-[var(--accent-strong)]">快速建立研究档案 · {name}</div>
              <div className="flex gap-2">
                {(['short', 'trend', 'fundamental'] as const).map((s) => (
                  <button
                    key={s}
                    onClick={() => setStyle(s)}
                    className={`px-2.5 py-1 rounded-md text-xs font-medium ${
                      style === s ? 'bg-[var(--accent)] text-white' : 'bg-[var(--bg-surface)] text-[var(--text-secondary)]'
                    }`}
                  >
                    {s === 'short' ? '短线接力' : s === 'trend' ? '趋势波段' : '基本面跟踪'}
                  </button>
                ))}
              </div>
              <textarea
                value={thesis}
                onChange={(e) => setThesis(e.target.value)}
                rows={2}
                placeholder="写下今天关注它的核心依据（主线催化 / 形态突破 / 异动观察）..."
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-xs text-[var(--text-primary)] outline-none"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  value={targetUp}
                  onChange={(e) => setTargetUp(e.target.value)}
                  placeholder="上方观察价（可选）"
                  className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs outline-none"
                />
                <input
                  value={stopDown}
                  onChange={(e) => setStopDown(e.target.value)}
                  placeholder="下方防守价（可选）"
                  className="rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs outline-none"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button onClick={() => setNoteOpen(false)} className="px-3 py-1 rounded-lg text-xs text-[var(--text-muted)]">
                  取消
                </button>
                <button
                  onClick={() => {
                    addNote({
                      code,
                      name,
                      style,
                      thesis: thesis.trim() || '加入观察，待进一步核对量价结构',
                      targetUp: targetUp.trim() || undefined,
                      stopDown: stopDown.trim() || undefined,
                    })
                    setThesis('')
                    setNoteOpen(false)
                  }}
                  className="px-3 py-1 rounded-lg text-xs font-semibold bg-[var(--accent)] text-white"
                >
                  保存档案
                </button>
              </div>
            </div>
          )}

          {/* Cross-pool Hit Badges */}
          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-muted)]">
              <Sparkles className="w-3.5 h-3.5 text-[var(--signal)]" />
              站内信号与策略命中体检
            </div>
            {hits.badges?.length ? (
              <div className="flex flex-wrap gap-1.5">
                {hits.badges.map((b: any) => (
                  <span key={b.label} className={`text-xs px-2.5 py-1 rounded-lg font-medium ${toneClass(b.tone)}`}>
                    {b.label}
                  </span>
                ))}
              </div>
            ) : (
              <div className="text-xs text-[var(--text-muted)] px-3 py-2 rounded-lg bg-[var(--bg-subtle)]">
                当前未命中站内涨停梯队、RPS 强势榜、突破池或晚间战法池。
              </div>
            )}
            {hits.themes?.length > 0 && (
              <div className="text-xs text-[var(--text-secondary)]">
                <span className="font-semibold">涨停归因题材：</span>
                {hits.themes.join(' · ')}
              </div>
            )}
            {hits.reasons?.length > 0 && (
              <div className="text-xs text-[var(--text-muted)] leading-relaxed">{hits.reasons.join('；')}</div>
            )}
          </div>

          {/* Quote Stats Grid */}
          <div className="grid grid-cols-3 gap-2.5 tabular-nums">
            <div className="card-subtle p-2.5">
              <div className="text-[11px] text-[var(--text-muted)]">成交额</div>
              <div className="text-sm font-semibold mt-0.5">{fmtYi(q.amount_yi)}</div>
            </div>
            <div className="card-subtle p-2.5">
              <div className="text-[11px] text-[var(--text-muted)]">换手率</div>
              <div className="text-sm font-semibold mt-0.5">{fmtPct(q.turnover, 2, false)}</div>
            </div>
            <div className="card-subtle p-2.5">
              <div className="text-[11px] text-[var(--text-muted)]">流通市值</div>
              <div className="text-sm font-semibold mt-0.5">{fmtYi(q.circ_mv_yi, 1)}</div>
            </div>
            <div className="card-subtle p-2.5">
              <div className="text-[11px] text-[var(--text-muted)]">PE-TTM</div>
              <div className="text-sm font-semibold mt-0.5">{fmtNum(q.pe_ttm, 1)}</div>
            </div>
            <div className="card-subtle p-2.5">
              <div className="text-[11px] text-[var(--text-muted)]">市净率 PB</div>
              <div className="text-sm font-semibold mt-0.5">{fmtNum(q.pb, 2)}</div>
            </div>
            <div className="card-subtle p-2.5">
              <div className="text-[11px] text-[var(--text-muted)]">日内高低</div>
              <div className="text-xs font-semibold mt-1">{fmtNum(q.high)} / {fmtNum(q.low)}</div>
            </div>
          </div>

          {/* Interactive K-line */}
          <div className="card p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1 bg-[var(--bg-muted)] p-0.5 rounded-lg">
                {([['day', '日K'], ['week', '周K'], ['m30', '30分']] as const).map(([p, label]) => (
                  <button
                    key={p}
                    onClick={() => setPeriod(p)}
                    className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                      period === p
                        ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                        : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-secondary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={showChan}
                  onChange={(e) => setShowChan(e.target.checked)}
                  className="accent-[var(--accent)]"
                />
                缠论笔 / 中枢叠加
              </label>
            </div>

            {loading ? (
              <div className="h-[240px] flex items-center justify-center text-xs text-[var(--text-muted)]">
                正在加载前复权 K 线与结构识别…
              </div>
            ) : klineOption ? (
              <EChart option={klineOption} height={240} />
            ) : (
              <div className="h-[180px] flex items-center justify-center text-xs text-[var(--text-muted)] bg-[var(--bg-subtle)] rounded-lg">
                暂未获取到该标的外部实时 K 线（本地离线或接口限流）
              </div>
            )}

            {data?.kline?.tech && (
              <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1.5 text-xs">
                {data.kline.tech.chan_status && (
                  <div className="text-[var(--text-secondary)]">
                    <span className="font-semibold text-[var(--text-primary)]">缠论位置：</span>
                    {data.kline.tech.chan_status}
                  </div>
                )}
                {data.kline.tech.levels?.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {data.kline.tech.levels.slice(0, 5).map((lv: any) => (
                      <span key={`${lv.label}_${lv.price}`} className="px-2 py-0.5 rounded bg-[var(--bg-muted)] text-[11px] tabular-nums">
                        {lv.label}: <strong>{fmtNum(lv.price, 2)}</strong>
                      </span>
                    ))}
                  </div>
                )}
                <div className="text-[11px] text-[var(--text-faint)]">{data.kline.tech.disclaimer}</div>
              </div>
            )}
          </div>
        </div>
      </aside>
      <StockNewsModal symbol={newsOpen ? code : null} stockName={name} onClose={() => setNewsOpen(false)} />
    </div>
  )
}
