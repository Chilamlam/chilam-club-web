import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Star, BookMarked, Crown, Plus, Trash2, Download, CheckCircle2 } from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiSend } from '../lib/api'
import { fmtNum, fmtPct, pctColorClass, toneClass } from '../lib/format'

export function WatchlistPage() {
  const [params, setParams] = useSearchParams()
  const { user, watchlist, toggleWatchlist, openStock, notes, updateNoteStatus, deleteNote, setSearchOpen, setAuthOpen } = useApp()
  const initTab = params.get('tab') || 'pool'
  const [tab, setTab] = useState<'pool' | 'notes' | 'membership'>(
    ['pool', 'notes', 'membership'].includes(initTab) ? (initTab as any) : 'pool'
  )
  const [health, setHealth] = useState<any[]>([])
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    const t = params.get('tab')
    if (t && ['pool', 'notes', 'membership'].includes(t)) setTab(t as any)
  }, [params])

  useEffect(() => {
    if (!watchlist.length) {
      setHealth([])
      return
    }
    setLoading(true)
    apiSend<{ items: any[] }>('/api/v2/watchlist/health', 'POST', { codes: watchlist })
      .then((res) => setHealth(res.items || []))
      .catch(() => setHealth([]))
      .finally(() => setLoading(false))
  }, [watchlist])

  const switchTab = (next: typeof tab) => {
    setTab(next)
    setParams({ tab: next }, { replace: true })
  }

  const exportNotes = () => {
    const blob = new Blob([JSON.stringify({ watchlist, notes, exportedAt: new Date().toISOString() }, null, 2)], {
      type: 'application/json',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `chilam-backup-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const plans = user?.plans || {
    monthly: { name: '月度 VIP', months: 1, price_cny: 25 },
    quarterly: { name: '季度 VIP', months: 3, price_cny: 60 },
    yearly: { name: '年度 VIP', months: 12, price_cny: 200 },
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">自选与档案</h1>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            {user?.logged_in ? `已登录 ${user.email}，自选池云端同步` : '游客可免费在本地管理自选与研究笔记，登录即可跨设备云端同步。'}
          </p>
        </div>

        <div className="flex flex-wrap gap-1 p-1 rounded-xl bg-[var(--bg-muted)] border border-[var(--border-subtle)]">
          {([
            ['pool', `我的自选 (${watchlist.length})`, Star],
            ['notes', `研究档案 (${notes.length})`, BookMarked],
            ['membership', '收盘摘要微信推送', Crown],
          ] as const).map(([k, lbl, Icon]) => (
            <button
              key={k}
              onClick={() => switchTab(k)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                tab === k ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-secondary)]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {/* TAB 1: Watchlist Health */}
      {tab === 'pool' && (
        <div className="space-y-4">
          <div className="card p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-[var(--text-secondary)]">
              自选标的每日自动比对站内 <strong>涨停梯队、RPS强势榜、阶段新高、六大战法池</strong>，第一时间发现异动与共振。
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setSearchOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[var(--accent)] text-white text-xs font-semibold"
              >
                <Plus className="w-3.5 h-3.5" /> 添加自选股
              </button>
              {!user?.logged_in && (
                <button
                  onClick={() => setAuthOpen(true)}
                  className="px-3 py-1.5 rounded-xl border border-[var(--border-strong)] text-xs font-semibold hover:border-[var(--accent)]"
                >
                  登录同步云端
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <div className="h-48 card animate-pulse" />
          ) : health.length === 0 ? (
            <div className="card p-10 text-center space-y-3">
              <div className="text-sm font-semibold">你的自选池还是空的</div>
              <p className="text-xs text-[var(--text-muted)]">点击「添加自选股」或按 Ctrl+K 搜索股票，也可以在全站任意榜单点星标加入。</p>
              <button onClick={() => setSearchOpen(true)} className="px-4 py-2 rounded-xl bg-[var(--accent)] text-white text-xs font-semibold">
                立即添加第一只股票
              </button>
            </div>
          ) : (
            <div className="card overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-xs tabular-nums">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)] text-left">
                      <th className="py-2.5 px-4">标的</th>
                      <th className="py-2.5 px-3">行业</th>
                      <th className="py-2.5 px-3 text-right">最新收盘</th>
                      <th className="py-2.5 px-3 text-right">涨跌幅</th>
                      <th className="py-2.5 px-3">今日站内信号体检</th>
                      <th className="py-2.5 px-4 text-right">操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {health.map((item) => (
                      <tr key={item.code} onClick={() => openStock(item.code)} className="hover:bg-[var(--bg-subtle)] cursor-pointer">
                        <td className="py-3 px-4 whitespace-nowrap">
                          <div className="font-bold text-sm">{item.name}</div>
                          <div className="text-[11px] font-mono text-[var(--text-muted)]">{item.code}</div>
                        </td>
                        <td className="py-3 px-3 text-[var(--text-secondary)]">{item.industry || '—'}</td>
                        <td className="py-3 px-3 text-right font-bold">{fmtNum(item.close)}</td>
                        <td className={`py-3 px-3 text-right font-semibold ${pctColorClass(item.pct_chg)}`}>{fmtPct(item.pct_chg)}</td>
                        <td className="py-3 px-3">
                          <div className="flex flex-wrap gap-1">
                            {item.badges?.length ? (
                              item.badges.map((b: any) => (
                                <span key={b.label} className={`text-[11px] px-2 py-0.5 rounded font-medium ${toneClass(b.tone)}`}>
                                  {b.label}
                                </span>
                              ))
                            ) : (
                              <span className="text-[var(--text-faint)]">暂未命中榜单</span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right">
                          <button
                            onClick={(e) => { e.stopPropagation(); toggleWatchlist(item.code) }}
                            className="p-1.5 rounded-lg hover:bg-[var(--up-soft)] text-[var(--text-muted)] hover:text-up"
                            title="移出自选"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Research Journal Notes */}
      {tab === 'notes' && (
        <div className="space-y-4">
          <div className="card p-4 flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-[var(--text-secondary)]">
              在全站任意股票抽屉里点击「记一条研究笔记」，即可记录当时的逻辑与观察价位，形成可复盘的个人判断档案。
            </div>
            <button onClick={exportNotes} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--border-strong)] text-xs font-semibold">
              <Download className="w-3.5 h-3.5" /> 导出 JSON 备份
            </button>
          </div>

          {notes.length === 0 ? (
            <div className="card p-10 text-center space-y-2">
              <div className="text-sm font-semibold">暂无研究笔记</div>
              <p className="text-xs text-[var(--text-muted)]">点击任意股票打开右侧抽屉，写下你关注它的第一条依据。</p>
            </div>
          ) : (
            <div className="grid md:grid-cols-2 gap-3">
              {notes.map((n) => (
                <div key={n.id} className="card p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <button onClick={() => openStock(n.code)} className="text-left hover:text-[var(--accent)]">
                      <span className="font-bold text-sm">{n.name}</span>
                      <span className="ml-1.5 text-xs font-mono text-[var(--text-muted)]">{n.code}</span>
                    </button>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={n.status}
                        onChange={(e) => updateNoteStatus(n.id, e.target.value as any)}
                        className="px-2 py-0.5 rounded-md border border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[11px] font-medium"
                      >
                        <option value="观察中">观察中</option>
                        <option value="已执行">已执行</option>
                        <option value="已结束">已结束</option>
                      </select>
                      <button onClick={() => deleteNote(n.id)} className="p-1 text-[var(--text-faint)] hover:text-up">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">{n.thesis}</p>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-muted)] pt-1 border-t border-[var(--border-subtle)] tabular-nums">
                    <span>类型：{n.style === 'short' ? '短线接力' : n.style === 'trend' ? '趋势波段' : '基本面'}</span>
                    {n.targetUp && <span className="text-up">上方观察：{n.targetUp}</span>}
                    {n.stopDown && <span className="text-down">下方防守：{n.stopDown}</span>}
                    <span className="ml-auto">{n.createdAt}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Membership & WeChat Digest Push */}
      {tab === 'membership' && (
        <div className="space-y-5">
          <div className="card p-6 grid md:grid-cols-3 gap-5 items-center">
            <div className="md:col-span-2 space-y-2">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full badge-signal text-xs font-semibold">
                <Crown className="w-3.5 h-3.5" /> AI 催化挖掘配额 + 收盘微信推送
              </div>
              <h2 className="text-xl font-bold">全站客观行情永久免费 · 会员解锁每日 AI 催化挖掘与自选微信推送</h2>
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                基础体验每日免费赠送 AI 快讯挖掘与龙头拆解额度；开通会员后可获得更高每日挖掘次数、强推理模型选择权（如 MiniMax-M4 深度版）以及每个交易日收盘后的微信自选体检推送。
              </p>
            </div>
            <div className="p-4 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-2 text-xs">
              <div className="font-bold">当前状态</div>
              {user?.logged_in ? (
                <>
                  <div className="text-[var(--text-secondary)]">{user.email}</div>
                  <div className={user.is_vip ? 'text-down font-bold' : 'text-[var(--text-muted)]'}>
                    {user.is_vip ? `👑 VIP 生效中（剩余 ${user.vip_remaining_days} 天）` : '免费注册账号（每日 5 次快讯挖掘 / 2 次龙头深挖）'}
                  </div>
                </>
              ) : (
                <button onClick={() => setAuthOpen(true)} className="w-full py-2 rounded-lg bg-[var(--accent)] text-white font-semibold">
                  登录 / 注册账号
                </button>
              )}
            </div>
          </div>

          {/* Tiered AI Quota Comparison */}
          <div className="card p-5 overflow-x-auto">
            <div className="font-bold text-sm mb-3">AI 催化挖掘与推送分级权益对照</div>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                  <th className="py-2">权益项目</th>
                  <th className="py-2">免费账号</th>
                  <th className="py-2 text-[var(--accent)]">基础会员（现有 VIP）</th>
                  <th className="py-2 text-signal">进阶专业版（即将开放）</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                <tr>
                  <td className="py-2 font-medium">全站盘面/梯队/RPS/技术分析</td>
                  <td className="py-2">完整免费</td>
                  <td className="py-2">完整免费</td>
                  <td className="py-2">完整免费</td>
                </tr>
                <tr>
                  <td className="py-2 font-medium">7×24 快讯 & 公告一键催化挖掘</td>
                  <td className="py-2">5 次 / 日</td>
                  <td className="py-2 font-semibold text-[var(--accent)]">30 次 / 日</td>
                  <td className="py-2 font-semibold text-signal">100 次 / 日</td>
                </tr>
                <tr>
                  <td className="py-2 font-medium">个股 AI 龙头定位与扩散拆解</td>
                  <td className="py-2">2 次 / 日</td>
                  <td className="py-2 font-semibold text-[var(--accent)]">15 次 / 日</td>
                  <td className="py-2 font-semibold text-signal">50 次 / 日</td>
                </tr>
                <tr>
                  <td className="py-2 font-medium">可选 AI 模型引擎</td>
                  <td className="py-2">MiniMax-M3.1-Flash</td>
                  <td className="py-2">MiniMax-M3.1-Flash</td>
                  <td className="py-2 font-semibold">Flash + MiniMax-M4 深度推理</td>
                </tr>
                <tr>
                  <td className="py-2 font-medium">每日收盘微信摘要 + 自选体检</td>
                  <td className="py-2 text-[var(--text-faint)]">—</td>
                  <td className="py-2 text-down font-semibold">包含</td>
                  <td className="py-2 text-down font-semibold">包含 + 挖掘历史档案</td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="grid md:grid-cols-3 gap-4 tabular-nums">
            {Object.entries(plans).map(([key, plan]) => (
              <div
                key={key}
                className={`card p-5 flex flex-col justify-between gap-4 ${
                  key === 'quarterly' ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/25' : ''
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-base">{plan.name}</span>
                    {key === 'quarterly' && <span className="text-[10px] px-2 py-0.5 rounded-full badge-accent font-bold">推荐</span>}
                  </div>
                  <div className="text-3xl font-bold">¥{plan.price_cny}</div>
                  <div className="text-xs text-[var(--text-muted)]">
                    {plan.months} 个月 · 折合 ¥{(plan.price_cny / plan.months).toFixed(2)} / 月
                  </div>
                  <ul className="pt-2 space-y-1.5 text-xs text-[var(--text-secondary)]">
                    <li className="flex items-center gap-1.5"><CheckCircle2 className="w-3.5 h-3.5 text-down" /> 交易日收盘微信自动推送</li>
                    <li className="flex items-center gap-1.5"><CheckCircle2 className="w-3.5 h-3.5 text-down" /> 自选池当日涨跌与榜单命中体检</li>
                    <li className="flex items-center gap-1.5"><CheckCircle2 className="w-3.5 h-3.5 text-down" /> 复盘答卷历史命中率统计</li>
                  </ul>
                </div>
                <button
                  onClick={() => setAuthOpen(true)}
                  className={`w-full py-2 rounded-xl text-xs font-semibold transition-colors ${
                    key === 'quarterly'
                      ? 'bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white'
                      : 'bg-[var(--bg-muted)] hover:bg-[var(--accent-soft)] text-[var(--text-primary)]'
                  }`}
                >
                  {user?.logged_in ? '前往会员中心开通' : '登录后开通订阅'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
