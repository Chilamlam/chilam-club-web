import { useEffect, useMemo, useState } from 'react'
import {
  ShieldCheck,
  Users,
  CreditCard,
  MessageSquare,
  Send,
  Settings,
  RefreshCw,
  CheckCircle2,
  XCircle,
  RotateCcw,
  Crown,
  KeyRound,
  Copy,
  ChevronRight,
  Sparkles,
  Activity,
  Bot,
} from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet, apiSend } from '../lib/api'

type AdminTab = 'users' | 'payments' | 'feedback' | 'push_settings' | 'ops_health'
type UserFilter = 'all' | 'vip' | 'pro' | 'wx'
type FeedbackFilter = 'all' | 'unhandled' | 'wish' | 'handled'

export function AdminPage() {
  const { user, setAuthOpen, showToast } = useApp()
  const [tab, setTab] = useState<AdminTab>('users')
  const [data, setData] = useState<any>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [userSearch, setUserSearch] = useState('')
  const [userFilter, setUserFilter] = useState<UserFilter>('all')
  const [feedbackFilter, setFeedbackFilter] = useState<FeedbackFilter>('all')
  const [handlingFbId, setHandlingFbId] = useState<number | null>(null)

  // Grant VIP modal state
  const [grantUser, setGrantUser] = useState<any>(null)
  const [grantPlan, setGrantPlan] = useState('quarterly')
  const [grantMonths, setGrantMonths] = useState('')
  const [grantMode, setGrantMode] = useState<'auto' | 'extend_keep_expiry' | 'replace'>('auto')
  const [resetResult, setResetResult] = useState<{ email: string; code: string; note: string } | null>(null)
  const [busy, setBusy] = useState(false)

  // Push preview state
  const [previewWl, setPreviewWl] = useState('002268.SZ,603166.SH,600519.SH')
  const [previewData, setPreviewData] = useState<any>(null)
  const [previewLoading, setPreviewLoading] = useState(false)

  // Ops health & telemetry state
  const [opsHealth, setOpsHealth] = useState<any>(null)
  const [opsLoading, setOpsLoading] = useState(false)

  const loadOpsHealth = async () => {
    setOpsLoading(true)
    try {
      const res: any = await apiGet('/api/v2/admin/ops-health?days=7')
      if (res?.ok) setOpsHealth(res)
    } catch {
      // ignore
    } finally {
      setOpsLoading(false)
    }
  }

  // Settings & pricing form state
  const [payContact, setPayContact] = useState('')
  const [payNote, setPayNote] = useState('')
  const [payWechatQrUrl, setPayWechatQrUrl] = useState('')
  const [payAlipayQrUrl, setPayAlipayQrUrl] = useState('')
  const [priceDraft, setPriceDraft] = useState<Record<string, string>>({})

  const loadOverview = async () => {
    setLoading(true)
    setError('')
    try {
      const res: any = await apiGet('/api/v2/admin/overview')
      if (!res?.ok) {
        setError(res?.error || '无法加载管理后台数据')
      } else {
        setData(res)
        setPayContact(res.payment_guide?.contact || '')
        setPayNote(res.payment_guide?.note || '')
        setPayWechatQrUrl(res.payment_guide?.wechat_qr_url || res.payment_guide?.qr_url || '')
        setPayAlipayQrUrl(res.payment_guide?.alipay_qr_url || '')
        const pDraft: Record<string, string> = {}
        for (const [k, v] of Object.entries(res.plans || {})) {
          pDraft[k] = String((v as any)?.price_cny ?? '')
        }
        setPriceDraft(pDraft)
      }
    } catch (ex: any) {
      setError(ex?.message || '无管理员权限或服务不可用')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    if (user?.is_admin) {
      loadOverview()
      loadOpsHealth()
    } else {
      setLoading(false)
    }
  }, [user?.is_admin])

  const filteredUsers = useMemo(() => {
    const q = userSearch.trim().toLowerCase()
    const list: any[] = data?.users || []
    return list.filter((u) => {
      if (userFilter === 'vip' && (!u.is_vip || u.is_admin)) return false
      if (userFilter === 'pro' && (u.vip_tier !== 'pro' || u.is_admin)) return false
      if (userFilter === 'wx' && !u.wx_bound) return false
      if (!q) return true
      return (
        String(u.email || '').toLowerCase().includes(q) ||
        String(u.id).includes(q) ||
        String(u.plan_name || '').toLowerCase().includes(q)
      )
    })
  }, [data, userSearch, userFilter])

  const wishCount = useMemo(() => {
    const list: any[] = data?.feedback || []
    return list.filter((f) => String(f.section || '').startsWith('许愿池')).length
  }, [data])

  const filteredFeedback = useMemo(() => {
    const list: any[] = [...(data?.feedback || [])]
    list.sort((a, b) => Number(Boolean(a.handled)) - Number(Boolean(b.handled)))
    if (feedbackFilter === 'unhandled') return list.filter((f) => !f.handled)
    if (feedbackFilter === 'wish') return list.filter((f) => String(f.section || '').startsWith('许愿池'))
    if (feedbackFilter === 'handled') return list.filter((f) => Boolean(f.handled))
    return list
  }, [data, feedbackFilter])

  if (!user?.logged_in) {
    return (
      <div className="card p-10 text-center space-y-3 max-w-lg mx-auto mt-10">
        <ShieldCheck className="w-10 h-10 text-[var(--accent)] mx-auto" />
        <h1 className="text-lg font-bold">站长管理后台</h1>
        <p className="text-xs text-[var(--text-muted)]">请先使用管理员账号登录后访问。</p>
        <button onClick={() => setAuthOpen(true)} className="px-5 py-2 rounded-xl bg-[var(--accent)] text-white text-xs font-semibold">
          登录管理员账号
        </button>
      </div>
    )
  }

  if (!user.is_admin) {
    return (
      <div className="card p-10 text-center space-y-2 max-w-lg mx-auto mt-10">
        <ShieldCheck className="w-10 h-10 text-up mx-auto" />
        <h1 className="text-lg font-bold">无管理员权限</h1>
        <p className="text-xs text-[var(--text-muted)]">当前账号 {user.email} 非管理员，仅站长可访问此页面。</p>
      </div>
    )
  }

  const handleIssueResetCode = async (email: string) => {
    setBusy(true)
    try {
      const res: any = await apiSend('/api/v2/admin/users/reset-code', 'POST', { email })
      if (res?.ok && res?.code) {
        setResetResult({ email: res.email || email, code: res.code, note: res.note || '' })
        showToast(`已为 ${email} 生成 15 分钟有效重置码`)
      }
    } catch (ex: any) {
      showToast(ex?.message || '生成重置码失败')
    } finally {
      setBusy(false)
    }
  }

  const handleGrantVip = async () => {
    if (!grantUser) return
    setBusy(true)
    try {
      const res: any = await apiSend(`/api/v2/admin/users/${grantUser.id}/grant-vip`, 'POST', {
        plan_key: grantPlan,
        months: grantMonths ? Number(grantMonths) : undefined,
        mode: grantMode,
      })
      showToast(res?.message || '已开通 VIP')
      setGrantUser(null)
      setGrantMonths('')
      setGrantMode('auto')
      await loadOverview()
    } catch (ex: any) {
      showToast(ex?.message || '开通失败')
    } finally {
      setBusy(false)
    }
  }

  const handlePaymentAction = async (pid: number, action: 'confirm' | 'cancel' | 'restore') => {
    setBusy(true)
    try {
      const res: any = await apiSend(`/api/v2/admin/payments/${pid}/${action}`, 'POST', {})
      showToast(res?.message || '操作成功')
      await loadOverview()
    } catch (ex: any) {
      showToast(ex?.message || '操作失败')
    } finally {
      setBusy(false)
    }
  }

  const handleFeedbackDone = async (fbId: number) => {
    setHandlingFbId(fbId)
    try {
      await apiSend(`/api/v2/admin/feedback/${fbId}/handle`, 'POST', {})
      showToast('已标记处理')
      await loadOverview()
    } catch (ex: any) {
      showToast(ex?.message || '操作失败')
    } finally {
      setHandlingFbId(null)
    }
  }

  const runPushPreview = async (sendToMe: boolean, channel: 'wx' | 'email' = 'wx') => {
    setPreviewLoading(true)
    try {
      const wl = previewWl.split(/[,\s，]+/).map((s) => s.trim()).filter(Boolean)
      const res: any = await apiSend('/api/v2/admin/push/preview', 'POST', {
        watchlist: wl,
        send_to_me: sendToMe,
        channel,
      })
      setPreviewData(res)
      if (sendToMe && res?.sent_message) showToast(res.sent_message)
    } catch (ex: any) {
      showToast(ex?.message || '预览/发送失败')
    } finally {
      setPreviewLoading(false)
    }
  }

  const saveSettings = async () => {
    setBusy(true)
    try {
      const prices: Record<string, number> = {}
      for (const [k, v] of Object.entries(priceDraft)) {
        const n = Number(v)
        if (Number.isFinite(n) && n > 0) prices[k] = n
      }
      const res: any = await apiSend('/api/v2/admin/settings', 'PUT', {
        contact: payContact,
        note: payNote,
        wechat_qr_url: payWechatQrUrl,
        alipay_qr_url: payAlipayQrUrl,
        plan_prices: prices,
      })
      showToast(res?.message || '配置已保存')
      await loadOverview()
    } catch (ex: any) {
      showToast(ex?.message || '保存失败')
    } finally {
      setBusy(false)
    }
  }

  const s = data?.summary || {}
  const plans: Record<string, any> = data?.plans || {}

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-[var(--accent)]" />
            <h1 className="text-xl font-bold tracking-tight">站长管理后台</h1>
            <span className="text-xs px-2 py-0.5 rounded-full badge-accent font-semibold">{user.email}</span>
          </div>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            管理注册用户与双档会员（基础 / 进阶 Pro）、审核收款订单、处理用户反馈、在线调整套餐定价并预览/测试今日微信推送。
          </p>
        </div>

        <button
          onClick={loadOverview}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-semibold hover:border-[var(--accent)]"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> 刷新数据
        </button>
      </div>

      {error && <div className="card p-4 text-xs text-up bg-[var(--up-soft)]">{error}</div>}

      {/* Summary KPI Row */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 tabular-nums">
        <button
          type="button"
          onClick={() => {
            setTab('users')
            setUserFilter('all')
          }}
          className={`card p-3.5 text-left cursor-pointer transition-all hover:border-[var(--accent)] ${
            tab === 'users' && userFilter === 'all' ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/20' : ''
          }`}
        >
          <div className="text-xs text-[var(--text-muted)]">注册用户</div>
          <div className="text-xl font-bold mt-1">{s.total_users ?? '—'}</div>
        </button>
        <button
          type="button"
          onClick={() => {
            setTab('users')
            setUserFilter('vip')
          }}
          className={`card p-3.5 text-left cursor-pointer transition-all hover:border-[var(--accent)] ${
            tab === 'users' && userFilter === 'vip' ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/20' : ''
          }`}
        >
          <div className="text-xs text-[var(--text-muted)]">有效会员</div>
          <div className="text-xl font-bold mt-1 text-[var(--accent)]">{s.vip_users ?? '—'}</div>
        </button>
        <button
          type="button"
          onClick={() => {
            setTab('users')
            setUserFilter('pro')
          }}
          className={`card p-3.5 text-left cursor-pointer transition-all hover:border-[var(--accent)] ${
            tab === 'users' && userFilter === 'pro' ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/20' : ''
          }`}
        >
          <div className="text-xs text-[var(--text-muted)]">进阶 Pro</div>
          <div className="text-xl font-bold mt-1 text-signal">{s.pro_users ?? '—'}</div>
        </button>
        <button
          type="button"
          onClick={() => {
            setTab('users')
            setUserFilter('wx')
          }}
          className={`card p-3.5 text-left cursor-pointer transition-all hover:border-[var(--accent)] ${
            tab === 'users' && userFilter === 'wx' ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/20' : ''
          }`}
        >
          <div className="text-xs text-[var(--text-muted)]">已绑微信推送</div>
          <div className="text-xl font-bold mt-1 text-down">{s.wx_bound_users ?? '—'}</div>
        </button>
        <button
          type="button"
          onClick={() => setTab('payments')}
          className={`card p-3.5 text-left cursor-pointer transition-all hover:border-[var(--accent)] ${
            tab === 'payments' ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/20' : ''
          }`}
        >
          <div className="flex items-center justify-between gap-1 text-xs text-[var(--text-muted)]">
            <span>待确认订单</span>
            {(s.pending_payments || 0) > 0 && (
              <span className="inline-flex items-center text-[11px] font-semibold text-up">
                去审核 <ChevronRight className="w-3 h-3" />
              </span>
            )}
          </div>
          <div className={`text-xl font-bold mt-1 ${(s.pending_payments || 0) > 0 ? 'text-up' : ''}`}>{s.pending_payments ?? '—'}</div>
        </button>
        <button
          type="button"
          onClick={() => {
            setTab('feedback')
            setFeedbackFilter((s.unhandled_feedback || 0) > 0 ? 'unhandled' : 'all')
          }}
          className={`card p-3.5 text-left cursor-pointer transition-all hover:border-[var(--accent)] ${
            tab === 'feedback' ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/20' : ''
          }`}
        >
          <div className="flex items-center justify-between gap-1 text-xs text-[var(--text-muted)]">
            <span>未处理反馈</span>
            {(s.unhandled_feedback || 0) > 0 && (
              <span className="inline-flex items-center text-[11px] font-semibold text-signal">
                去处理 <ChevronRight className="w-3 h-3" />
              </span>
            )}
          </div>
          <div className={`text-xl font-bold mt-1 ${(s.unhandled_feedback || 0) > 0 ? 'text-signal' : ''}`}>{s.unhandled_feedback ?? '—'}</div>
        </button>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-1 p-1 rounded-xl bg-[var(--bg-muted)] border border-[var(--border-subtle)] w-fit">
        {([
          ['users', `用户与会员 (${s.total_users ?? 0})`, Users],
          ['payments', `订单审核 (${s.pending_payments ?? 0})`, CreditCard],
          ['feedback', `反馈收件箱 (${s.unhandled_feedback ?? 0})`, MessageSquare],
          ['push_settings', '推送预览 & 定价配置', Settings],
          ['ops_health', '生产健康 & 遥测', Activity],
        ] as const).map(([k, lbl, Icon]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              tab === k ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-secondary)]'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            {lbl}
          </button>
        ))}
      </div>

      {/* TAB 1: Users & VIP Grant */}
      {tab === 'users' && (
        <div className="card p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-bold text-sm">用户列表与权益管理</h2>
              {userFilter !== 'all' && (
                <button
                  type="button"
                  onClick={() => setUserFilter('all')}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-semibold"
                >
                  筛选：{userFilter === 'vip' ? '有效会员' : userFilter === 'pro' ? '进阶 Pro' : '已绑微信推送'} ×
                </button>
              )}
            </div>
            <input
              value={userSearch}
              onChange={(e) => setUserSearch(e.target.value)}
              placeholder="按邮箱 / ID / 套餐搜索…"
              className="px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)] text-xs w-56 outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs tabular-nums">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                  <th className="py-2">ID / 邮箱</th>
                  <th className="py-2">会员档位 & 到期</th>
                  <th className="py-2">推送通道</th>
                  <th className="py-2 text-right">自选数</th>
                  <th className="py-2 text-right">今日 AI（快讯/个股）</th>
                  <th className="py-2">注册时间</th>
                  <th className="py-2 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                {filteredUsers.map((u: any) => (
                  <tr key={u.id} className="hover:bg-[var(--bg-subtle)]">
                    <td className="py-2.5 pr-2">
                      <div className="font-semibold text-[var(--text-primary)]">
                        #{u.id} · {u.email}
                        {u.is_admin && <span className="ml-1.5 px-1.5 py-0.5 rounded badge-up text-[10px]">Admin</span>}
                      </div>
                    </td>
                    <td className="py-2.5 pr-2">
                      <span
                        className={`px-2 py-0.5 rounded font-semibold ${
                          u.vip_tier === 'pro'
                            ? 'badge-signal'
                            : u.is_vip
                              ? 'badge-accent'
                              : 'bg-[var(--bg-muted)] text-[var(--text-muted)]'
                        }`}
                      >
                        {u.plan_name}
                      </span>
                      {u.expires_at && (
                        <span className="ml-2 text-[11px] text-[var(--text-muted)]">
                          至 {u.expires_at}（余 {u.remaining_days} 天）
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 pr-2 space-y-0.5">
                      <div>
                        {u.email_push_enabled !== false && u.email_push_target ? (
                          <span className="text-down font-semibold">邮件开</span>
                        ) : (
                          <span className="text-[var(--text-faint)]">邮件关</span>
                        )}
                        <span className="mx-1 text-[var(--text-faint)]">·</span>
                        {u.wx_bound ? (
                          <span className="text-down font-semibold">微信已绑 (…{u.wx_uid_tail})</span>
                        ) : (
                          <span className="text-[var(--text-faint)]">微信未绑</span>
                        )}
                      </div>
                      {u.email_push_target && u.email_push_target !== u.email && (
                        <div className="text-[10px] text-[var(--text-muted)] font-mono truncate max-w-[170px]">
                          → {u.email_push_target}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 pr-2 text-right">{u.watchlist_count}</td>
                    <td className="py-2.5 pr-2 text-right">
                      {u.ai_news_used} / {u.ai_stock_used}
                    </td>
                    <td className="py-2.5 pr-2 text-[var(--text-muted)]">{u.created_at}</td>
                    <td className="py-2.5 text-right whitespace-nowrap space-x-1.5">
                      <button
                        onClick={() => {
                          setGrantUser(u)
                          setGrantPlan('quarterly')
                          setGrantMonths('')
                        }}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white font-semibold transition-colors"
                      >
                        <Crown className="w-3 h-3" /> 开通/调档
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => handleIssueResetCode(u.email)}
                        title="生成 15 分钟一次性密码重置码发给用户"
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-strong)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)] font-medium transition-colors disabled:opacity-50"
                      >
                        <KeyRound className="w-3 h-3" /> 发重置码
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: Pending & Expired Payment Review */}
      {tab === 'payments' && (
        <div className="space-y-4">
          <div className="card p-4 sm:p-5 space-y-3">
            <h2 className="font-bold text-sm">待确认订单（{(data?.pending_payments || []).length} 笔）</h2>
            {(data?.pending_payments || []).length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--text-muted)]">当前无待审核订单。</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs tabular-nums">
                  <thead>
                    <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                      <th className="py-2">订单号</th>
                      <th className="py-2">用户</th>
                      <th className="py-2">套餐</th>
                      <th className="py-2 text-right">金额</th>
                      <th className="py-2">下单时间</th>
                      <th className="py-2 text-right">审核操作</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]">
                    {data.pending_payments.map((p: any) => (
                      <tr key={p.id}>
                        <td className="py-2.5 font-mono font-semibold">{p.order_no}</td>
                        <td className="py-2.5">{p.user_email}</td>
                        <td className="py-2.5">
                          <span className={`px-2 py-0.5 rounded font-semibold ${p.tier === 'pro' ? 'badge-signal' : 'badge-accent'}`}>
                            {p.plan_display} ({p.months}个月)
                          </span>
                        </td>
                        <td className="py-2.5 text-right font-bold text-up">¥{p.amount}</td>
                        <td className="py-2.5 text-[var(--text-muted)]">{String(p.created_at || '').slice(0, 16).replace('T', ' ')}</td>
                        <td className="py-2.5 text-right space-x-2 whitespace-nowrap">
                          <button
                            disabled={busy}
                            onClick={() => handlePaymentAction(p.id, 'confirm')}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 text-white font-semibold hover:opacity-90"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" /> 确认收款开通
                          </button>
                          <button
                            disabled={busy}
                            onClick={() => handlePaymentAction(p.id, 'cancel')}
                            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-up"
                          >
                            <XCircle className="w-3.5 h-3.5" /> 取消
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {(data?.expired_payments || []).length > 0 && (
            <div className="card p-4 sm:p-5 space-y-3">
              <h2 className="font-bold text-sm text-[var(--text-secondary)]">近 14 天超时自动作废订单（若已收款可恢复）</h2>
              <div className="divide-y divide-[var(--border-subtle)] text-xs">
                {data.expired_payments.map((p: any) => (
                  <div key={p.id} className="py-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-mono font-semibold mr-2">{p.order_no}</span>
                      <span>{p.user_email}</span>
                      <span className="mx-2 text-[var(--text-muted)]">· {p.plan_display} ¥{p.amount}</span>
                    </div>
                    <button
                      disabled={busy}
                      onClick={() => handlePaymentAction(p.id, 'restore')}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-strong)] font-semibold hover:border-[var(--accent)]"
                    >
                      <RotateCcw className="w-3 h-3" /> 恢复为待确认
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 3: Feedback Inbox */}
      {tab === 'feedback' && (
        <div className="card p-4 sm:p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-bold text-sm">用户反馈与许愿池收件箱</h2>
            <div className="flex flex-wrap items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-xs">
              {([
                ['all', `全部 (${(data?.feedback || []).length})`],
                ['unhandled', `未处理 (${s.unhandled_feedback ?? 0})`],
                ['wish', `✨ 许愿池 (${wishCount})`],
                ['handled', `已处理 (${Math.max(0, (data?.feedback || []).length - (s.unhandled_feedback || 0))})`],
              ] as const).map(([fk, label]) => (
                <button
                  key={fk}
                  type="button"
                  onClick={() => setFeedbackFilter(fk)}
                  className={`px-2.5 py-1 rounded-md font-semibold transition-colors cursor-pointer ${
                    feedbackFilter === fk ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-secondary)]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {filteredFeedback.length === 0 ? (
            <div className="py-8 text-center text-xs text-[var(--text-muted)]">
              {feedbackFilter === 'unhandled'
                ? '当前没有未处理的反馈。'
                : feedbackFilter === 'wish'
                  ? '暂无许愿池需求。'
                  : '暂无用户反馈。'}
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)] text-xs">
              {filteredFeedback.map((f: any) => {
                const sec = String(f.section || '')
                const isWish = sec.startsWith('许愿池')
                const wishTopic = isWish ? sec.replace(/^许愿池\s*[·・:-]?\s*/, '') : ''
                return (
                  <div key={f.id} className="py-3 flex flex-wrap items-start justify-between gap-3">
                    <div className="space-y-1 flex-1 min-w-[240px]">
                      <div className="flex items-center gap-2 flex-wrap">
                        {isWish ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-300 font-semibold">
                            <Sparkles className="w-3 h-3" /> 许愿池{wishTopic ? ` · ${wishTopic}` : ''}
                          </span>
                        ) : (
                          <span className="px-2 py-0.5 rounded badge-accent font-semibold">{f.category || '建议'}</span>
                        )}
                        <span className="text-[var(--text-muted)]">页面：{f.page || '—'}</span>
                        {!isWish && f.section && <span className="text-[var(--text-muted)]">模块：{f.section}</span>}
                        <span className="text-[var(--text-faint)]">{String(f.created_at || '').slice(0, 16).replace('T', ' ')}</span>
                        {f.handled ? (
                          <span className="px-1.5 py-0.5 rounded badge-down font-semibold">
                            已处理{f.handled_by ? ` · ${f.handled_by}` : ''}
                          </span>
                        ) : (
                          <span className="px-1.5 py-0.5 rounded badge-signal font-semibold">待处理</span>
                        )}
                      </div>
                      <p className="text-sm text-[var(--text-primary)] leading-relaxed whitespace-pre-wrap">{f.message}</p>
                      {f.contact && <div className="text-[11px] text-[var(--text-muted)]">联系方式：{f.contact}</div>}
                    </div>
                    {!f.handled && (
                      <button
                        type="button"
                        disabled={handlingFbId === f.id}
                        onClick={() => handleFeedbackDone(f.id)}
                        className="px-3 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] font-semibold hover:bg-[var(--accent)] hover:text-white cursor-pointer disabled:opacity-50"
                      >
                        {handlingFbId === f.id ? '处理中…' : '标记已处理'}
                      </button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: Push Preview + Dynamic Pricing & Payment Guide */}
      {tab === 'push_settings' && (
        <div className="grid lg:grid-cols-2 gap-4">
          {/* Left: Live V2 Digest Preview & Test Send */}
          <div className="card p-4 sm:p-5 space-y-3">
            <h2 className="font-bold text-sm">新版盘后决策简报预览 & 一键自测推送</h2>
            <p className="text-xs text-[var(--text-muted)]">
              输入测试自选股代码（逗号分隔），即时预览会员在微信中收到的新版 6 段决策简报（含自选异动警报 + 官方公告防雷 + 四维温度）。
            </p>
            <div className="flex flex-wrap gap-2">
              <input
                value={previewWl}
                onChange={(e) => setPreviewWl(e.target.value)}
                placeholder="如 002268.SZ,603166.SH,600519.SH"
                className="flex-1 min-w-[200px] px-3 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)] text-xs font-mono outline-none"
              />
              <button
                disabled={previewLoading}
                onClick={() => runPushPreview(false)}
                className="px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white text-xs font-semibold disabled:opacity-50"
              >
                {previewLoading ? '生成中…' : '生成预览'}
              </button>
              <button
                disabled={previewLoading || !data?.email_configured}
                onClick={() => runPushPreview(true, 'email')}
                title={data?.email_configured ? `通过 ${data.email_provider || 'email'} 发送到管理员邮箱` : '尚未配置 RESEND_API_KEY 或 SMTP'}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-semibold disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" /> 发到我邮箱
              </button>
              <button
                disabled={previewLoading || !data?.wx_configured}
                onClick={() => runPushPreview(true, 'wx')}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" /> 发到我微信
              </button>
            </div>

            {previewData && (
              <div className="space-y-2 pt-2">
                <div className="p-2.5 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs">
                  <div className="font-bold text-[var(--accent)]">通知栏短摘要（Plain）：</div>
                  <div className="mt-0.5 text-[var(--text-primary)]">{previewData.plain}</div>
                </div>
                <pre className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs whitespace-pre-wrap leading-relaxed max-h-[460px] overflow-y-auto font-sans text-[var(--text-primary)]">
                  {previewData.markdown}
                </pre>
              </div>
            )}
          </div>

          {/* Right: Dynamic Plan Pricing & Payment Guide */}
          <div className="card p-4 sm:p-5 space-y-4">
            <div>
              <h2 className="font-bold text-sm">双档套餐定价 & 收款方式在线配置</h2>
              <p className="text-xs text-[var(--text-muted)] mt-0.5">
                定价实时存入 Supabase `site_settings`，随时可调整基础会员与进阶专业版价格，无需重新部署代码。
              </p>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
              {Object.entries(plans).map(([k, p]: [string, any]) => (
                <div key={k} className="p-2.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-1">
                  <div className="font-semibold text-[var(--text-primary)]">{p.name}</div>
                  <div className="flex items-center gap-1">
                    <span className="text-[var(--text-muted)]">¥</span>
                    <input
                      type="number"
                      min="1"
                      value={priceDraft[k] ?? ''}
                      onChange={(e) => setPriceDraft((prev) => ({ ...prev, [k]: e.target.value }))}
                      className="w-full px-2 py-1 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] font-mono text-xs outline-none"
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-2.5 text-xs">
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">站长收款联系微信号 / 客服说明</label>
                <input
                  value={payContact}
                  onChange={(e) => setPayContact(e.target.value)}
                  placeholder="例如：微信搜索 xxxxx 备注 Chilam 订单号"
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)] outline-none"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">付款与开通提示文案</label>
                <textarea
                  rows={2}
                  value={payNote}
                  onChange={(e) => setPayNote(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)] outline-none"
                />
              </div>
              <div className="grid sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="block font-medium text-[var(--text-secondary)] mb-1">微信收款码路径 / 链接</label>
                  <input
                    value={payWechatQrUrl}
                    onChange={(e) => setPayWechatQrUrl(e.target.value)}
                    placeholder="/api/v2/payment-qr/wechat"
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)] outline-none font-mono"
                  />
                  {payWechatQrUrl && (
                    <img src={payWechatQrUrl} alt="微信收款码预览" className="w-24 h-24 mt-2 rounded-lg bg-white p-1 border border-[var(--border-subtle)] object-contain" />
                  )}
                </div>
                <div>
                  <label className="block font-medium text-[var(--text-secondary)] mb-1">支付宝收款码路径 / 链接</label>
                  <input
                    value={payAlipayQrUrl}
                    onChange={(e) => setPayAlipayQrUrl(e.target.value)}
                    placeholder="/api/v2/payment-qr/alipay"
                    className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)] outline-none font-mono"
                  />
                  {payAlipayQrUrl && (
                    <img src={payAlipayQrUrl} alt="支付宝收款码预览" className="w-24 h-24 mt-2 rounded-lg bg-white p-1 border border-[var(--border-subtle)] object-contain" />
                  )}
                </div>
              </div>
              <button
                disabled={busy}
                onClick={saveSettings}
                className="w-full py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white font-semibold disabled:opacity-50"
              >
                {busy ? '保存中…' : '保存定价与收款配置'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: Production Ops Health & Agent Telemetry */}
      {tab === 'ops_health' && (
        <div className="space-y-4">
          <div className="card p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-[var(--accent)]" />
                <h2 className="font-bold text-sm">生产发布与核心数据新鲜度</h2>
                {opsHealth?.release_short && (
                  <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-[var(--bg-muted)] text-[var(--text-secondary)]">
                    release {opsHealth.release_short}
                  </span>
                )}
              </div>
              <button
                onClick={loadOpsHealth}
                disabled={opsLoading}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-strong)] text-xs font-semibold hover:border-[var(--accent)]"
              >
                <RefreshCw className={`w-3 h-3 ${opsLoading ? 'animate-spin' : ''}`} /> 刷新巡检
              </button>
            </div>

            <div className="flex flex-wrap gap-2 text-xs">
              {(opsHealth?.publication?.modules || []).map((m: any) => (
                <span
                  key={m.label}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border ${
                    m.stale
                      ? 'border-rose-400/50 bg-rose-500/10 text-rose-600 dark:text-rose-300'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]'
                  }`}
                >
                  <span className={`w-2 h-2 rounded-full ${m.stale ? 'bg-rose-500' : 'bg-emerald-500'}`} />
                  <span className="font-medium">{m.label}</span>
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">{m.date || '—'}</span>
                </span>
              ))}
              {opsHealth?.screener?.date && (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                  <span className="w-2 h-2 rounded-full bg-emerald-500" />
                  <span className="font-medium">选股宽表 ({opsHealth.screener.rows}只)</span>
                  <span className="font-mono text-[11px] text-[var(--text-muted)]">{opsHealth.screener.date}</span>
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
              {(['batch', 'morning', 'health', 'backup'] as const).map((k) => {
                const st = opsHealth?.server_states?.[k] || {}
                const ok = st.available && st.healthy !== false && !['failed', 'error'].includes(String(st.status || '').toLowerCase())
                const toErrList = (v: any): string[] => {
                  if (!v) return []
                  if (Array.isArray(v)) return v.map((x) => (typeof x === 'string' ? x : JSON.stringify(x)))
                  if (typeof v === 'object') {
                    return Object.entries(v).map(([ek, ev]) => `${ek}: ${typeof ev === 'string' ? ev : JSON.stringify(ev)}`)
                  }
                  return [String(v)]
                }
                const errs: string[] = [...toErrList(st.validation_errors), ...toErrList(st.errors)]
                return (
                  <div key={k} className="p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] space-y-1 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold uppercase tracking-wide">{k}</span>
                      <span className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${!st.available ? 'bg-[var(--bg-muted)] text-[var(--text-faint)]' : ok ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-300' : 'bg-rose-500/15 text-rose-600 dark:text-rose-300'}`}>
                        {!st.available ? '本地不可见' : ok ? (st.status || 'healthy') : (st.status || '异常')}
                      </span>
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)] font-mono">
                      日期：{st.date || st.checked_at || '—'}
                    </div>
                    {st.run_id && <div className="text-[10px] text-[var(--text-faint)] font-mono truncate">{st.run_id}</div>}
                    {errs.length > 0 && (
                      <div className="text-[11px] text-rose-600 dark:text-rose-300 truncate" title={errs.join('; ')}>
                        异常：{errs[0]}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>

          {/* Agent Hub 7d Telemetry */}
          {(() => {
            const tel = opsHealth?.agent_telemetry || {}
            const todayTel = tel.today || {}
            const trend: any[] = Array.isArray(tel.daily_trend) ? tel.daily_trend : []
            const byTool: Record<string, number> = tel.by_tool || todayTel.by_tool || {}
            const total7d =
              tel.total_calls ??
              (trend.length ? trend.reduce((acc, r) => acc + Number(r.calls || 0), 0) : Number(todayTel.total_calls || 0))
            return (
              <div className="card p-4 sm:p-5 space-y-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <Bot className="w-4 h-4 text-[var(--accent)]" />
                  <h2 className="font-bold text-sm">Agent Hub 近 7 日调用遥测</h2>
                  <span className="text-xs text-[var(--text-muted)]">
                    近 7 日总调用 <strong className="text-[var(--text-primary)]">{total7d}</strong> 次 · 今日{' '}
                    <strong className="text-[var(--text-primary)]">{todayTel.total_calls ?? 0}</strong> 次
                  </span>
                </div>
                {Object.keys(byTool).length > 0 || trend.length > 0 ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-[var(--text-muted)]">今日工具调用排行</div>
                      {Object.keys(byTool).length > 0 ? (
                        Object.entries(byTool)
                          .sort((a: any, b: any) => Number(b[1]) - Number(a[1]))
                          .map(([tool, cnt]: any) => (
                            <div key={tool} className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)]">
                              <span className="font-mono">{tool}</span>
                              <span className="font-bold text-[var(--accent)]">{cnt}</span>
                            </div>
                          ))
                      ) : (
                        <div className="text-[11px] text-[var(--text-muted)] px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)]">
                          今日暂无工具调用记录
                        </div>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-semibold text-[var(--text-muted)]">近 7 日每日调用</div>
                      {trend.map((row: any) => (
                        <div key={row.date} className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)] tabular-nums">
                          <span className="font-mono">{row.date}</span>
                          <span className="font-semibold">
                            {row.calls ?? 0} 次
                            {row.errors > 0 && <span className="ml-1.5 text-rose-500">({row.errors} 错)</span>}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="text-xs text-[var(--text-muted)]">近 7 日暂无 Agent 调用日志。</div>
                )}
              </div>
            )
          })()}
        </div>
      )}

      {/* Admin Issued Reset Code Modal */}
      {resetResult && (
        <div className="fixed inset-0 z-[121] bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4" onClick={() => setResetResult(null)}>
          <div className="w-full max-w-md rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-bold text-base flex items-center gap-1.5">
              <KeyRound className="w-4 h-4 text-[var(--accent)]" /> 一次性密码重置码
            </h3>
            <div className="space-y-2 text-xs text-[var(--text-secondary)]">
              <div>目标账号：<strong className="text-[var(--text-primary)]">{resetResult.email}</strong></div>
              <div className="p-3 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-strong)] flex items-center justify-between gap-2">
                <span className="font-mono text-lg font-bold tracking-widest text-[var(--accent)]">{resetResult.code}</span>
                <button
                  onClick={() => {
                    navigator.clipboard?.writeText(resetResult.code).catch(() => {})
                    showToast('重置码已复制')
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--accent)] text-white text-xs font-semibold"
                >
                  <Copy className="w-3.5 h-3.5" /> 复制
                </button>
              </div>
              <div className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                {resetResult.note}。请将此码发给用户，让对方在登录弹窗点击「忘记密码」填入邮箱、重置码和新密码即可。
              </div>
            </div>
            <div className="flex justify-end">
              <button onClick={() => setResetResult(null)} className="px-4 py-1.5 rounded-lg bg-[var(--bg-muted)] text-xs font-semibold">
                关闭
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Grant VIP Modal */}
      {grantUser && (
        <div className="fixed inset-0 z-[120] bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4" onClick={() => setGrantUser(null)}>
          <div className="w-full max-w-md rounded-2xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] shadow-2xl p-5 space-y-4" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-bold text-base">手动开通 / 调档 VIP · {grantUser.email}</h3>
            <div className="space-y-3 text-xs">
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">选择会员档位与周期</label>
                <select
                  value={grantPlan}
                  onChange={(e) => setGrantPlan(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)] outline-none"
                >
                  {Object.entries(plans).map(([k, p]: [string, any]) => (
                    <option key={k} value={k}>
                      {p.name}（¥{p.price_cny} / {p.months}个月）
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">自定义开通月数（留空则按所选套餐默认月数）</label>
                <input
                  type="number"
                  min="1"
                  max="36"
                  value={grantMonths}
                  onChange={(e) => setGrantMonths(e.target.value)}
                  placeholder="留空按套餐默认"
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)] outline-none"
                />
              </div>
              <div>
                <label className="block font-medium text-[var(--text-secondary)] mb-1">续期 / 跨档策略（防串档覆盖）</label>
                <select
                  value={grantMode}
                  onChange={(e) => setGrantMode(e.target.value as any)}
                  className="w-full px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)] outline-none"
                >
                  <option value="auto">智能模式：同档累加到期日；跨档自动废止旧档并按新档生效</option>
                  <option value="extend_keep_expiry">补差价升级：保留原剩余天数并累加月数，同时切换为新档位</option>
                  <option value="replace">重置时长：废止旧记录，从今天起按所选月数重新计算</option>
                </select>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setGrantUser(null)} className="px-3 py-1.5 rounded-lg text-xs text-[var(--text-muted)]">
                取消
              </button>
              <button
                disabled={busy}
                onClick={handleGrantVip}
                className="px-4 py-1.5 rounded-lg bg-[var(--accent)] text-white text-xs font-semibold disabled:opacity-50"
              >
                {busy ? '处理中…' : '确认开通 / 续期'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
