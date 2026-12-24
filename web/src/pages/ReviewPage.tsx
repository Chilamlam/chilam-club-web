import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { BookOpen, CalendarCheck2, FileEdit, Award, Crown, CheckCircle2, Trash2, RefreshCw, Plus, Activity, Compass } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet } from '../lib/api'
import { fmtInt, fmtNum, fmtPct, pctColorClass } from '../lib/format'
import { IndexResonancePanel } from '../components/IndexResonancePanel'
import { MarketPortraitView } from '../components/MarketPortraitView'

const DRAFT_KEY = 'chilam_v2_review_draft'

function renderInlineMarkdown(text: string) {
  const tokenRe = /(\[[^\]]+\]\(https?:\/\/[^)]+\)|`[^`]+`|\*\*[^*]+\*\*|_[^_]+_)/g
  const parts = text.split(tokenRe)
  return parts.map((p, i) => {
    if (!p) return null
    const linkMatch = p.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/)
    if (linkMatch) {
      const [, label, url] = linkMatch
      if (url.startsWith('https://chilam.club/')) {
        const internalPath = url.replace('https://chilam.club', '') || '/'
        return (
          <Link
            key={i}
            to={internalPath}
            className="text-[var(--accent)] hover:underline font-medium"
          >
            {label}
          </Link>
        )
      }
      return (
        <a
          key={i}
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="text-[var(--accent)] hover:underline font-medium"
        >
          {label}
        </a>
      )
    }
    if (p.startsWith('`') && p.endsWith('`') && p.length > 2) {
      return (
        <code
          key={i}
          className="px-1.5 py-0.5 rounded bg-[var(--bg-muted)] font-mono text-[11px] text-[var(--text-primary)]"
        >
          {p.slice(1, -1)}
        </code>
      )
    }
    if (p.startsWith('**') && p.endsWith('**')) {
      return <strong key={i} className="font-semibold text-[var(--text-primary)]">{p.slice(2, -2)}</strong>
    }
    if (p.startsWith('_') && p.endsWith('_') && p.length > 2) {
      return <em key={i} className="italic text-[var(--text-muted)] text-xs">{p.slice(1, -1)}</em>
    }
    return <span key={i}>{p}</span>
  })
}

function DigestMarkdown({ content }: { content: string }) {
  if (!content) return <div className="text-xs text-[var(--text-muted)]">暂无当日收盘摘要正文。</div>
  const lines = content.split(/\r?\n/)
  return (
    <div className="space-y-2 text-sm leading-relaxed text-[var(--text-secondary)]">
      {lines.map((raw, idx) => {
        const line = raw.trim()
        if (!line) return <div key={idx} className="h-1" />
        if (line === '---' || line === '***') return <hr key={idx} className="border-[var(--border-subtle)] my-3" />
        if (line.startsWith('#### ')) return <h5 key={idx} className="text-xs font-bold text-[var(--accent)] pt-1.5">{renderInlineMarkdown(line.slice(5))}</h5>
        if (line.startsWith('### ')) return <h4 key={idx} className="text-sm font-bold text-[var(--text-primary)] pt-2">{renderInlineMarkdown(line.slice(4))}</h4>
        if (line.startsWith('## ')) return <h3 key={idx} className="text-base font-bold text-[var(--text-primary)] pt-3 pb-1 border-b border-[var(--border-subtle)]">{renderInlineMarkdown(line.slice(3))}</h3>
        if (line.startsWith('# ')) return <h2 key={idx} className="text-lg font-bold text-[var(--text-primary)] pt-1">{renderInlineMarkdown(line.slice(2))}</h2>
        if (line.startsWith('> ')) return <blockquote key={idx} className="pl-3 border-l-2 border-[var(--accent)] text-xs text-[var(--text-muted)] py-0.5">{renderInlineMarkdown(line.slice(2))}</blockquote>
        if (line.startsWith('· ')) {
          return (
            <div key={idx} className="flex gap-2 pl-5 text-xs">
              <span className="text-[var(--text-muted)]">·</span>
              <span className="flex-1">{renderInlineMarkdown(line.slice(2))}</span>
            </div>
          )
        }
        if (line.startsWith('- ') || line.startsWith('* ')) {
          return (
            <div key={idx} className="flex gap-2 pl-1">
              <span className="text-[var(--accent)] font-bold">•</span>
              <span className="flex-1">{renderInlineMarkdown(line.slice(2))}</span>
            </div>
          )
        }
        return <p key={idx}>{renderInlineMarkdown(line)}</p>
      })}
    </div>
  )
}

export function ReviewPage() {
  const { user, openStock, showToast, reviewPlans, addReviewPlan, updateReviewPlan, removeReviewPlan, refreshReviewPlans } = useApp()

  useEffect(() => {
    if (user?.logged_in) {
      refreshReviewPlans()
    }
  }, [user?.logged_in, refreshReviewPlans])
  const [params, setParams] = useSearchParams()
  const initTab = params.get('tab') || 'portrait'
  const [tab, setTab] = useState<'portrait' | 'digest' | 'resonance' | 'plan' | 'quiz' | 'scorecard'>(
    ['portrait', 'digest', 'resonance', 'plan', 'quiz', 'scorecard'].includes(initTab) ? (initTab as any) : 'portrait'
  )
  const switchTab = (next: typeof tab) => {
    setTab(next)
    setParams({ tab: next }, { replace: true })
  }
  const [data, setData] = useState<any>(null)
  const [digestDate, setDigestDate] = useState('')
  const [loading, setLoading] = useState(true)
  const [answers, setAnswers] = useState<Record<string, any>>(() => {
    try {
      return JSON.parse(localStorage.getItem(DRAFT_KEY) || '{}')
    } catch {
      return {}
    }
  })
  const [submitted, setSubmitted] = useState(false)

  const needsReviewPayload = tab !== 'portrait'

  useEffect(() => {
    if (!needsReviewPayload) {
      setLoading(false)
      return
    }
    setLoading(true)
    const qs = digestDate ? `?date=${encodeURIComponent(digestDate)}` : ''
    apiGet(`/api/v2/review${qs}`)
      .then(setData)
      .finally(() => setLoading(false))
  }, [digestDate, needsReviewPayload])

  const setAnswer = (qid: string, val: any) => {
    const next = { ...answers, [qid]: val }
    setAnswers(next)
    try {
      localStorage.setItem(DRAFT_KEY, JSON.stringify(next))
    } catch {}
  }

  const digest = data?.digest || {}
  const plan = data?.evening_plan || {}
  const sc = data?.scorecard || {}
  const laws: any[] = plan?.cycle_and_laws?.active_laws || []

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">盘后复盘台</h1>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">每天 10 分钟标准化复盘：先看市场形象定调 → 读收盘摘要 → 核对法则与次日池 → 填答卷留记录 → 回看策略透明战绩。</p>
          <p className="text-[11px] text-[var(--text-faint)] mt-0.5">更新节奏：交易日 18:37 起全量生成（约 19:00 前就绪），盘前与盘中默认展示上一完整交易日收盘数据</p>
        </div>

        <div className="flex flex-wrap gap-1 p-1 rounded-xl bg-[var(--bg-muted)] border border-[var(--border-subtle)]">
          {([
            ['portrait', '市场形象定调', Compass],
            ['digest', '收盘摘要', BookOpen],
            ['resonance', '指数共振复盘', Activity],
            ['plan', '次日计划与法则', CalendarCheck2],
            ['quiz', '复盘答卷', FileEdit],
            ['scorecard', '策略战绩回看', Award],
          ] as const).map(([k, lbl, Icon]) => (
            <button
              key={k}
              onClick={() => switchTab(k)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                tab === k ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {tab === 'portrait' && (
        <MarketPortraitView embedded />
      )}

      {loading && !data && tab !== 'portrait' && <div className="h-72 card animate-pulse" />}

      {/* TAB 1: Daily Closing Digest */}
      {tab === 'resonance' && (
        <IndexResonancePanel mode="review" />
      )}

      {data && tab === 'digest' && (
        <div className="grid lg:grid-cols-3 gap-4">
          <div className="lg:col-span-2 card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[var(--border-subtle)]">
              <div>
                <h2 className="text-base font-bold">{digest.title || '每日收盘摘要'}</h2>
                <div className="text-xs text-[var(--text-muted)] mt-0.5">数据日期：{digest.date || '—'} · 摘要内容永久免费阅读</div>
              </div>
              {digest.history_dates?.length > 0 && (
                <select
                  value={digestDate}
                  onChange={(e) => setDigestDate(e.target.value)}
                  className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-mono"
                >
                  <option value="">最新一期</option>
                  {digest.history_dates.map((d: string) => (
                    <option key={d} value={d}>{d.slice(0, 4)}-{d.slice(4, 6)}-{d.slice(6)}</option>
                  ))}
                </select>
              )}
            </div>

            {digest.missing?.length > 0 && (
              <div className="p-3 rounded-xl bg-[var(--signal-soft)] text-xs text-signal">
                本次缺失段（绝不编造）：{digest.missing.join('、')}
              </div>
            )}

            <DigestMarkdown content={digest.markdown || ''} />
          </div>

          <div className="space-y-4">
            <div className="card p-5 space-y-3 border-[var(--accent)]/30">
              <div className="flex items-center gap-2 font-bold text-sm">
                <Crown className="w-4 h-4 text-amber-500" />
                每天收盘自动推送到邮箱 / 微信
              </div>
              <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                站内摘要免费开放；开通 VIP 后默认自动推送到你的邮箱（支持填 QQ 邮箱开启微信内弹窗提醒，免装 App），并附带基于你自选池计算的「你的池子今日体检」与官方公告防雷。
              </p>
              <Link
                to="/watchlist?tab=membership"
                className="block text-center py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white text-xs font-semibold"
              >
                了解订阅与推送设置 →
              </Link>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Evening Plan & 181 Laws */}
      {data && tab === 'plan' && (
        <div className="space-y-4">
          {/* S2-02: Personal Next-Day Review Tracking List (T+N) */}
          <div className="card p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-bold text-base flex items-center gap-2">
                  <span>我的次日复盘跟踪清单</span>
                  <span className="text-xs px-2 py-0.5 rounded-full badge-accent font-semibold">{reviewPlans.length} 只</span>
                </h2>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  从条件选股或下方战法池一键加入候选，记录入池价与触发/失效条件，自动跟踪入池后累计表现（T+N）。
                </p>
              </div>
              <button
                onClick={() => refreshReviewPlans()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] text-xs font-semibold hover:border-[var(--accent)]"
              >
                <RefreshCw className="w-3.5 h-3.5" /> 刷新跟踪价
              </button>
            </div>
            {reviewPlans.length > 0 ? (
              <div className="overflow-x-auto">
                <table className="w-full text-xs tabular-nums">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                      <th className="py-2 pr-2">标的 / 来源</th>
                      <th className="py-2 pr-2">入池日</th>
                      <th className="py-2 pr-2 text-right">入池价</th>
                      <th className="py-2 pr-2 text-right">最新价</th>
                      <th className="py-2 pr-2 text-right">入池后涨跌</th>
                      <th className="py-2 pr-2">触发 / 失效条件</th>
                      <th className="py-2 pr-2">状态</th>
                      <th className="py-2 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {reviewPlans.map((p) => (
                      <tr key={p.id} className="hover:bg-[var(--bg-subtle)]">
                        <td className="py-2 pr-2">
                          <button onClick={() => openStock(p.code)} className="text-left hover:text-[var(--accent)]">
                            <div className="font-semibold text-[var(--text-primary)]">{p.name}</div>
                            <div className="text-[10px] text-[var(--text-muted)] font-mono">{p.code} · {p.source}</div>
                          </button>
                        </td>
                        <td className="py-2 pr-2 font-mono text-[var(--text-muted)]">{p.added_date}</td>
                        <td className="py-2 pr-2 text-right">{p.entry_price != null ? fmtNum(p.entry_price, 2) : '—'}</td>
                        <td className="py-2 pr-2 text-right">{p.latest_price != null ? fmtNum(p.latest_price, 2) : '—'}</td>
                        <td className={`py-2 pr-2 text-right font-bold ${pctColorClass(p.since_pct)}`}>
                          {p.since_pct != null ? fmtPct(p.since_pct) : '—'}
                        </td>
                        <td className="py-2 pr-2 min-w-[200px]">
                          <div className="flex flex-col gap-1">
                            <input
                              defaultValue={p.trigger_cond || ''}
                              onBlur={(e) => {
                                if (e.target.value !== (p.trigger_cond || '')) updateReviewPlan(p.id, { trigger_cond: e.target.value })
                              }}
                              placeholder="触发条件（如：放量过前高）"
                              className="px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] outline-none focus:border-[var(--accent)]"
                            />
                            <input
                              defaultValue={p.invalid_cond || ''}
                              onBlur={(e) => {
                                if (e.target.value !== (p.invalid_cond || '')) updateReviewPlan(p.id, { invalid_cond: e.target.value })
                              }}
                              placeholder="失效条件（如：跌破5日线）"
                              className="px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[11px] outline-none focus:border-[var(--accent)]"
                            />
                          </div>
                        </td>
                        <td className="py-2 pr-2">
                          <select
                            value={p.status}
                            onChange={(e) => updateReviewPlan(p.id, { status: e.target.value as any })}
                            className="px-2 py-1 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[11px]"
                          >
                            <option value="watching">观察中</option>
                            <option value="triggered">已触发</option>
                            <option value="invalidated">已失效</option>
                            <option value="closed">已复盘</option>
                          </select>
                        </td>
                        <td className="py-2 text-right">
                          <button onClick={() => removeReviewPlan(p.id)} title="移出计划" className="p-1 text-[var(--text-faint)] hover:text-rose-500">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="text-xs text-[var(--text-muted)] py-3">
                暂无个人跟踪标的。可在「选股实验室 → 条件选股」或下方「晚间战法池」点击 <strong className="text-[var(--text-primary)]">+</strong> 一键加入。
              </div>
            )}
          </div>

          <div className="card p-4 sm:p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-bold text-base">晚间法则触发与周期提示（{plan.date || '—'}）</h2>
              <span className="text-xs text-[var(--text-muted)]">候选合计 {fmtInt(plan.total_candidates)} 只</span>
            </div>
            {laws.length > 0 ? (
              <div className="grid md:grid-cols-2 gap-3">
                {laws.map((law: any, idx: number) => (
                  <div
                    key={law.id || idx}
                    className={`p-3.5 rounded-xl border text-xs space-y-1 ${
                      law.level === 'warning'
                        ? 'bg-[var(--up-soft)] border-[var(--up)]/30'
                        : 'bg-[var(--bg-subtle)] border-[var(--border-subtle)]'
                    }`}
                  >
                    <div className="font-bold text-[var(--text-primary)]">{law.title || law.id}</div>
                    <div className="text-[var(--text-secondary)] leading-relaxed">{law.summary || law.description}</div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-xs text-[var(--text-muted)]">当日无特殊警示法则触发。</div>
            )}
          </div>

          <div className="grid md:grid-cols-2 gap-4">
            {Object.entries(plan.pools || {}).map(([key, pool]: [string, any]) => (
              <div key={key} className="card p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-sm">{pool.title || key}</h3>
                  <span className="px-2 py-0.5 rounded-full badge-accent text-xs font-semibold tabular-nums">
                    {pool.count ?? pool.items?.length ?? 0} 只
                  </span>
                </div>
                {pool.methodology_note && <p className="text-xs text-[var(--text-muted)]">{pool.methodology_note}</p>}
                {pool.items?.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {pool.items.slice(0, 12).map((it: any) => (
                      <span
                        key={it.code || it.ts_code}
                        className="inline-flex items-center rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs font-medium overflow-hidden"
                      >
                        <button
                          onClick={() => openStock(it.code || it.ts_code)}
                          className="px-2.5 py-1 hover:bg-[var(--accent-soft)]"
                        >
                          {it.name} <span className="text-[10px] font-mono text-[var(--text-muted)]">{(it.code || it.ts_code || '').slice(0, 6)}</span>
                        </button>
                        <button
                          onClick={() =>
                            addReviewPlan({
                              code: it.code || it.ts_code,
                              name: it.name,
                              source: pool.title || key,
                              entry_price: typeof it.close === 'number' ? it.close : null,
                            })
                          }
                          title="加入我的次日复盘跟踪清单"
                          className="px-1.5 py-1 border-l border-[var(--border-subtle)] text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--accent-soft)]"
                        >
                          <Plus className="w-3 h-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : (
                  <div className="text-xs text-[var(--text-faint)]">当日无满足条件标的</div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: Daily Review Quiz */}
      {data && tab === 'quiz' && (
        <div className="card p-5 space-y-5 max-w-3xl">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[var(--border-subtle)]">
            <div>
              <h2 className="font-bold text-base">每日结构化复盘答卷</h2>
              <p className="text-xs text-[var(--text-muted)] mt-0.5">先独立判断再对照盘面验证，回答自动保存在本地草稿，帮助你建立稳定盘感。</p>
            </div>
            {submitted && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full badge-down text-xs font-semibold">
                <CheckCircle2 className="w-3.5 h-3.5" /> 今日已归档
              </span>
            )}
          </div>

          <div className="space-y-4">
            {(data.quiz_template || []).map((q: any, idx: number) => (
              <div key={q.id} className="p-4 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-bold text-[var(--text-primary)]">
                    {idx + 1}. {q.prompt}
                  </div>
                  {q.section && <span className="text-[10px] px-2 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-muted)] shrink-0">{q.section}</span>}
                </div>
                {q.options?.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {q.options.map((opt: string) => {
                      const active = answers[q.id] === opt
                      return (
                        <button
                          key={opt}
                          type="button"
                          onClick={() => setAnswer(q.id, opt)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors ${
                            active
                              ? 'bg-[var(--accent)] text-white border-[var(--accent)]'
                              : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] border-[var(--border-subtle)] hover:border-[var(--accent)]'
                          }`}
                        >
                          {opt}
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <textarea
                    rows={2}
                    value={answers[q.id] || ''}
                    onChange={(e) => setAnswer(q.id, e.target.value)}
                    placeholder="写下你的判断与观察依据..."
                    className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-xs outline-none"
                  />
                )}
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between pt-2">
            <button
              onClick={() => { setAnswers({}); localStorage.removeItem(DRAFT_KEY); setSubmitted(false) }}
              className="text-xs text-[var(--text-muted)] hover:text-up"
            >
              清空重填
            </button>
            <button
              onClick={() => {
                setSubmitted(true)
                showToast('复盘答卷已保存，明日收盘可回看验证判断')
              }}
              className="px-5 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white text-xs font-semibold"
            >
              保存今日复盘结论
            </button>
          </div>
        </div>
      )}

      {/* TAB 4: Transparent Strategy Scorecard */}
      {data && tab === 'scorecard' && (
        <div className="card p-5 space-y-4">
          <div>
            <h2 className="font-bold text-base">归档策略透明战绩回看（基准：{sc.benchmark || '沪深300'}）</h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              严格按历史归档快照统计上榜日收盘起 T+1 / T+5 / T+10 的中位表现与相对基准超额，未扣手续费与滑点，不挑拣样本、不美化收益。
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs tabular-nums">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                  <th className="py-2">策略榜单</th>
                  <th className="py-2 text-right">观察周期</th>
                  <th className="py-2 text-right">有效样本</th>
                  <th className="py-2 text-right">超额中位数</th>
                  <th className="py-2 text-right">超额均值</th>
                  <th className="py-2 text-right">跑赢基准占比</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {Object.entries(sc.strategies || {}).flatMap(([name, sObj]: [string, any]) =>
                  Object.entries(sObj?.horizons || sObj || {})
                    .filter(([, h]: [string, any]) => h && typeof h === 'object' && ('alpha_median' in h || 'median' in h || 'n' in h))
                    .map(([hz, h]: [string, any]) => {
                      const medRaw = h.alpha_median ?? h.median ?? h.median_return
                      const meanRaw = h.alpha_mean ?? h.excess_median ?? h.excess
                      const beatRaw = h.direction_accuracy ?? h.beat_rate ?? h.win_rate
                      const toPct = (v: any) => (typeof v === 'number' && Math.abs(v) <= 2 ? v * 100 : v)
                      const med = toPct(medRaw)
                      const mean = toPct(meanRaw)
                      const beat = beatRaw != null ? (beatRaw <= 1 ? beatRaw * 100 : beatRaw) : null
                      return (
                        <tr key={`${name}_${hz}`} className="hover:bg-[var(--bg-subtle)]">
                          <td className="py-2.5 font-semibold">{sObj.label || name}</td>
                          <td className="py-2.5 text-right font-mono">{/^\d+$/.test(hz) ? `T+${hz}` : hz}</td>
                          <td className="py-2.5 text-right">{fmtInt(h.n ?? h.samples)}</td>
                          <td className={`py-2.5 text-right font-semibold ${pctColorClass(med)}`}>{fmtPct(med)}</td>
                          <td className={`py-2.5 text-right font-semibold ${pctColorClass(mean)}`}>{fmtPct(mean)}</td>
                          <td className="py-2.5 text-right">{beat != null ? fmtPct(beat, 1, false) : '—'}</td>
                        </tr>
                      )
                    })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
