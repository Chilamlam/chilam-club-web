import { useCallback, useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  Star,
  BookMarked,
  Crown,
  Plus,
  Trash2,
  Download,
  CheckCircle2,
  QrCode,
  Send,
  Bell,
  AlertTriangle,
  Sparkles,
  Unlink,
  Shield,
  RefreshCw,
  Copy,
  Mail,
  KeyRound,
  Zap,
} from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet, apiSend } from '../lib/api'
import { fmtNum, fmtPct, pctColorClass, toneClass } from '../lib/format'
import { useAutoRefresh } from '../lib/useAutoRefresh'

interface MemberStatus {
  wx_configured: boolean
  wx_bound: boolean
  wx_uid_tail: string
  email_configured?: boolean
  email_provider?: string
  email_push_enabled?: boolean
  email_push_custom?: string
  email_push_target?: string
  prefs: Record<string, boolean>
  payment_guide: {
    contact: string
    note: string
    qr_url: string
    wechat_qr_url?: string
    alipay_qr_url?: string
    has_contact?: boolean
  }
  plans: Record<string, { name: string; tier?: string; months: number; price_cny: number }>
  orders: any[]
}

const PUSH_PREF_ITEMS: { key: string; label: string; desc: string }[] = [
  { key: 'watchlist', label: '你的池子今日体检', desc: '自选股今日涨跌分布、异动红线预警与站内榜单命中' },
  { key: 'watchlist_notices', label: '自选当日官方公告防雷', desc: '抓取前 10 只自选股近 2~3 日交易所公告标题提示' },
  { key: 'relay_temp', label: '四维短线接力温度', desc: '0~100℃ 综合温度分 + 换手晋级/亏钱效应拆解' },
  { key: 'abnormal', label: '全市场严重异动与监管红线', desc: '明日涨停触发、今日贴线(≤1.5%)与近期异动次日反馈' },
  { key: 'mainline', label: '主线延续度与低位高热行业', desc: '近 10 日强势概念重合度 Top3 与申万低位放量行业' },
  { key: 'pools_summary', label: '六大战法池与强势榜汇总', desc: '去噪结构计数汇总（不刷屏罗列杂毛名单）' },
  { key: 'scorecard', label: '榜单历史 5 日超额公示', desc: '近 5 日各榜单中位超额收益与复盘页直达' },
]

const DEFAULT_PLANS: Record<string, { name: string; tier: string; months: number; price_cny: number }> = {
  monthly: { name: '基础会员 · 月卡', tier: 'basic', months: 1, price_cny: 25 },
  quarterly: { name: '基础会员 · 季卡', tier: 'basic', months: 3, price_cny: 60 },
  yearly: { name: '基础会员 · 年卡', tier: 'basic', months: 12, price_cny: 200 },
  pro_monthly: { name: '进阶专业版 · 月卡', tier: 'pro', months: 1, price_cny: 68 },
  pro_quarterly: { name: '进阶专业版 · 季卡', tier: 'pro', months: 3, price_cny: 168 },
  pro_yearly: { name: '进阶专业版 · 年卡', tier: 'pro', months: 12, price_cny: 580 },
}

export function WatchlistPage() {
  const [params, setParams] = useSearchParams()
  const { user, refreshUser, watchlist, toggleWatchlist, openStock, notes, updateNoteStatus, deleteNote, setSearchOpen, setAuthOpen, setPasswordOpen } = useApp()
  const initTab = params.get('tab') || 'pool'
  const [tab, setTab] = useState<'pool' | 'notes' | 'membership'>(
    ['pool', 'notes', 'membership'].includes(initTab) ? (initTab as any) : 'pool'
  )
  const [health, setHealth] = useState<any[]>([])
  const [wlSession, setWlSession] = useState<any>(null)
  const [vipQuoteTime, setVipQuoteTime] = useState<string>('')
  const [wlAutoRefresh, setWlAutoRefresh] = useState(true)
  const [loading, setLoading] = useState(false)

  // Membership & WeChat push state
  const [memberStatus, setMemberStatus] = useState<MemberStatus | null>(null)
  const [memberLoading, setMemberLoading] = useState(false)
  const [qrData, setQrData] = useState<{ url: string; code: string } | null>(null)
  const [wxBusy, setWxBusy] = useState(false)
  const [wxMsg, setWxMsg] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string } | null>(null)
  const [emailEnabled, setEmailEnabled] = useState(true)
  const [emailCustomDraft, setEmailCustomDraft] = useState('')
  const [emailBusy, setEmailBusy] = useState(false)
  const [emailMsg, setEmailMsg] = useState<{ tone: 'ok' | 'warn' | 'err'; text: string } | null>(null)

  // S2-01 Active alerts & Webhook state
  const [alertEnabled, setAlertEnabled] = useState(false)
  const [alertType, setAlertType] = useState<'feishu' | 'wecom' | 'dingtalk'>('feishu')
  const [alertUrlDraft, setAlertUrlDraft] = useState('')
  const [alertMasked, setAlertMasked] = useState('')
  const [alertPctAbs, setAlertPctAbs] = useState('7.0')
  const [alertAbnormal, setAlertAbnormal] = useState(true)
  const [alertEtfGuard, setAlertEtfGuard] = useState(true)
  const [alertLiqShock, setAlertLiqShock] = useState(true)
  const [alertExtDown, setAlertExtDown] = useState('4000')
  const [alertAmtYi, setAlertAmtYi] = useState('20000')
  const [alertPreview, setAlertPreview] = useState<any>(null)
  const [alertBusy, setAlertBusy] = useState(false)
  const [alertMsg, setAlertMsg] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null)
  const [prefsDraft, setPrefsDraft] = useState<Record<string, boolean>>({
    watchlist: true,
    watchlist_notices: true,
    relay_temp: true,
    abnormal: true,
    mainline: true,
    pools_summary: true,
    scorecard: true,
  })
  const [prefsSaving, setPrefsSaving] = useState(false)
  const [planTierTab, setPlanTierTab] = useState<'basic' | 'pro'>('basic')
  const [payMethod, setPayMethod] = useState<'wechat' | 'alipay'>('wechat')
  const [orderBusyKey, setOrderBusyKey] = useState<string | null>(null)
  const [activeOrder, setActiveOrder] = useState<any | null>(null)
  const [lastOrderNotified, setLastOrderNotified] = useState<boolean | null>(null)
  const [orderNotice, setOrderNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null)
  const [copiedOrderNo, setCopiedOrderNo] = useState(false)

  useEffect(() => {
    const t = params.get('tab')
    if (t && ['pool', 'notes', 'membership'].includes(t)) setTab(t as any)
  }, [params])

  const fetchWatchlistHealth = useCallback(async (silent = false) => {
    if (!watchlist.length) {
      setHealth([])
      return
    }
    if (!silent) setLoading(true)
    try {
      const res = await apiSend<{ session?: any; items: any[] }>('/api/v2/watchlist/health', 'POST', { codes: watchlist })
      setHealth(res.items || [])
      if (res.session) setWlSession(res.session)
    } catch {
      if (!silent) setHealth([])
    } finally {
      if (!silent) setLoading(false)
    }
  }, [watchlist])

  const fetchVipFastQuotes = useCallback(async () => {
    if (!watchlist.length || !user?.is_vip) return
    try {
      const res = await apiSend<{ ok: boolean; quote_time?: string; items?: Record<string, any> }>(
        '/api/v2/live/quotes',
        'POST',
        { codes: watchlist.slice(0, 30) }
      )
      if (res.ok && res.items) {
        if (res.quote_time) setVipQuoteTime(res.quote_time)
        setHealth((prev) =>
          prev.map((row) => {
            const q = res.items?.[row.code]
            if (!q) return row
            return {
              ...row,
              close: q.price ?? row.close,
              pct_chg: q.pct_chg ?? row.pct_chg,
              is_live: true,
            }
          })
        )
      }
    } catch {
      // fallback silently to existing 30s snapshot
    }
  }, [watchlist, user?.is_vip])

  useEffect(() => {
    fetchWatchlistHealth(false)
  }, [fetchWatchlistHealth])

  const isWlLiveSession = wlSession?.mode === 'intraday' || wlSession?.mode === 'auction'
  // VIP: 10s fast quote polling; Free/Guest: 30s global snapshot sync
  useAutoRefresh(
    fetchVipFastQuotes,
    10_000,
    tab === 'pool' && wlAutoRefresh && Boolean(user?.is_vip) && isWlLiveSession && watchlist.length > 0
  )
  useAutoRefresh(
    () => fetchWatchlistHealth(true),
    30_000,
    tab === 'pool' && wlAutoRefresh && !user?.is_vip && isWlLiveSession && watchlist.length > 0
  )

  const loadMemberStatus = useCallback(async () => {
    if (!user?.logged_in) {
      setMemberStatus(null)
      return
    }
    setMemberLoading(true)
    try {
      const res = await apiGet<MemberStatus>('/api/v2/member/status')
      setMemberStatus(res)
      if (res.prefs) setPrefsDraft(res.prefs)
      if (typeof res.email_push_enabled === 'boolean') setEmailEnabled(res.email_push_enabled)
      if (typeof res.email_push_custom === 'string') setEmailCustomDraft(res.email_push_custom)
      apiGet<{ ok: boolean; config?: any; preview?: any }>('/api/v2/member/alerts')
        .then((ar) => {
          if (ar?.ok && ar.config) {
            setAlertEnabled(Boolean(ar.config.enabled))
            setAlertType((ar.config.webhook_type || 'feishu') as any)
            setAlertMasked(ar.config.webhook_masked || '')
            setAlertPctAbs(String(ar.config.watchlist_pct_abs ?? 7.0))
            setAlertAbnormal(ar.config.watchlist_abnormal !== false)
            setAlertEtfGuard(ar.config.etf_guard_alert !== false)
            setAlertLiqShock(ar.config.liquidity_shock_alert !== false)
            setAlertExtDown(String(ar.config.market_extreme_down ?? 4000))
            setAlertAmtYi(String(ar.config.market_amount_yi ?? 20000))
          }
          if (ar?.preview) setAlertPreview(ar.preview)
        })
        .catch(() => {})
    } catch {
      // keep existing state
    } finally {
      setMemberLoading(false)
    }
  }, [user?.logged_in])

  useEffect(() => {
    if (tab === 'membership' && user?.logged_in) {
      loadMemberStatus()
    }
  }, [tab, user?.logged_in, loadMemberStatus])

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

  const handleGenerateQr = async () => {
    setWxBusy(true)
    setWxMsg(null)
    try {
      const res = await apiSend<{ ok: boolean; url: string; code: string }>('/api/v2/member/push/qrcode', 'POST', {})
      setQrData({ url: res.url, code: res.code })
      setWxMsg({ tone: 'ok', text: '二维码已生成（30 分钟内有效），请微信扫码并关注服务号后点击确认绑定。' })
    } catch (e: any) {
      setWxMsg({ tone: 'err', text: e?.message || '二维码生成失败' })
    } finally {
      setWxBusy(false)
    }
  }

  const handleConfirmQr = async () => {
    if (!qrData?.code) return
    setWxBusy(true)
    setWxMsg(null)
    try {
      const res = await apiSend<{ ok: boolean; waiting?: boolean; message?: string; error?: string }>(
        '/api/v2/member/push/confirm',
        'POST',
        { code: qrData.code }
      )
      if (!res.ok) {
        setWxMsg({ tone: res.waiting ? 'warn' : 'err', text: res.error || '暂未检测到扫码，请稍后再试' })
      } else {
        setQrData(null)
        setWxMsg({ tone: 'ok', text: res.message || '绑定成功！' })
        await Promise.all([loadMemberStatus(), refreshUser()])
      }
    } catch (e: any) {
      setWxMsg({ tone: 'err', text: e?.message || '验证失败' })
    } finally {
      setWxBusy(false)
    }
  }

  const handleUnbindWx = async () => {
    if (!window.confirm('确认解除微信推送绑定？解除后将不再收到交易日收盘简报。')) return
    setWxBusy(true)
    setWxMsg(null)
    try {
      const res = await apiSend<{ ok: boolean; message?: string }>('/api/v2/member/push/unbind', 'POST', {})
      setWxMsg({ tone: 'ok', text: res.message || '已解除绑定' })
      await Promise.all([loadMemberStatus(), refreshUser()])
    } catch (e: any) {
      setWxMsg({ tone: 'err', text: e?.message || '解绑失败' })
    } finally {
      setWxBusy(false)
    }
  }

  const handleSendTestPush = async () => {
    setWxBusy(true)
    setWxMsg(null)
    try {
      const res = await apiSend<{ ok: boolean; message?: string }>('/api/v2/member/push/test', 'POST', {})
      setWxMsg({ tone: 'ok', text: res.message || '测试简报已发送到你的微信！' })
    } catch (e: any) {
      setWxMsg({ tone: 'err', text: e?.message || '发送失败' })
    } finally {
      setWxBusy(false)
    }
  }

  const handleSaveEmailPush = async (nextEnabled?: boolean) => {
    setEmailBusy(true)
    setEmailMsg(null)
    const targetEnabled = typeof nextEnabled === 'boolean' ? nextEnabled : emailEnabled
    try {
      const res = await apiSend<{
        ok: boolean
        email_push_enabled: boolean
        email_push_custom: string
        email_push_target: string
        message?: string
      }>('/api/v2/member/push/email', 'PUT', {
        enabled: targetEnabled,
        email: emailCustomDraft.trim(),
      })
      setEmailEnabled(res.email_push_enabled)
      setEmailCustomDraft(res.email_push_custom || '')
      setEmailMsg({ tone: 'ok', text: res.message || '邮件提醒设置已保存' })
      await loadMemberStatus()
    } catch (e: any) {
      setEmailMsg({ tone: 'err', text: e?.message || '保存失败' })
    } finally {
      setEmailBusy(false)
    }
  }

  const handleSendTestEmail = async () => {
    setEmailBusy(true)
    setEmailMsg(null)
    try {
      const res = await apiSend<{ ok: boolean; message?: string }>('/api/v2/member/push/email-test', 'POST', {})
      setEmailMsg({ tone: 'ok', text: res.message || '测试简报已发送到你的邮箱！' })
    } catch (e: any) {
      setEmailMsg({ tone: 'err', text: e?.message || '测试邮件发送失败' })
    } finally {
      setEmailBusy(false)
    }
  }

  const handleSaveAlertConfig = async (clearWebhook = false) => {
    setAlertBusy(true)
    setAlertMsg(null)
    try {
      const res = await apiSend<{ ok: boolean; config?: any; message?: string }>('/api/v2/member/alerts', 'PUT', {
        enabled: alertEnabled,
        webhook_type: alertType,
        webhook_url: alertUrlDraft.trim() || undefined,
        clear_webhook: clearWebhook,
        watchlist_pct_abs: Number(alertPctAbs) || 7.0,
        watchlist_abnormal: alertAbnormal,
        etf_guard_alert: alertEtfGuard,
        liquidity_shock_alert: alertLiqShock,
        market_extreme_down: Number(alertExtDown) || 4000,
        market_amount_yi: Number(alertAmtYi) || 20000,
      })
      if (res?.config) {
        setAlertMasked(res.config.webhook_masked || '')
        if (clearWebhook || alertUrlDraft.trim()) setAlertUrlDraft('')
      }
      setAlertMsg({ tone: 'ok', text: res?.message || '预警规则已保存' })
    } catch (e: any) {
      setAlertMsg({ tone: 'err', text: e?.message || '保存失败' })
    } finally {
      setAlertBusy(false)
    }
  }

  const handleTestWebhook = async () => {
    setAlertBusy(true)
    setAlertMsg(null)
    try {
      const res = await apiSend<{ ok: boolean; message?: string; preview?: any }>('/api/v2/member/alerts/test', 'POST', {})
      if (res?.preview) setAlertPreview(res.preview)
      setAlertMsg({ tone: 'ok', text: res?.message || '测试预警已发送！' })
    } catch (e: any) {
      setAlertMsg({ tone: 'err', text: e?.message || '测试发送失败' })
    } finally {
      setAlertBusy(false)
    }
  }

  const handleSavePrefs = async () => {
    setPrefsSaving(true)
    setWxMsg(null)
    try {
      const res = await apiSend<{ ok: boolean; prefs: Record<string, boolean>; message?: string }>(
        '/api/v2/member/push/prefs',
        'PUT',
        prefsDraft
      )
      if (res.prefs) setPrefsDraft(res.prefs)
      setWxMsg({ tone: 'ok', text: res.message || '已保存推送内容偏好' })
    } catch (e: any) {
      setWxMsg({ tone: 'err', text: e?.message || '保存失败' })
    } finally {
      setPrefsSaving(false)
    }
  }

  const handleCreateOrder = async (planKey: string) => {
    if (!user?.logged_in) {
      setAuthOpen(true)
      return
    }
    setOrderBusyKey(planKey)
    setOrderNotice(null)
    try {
      const res = await apiSend<{ ok: boolean; order?: any; payment_guide?: any; admin_notified?: boolean; message?: string }>(
        '/api/v2/member/orders',
        'POST',
        { plan_key: planKey, payment_method: payMethod }
      )
      setActiveOrder(res.order || null)
      setLastOrderNotified(typeof res.admin_notified === 'boolean' ? res.admin_notified : null)
      setOrderNotice({ tone: 'ok', text: res.message || '订单已创建，请按下方指引核对收款。' })
      await loadMemberStatus()
    } catch (e: any) {
      setOrderNotice({ tone: 'err', text: e?.message || '订单创建失败' })
    } finally {
      setOrderBusyKey(null)
    }
  }

  const copyOrderNo = async (orderNo: string) => {
    if (!orderNo) return
    try {
      await navigator.clipboard.writeText(orderNo)
      setCopiedOrderNo(true)
      setTimeout(() => setCopiedOrderNo(false), 1800)
    } catch {}
  }

  const handleCancelOrder = async (paymentId: number) => {
    if (!window.confirm('确认取消这笔待支付订单？')) return
    setOrderNotice(null)
    try {
      const res = await apiSend<{ ok: boolean; message?: string }>(`/api/v2/member/orders/${paymentId}/cancel`, 'POST', {})
      if (activeOrder?.id === paymentId) setActiveOrder(null)
      setOrderNotice({ tone: 'ok', text: res.message || '订单已取消' })
      await loadMemberStatus()
    } catch (e: any) {
      setOrderNotice({ tone: 'err', text: e?.message || '取消失败' })
    }
  }

  const allPlans = memberStatus?.plans || user?.plans || DEFAULT_PLANS
  const wxBound = memberStatus ? memberStatus.wx_bound : Boolean(user?.wx_bound)
  const wxTail = memberStatus?.wx_uid_tail || user?.wx_uid_tail || ''
  const emailConfigured = memberStatus ? Boolean(memberStatus.email_configured) : true
  const emailPushActive = Boolean(
    (memberStatus ? memberStatus.email_push_enabled !== false : emailEnabled) &&
      (memberStatus?.email_push_target || emailCustomDraft.trim() || user?.email)
  )
  const emailTargetDisplay = memberStatus?.email_push_target || emailCustomDraft.trim() || user?.email || ''
  const visiblePlanEntries = Object.entries(allPlans).filter(([key, plan]) => {
    const t = plan.tier || (key.startsWith('pro_') ? 'pro' : 'basic')
    return t === planTierTab
  })
  const paymentGuide: MemberStatus['payment_guide'] = memberStatus?.payment_guide || {
    contact: '站长微信 / 客服通道（创建订单后展示收款联系方式）',
    note: '创建订单后请备注订单号并联系站长核对收款；确认后 VIP 权益与微信推送立即生效。',
    qr_url: '/api/v2/payment-qr/wechat',
    wechat_qr_url: '/api/v2/payment-qr/wechat',
    alipay_qr_url: '/api/v2/payment-qr/alipay',
  }
  const orders = memberStatus?.orders || []
  const pendingOrders = orders.filter((o: any) => o.status === 'pending')

  const tierLabel = user?.is_admin
    ? '管理员（全站 Pro 权限）'
    : user?.is_vip
      ? user.vip_plan_name || (user.vip_tier === 'pro' ? '进阶专业版' : '基础会员')
      : '免费注册账号'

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
            ['membership', '会员与收盘推送', Crown],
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
            <div className="space-y-1">
              <div className="text-xs text-[var(--text-secondary)]">
                自选标的每日自动比对站内 <strong>涨停梯队、RPS强势榜、阶段新高、六大战法池</strong>，第一时间发现异动与共振。
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                {user?.is_vip ? (
                  <button
                    onClick={() => setWlAutoRefresh((v) => !v)}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md font-semibold border ${
                      wlAutoRefresh && isWlLiveSession
                        ? 'border-amber-400/50 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                        : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                    }`}
                  >
                    <Zap className="w-3 h-3" />
                    {isWlLiveSession
                      ? wlAutoRefresh
                        ? `VIP 10秒极速刷新中${vipQuoteTime ? ` · ${vipQuoteTime.slice(-6, -4)}:${vipQuoteTime.slice(-4, -2)}:${vipQuoteTime.slice(-2)}` : ''}`
                        : '已暂停 VIP 10秒极速刷新（点此恢复）'
                      : 'VIP 权益已就绪：盘中 / 09:25 竞价自动开启 10 秒极速刷新'}
                  </button>
                ) : (
                  <span className="inline-flex items-center gap-1.5 text-[var(--text-muted)]">
                    <span className="px-2 py-0.5 rounded bg-[var(--bg-subtle)] border border-[var(--border-subtle)]">
                      {isWlLiveSession ? '盘中跟随全站 30 秒同步' : '免费档：盘中 30 秒同步'}
                    </span>
                    <button
                      onClick={() => switchTab('membership')}
                      className="text-[var(--accent)] hover:underline font-semibold"
                    >
                      升级 VIP 解锁 10 秒极速 →
                    </button>
                  </span>
                )}
              </div>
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

      {/* TAB 3: Membership, WeChat Push Self-Service & Dual-Tier Subscription */}
      {tab === 'membership' && (
        <div className="space-y-5">
          {/* Top Account & VIP Banner */}
          <div className="card p-5 grid md:grid-cols-3 gap-5 items-center">
            <div className="md:col-span-2 space-y-2">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full badge-signal text-xs font-semibold">
                <Crown className="w-3.5 h-3.5" /> AI 催化挖掘配额 + 每日收盘决策简报（邮件 / 微信）
              </div>
              <h2 className="text-lg font-bold">全站客观行情永久免费 · 会员解锁高额度 AI 挖掘与个性化收盘推送</h2>
              <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                每个交易日收盘后，自动通过<strong>邮件（默认开启、免装 App）</strong>或可选 WxPusher 推送 6 段式复盘简报：<strong>你的自选体检与公告防雷、四维短线接力温度、全市场严重异动监管红线、主线延续度与去噪战法池</strong>。严守客观事实口径，绝不荐股。
              </p>
            </div>
            <div className="p-4 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-bold">当前账号状态</span>
                {user?.is_admin && (
                  <Link
                    to="/admin"
                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md badge-accent font-semibold hover:opacity-90"
                  >
                    <Shield className="w-3 h-3" /> 管理后台
                  </Link>
                )}
              </div>
              {user?.logged_in ? (
                <>
                  <div className="text-[var(--text-secondary)] truncate">{user.email}</div>
                  <div className={user.is_vip ? 'text-down font-bold' : 'text-[var(--text-muted)]'}>
                    {user.is_vip
                      ? `👑 ${tierLabel}${(user.vip_remaining_days ?? 0) > 0 ? `（剩余 ${user.vip_remaining_days} 天）` : ''}`
                      : '免费注册账号（每日 5 次快讯挖掘 / 3 次个股深挖）'}
                  </div>
                  <div className="space-y-1 pt-1 border-t border-[var(--border-subtle)]">
                    <div className="flex items-center gap-1.5">
                      <Mail className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      <span className={emailPushActive ? 'text-down font-semibold truncate' : 'text-[var(--text-muted)]'}>
                        {emailPushActive ? `邮件提醒已开启（${emailTargetDisplay}）` : '邮件提醒已关闭'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Bell className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                      <span className={wxBound ? 'text-down font-semibold' : 'text-[var(--text-muted)]'}>
                        {wxBound ? `WxPusher 已绑定（…${wxTail}）` : 'WxPusher 未绑定（可选）'}
                      </span>
                    </div>
                  </div>
                  <button
                    onClick={() => setPasswordOpen(true)}
                    className="w-full mt-1 inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:border-[var(--accent)] hover:text-[var(--accent)] text-xs font-semibold transition-colors"
                  >
                    <KeyRound className="w-3.5 h-3.5" /> 修改登录密码
                  </button>
                </>
              ) : (
                <button onClick={() => setAuthOpen(true)} className="w-full py-2 rounded-lg bg-[var(--accent)] text-white font-semibold">
                  登录 / 注册账号
                </button>
              )}
            </div>
          </div>

          {/* Warning if VIP disabled email AND hasn't bound WxPusher */}
          {user?.logged_in && user.is_vip && !emailPushActive && !wxBound && (
            <div className="rounded-xl border border-amber-400/50 bg-amber-500/10 p-3.5 flex items-start gap-2.5 text-xs text-amber-700 dark:text-amber-300">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <strong>提醒：你的 VIP 权益已生效，但目前未开启任何收盘推送通道。</strong>
                请在下方开启「每日收盘邮件提醒」（免下载 App，推荐）或绑定 WxPusher，否则交易日收盘简报不会主动送达。
              </div>
            </div>
          )}

          {/* Push Channels & Preferences (Self-Service) */}
          <div className="grid lg:grid-cols-12 gap-4">
            {/* Left: Email Push (Primary, Zero-App) + WxPusher (Optional) */}
            <div className="lg:col-span-5 space-y-4">
              {/* Primary Card: Email Push */}
              <div className="card p-5 space-y-3.5 border-[var(--accent)]/35">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-sm flex items-center gap-1.5">
                      <Mail className="w-4 h-4 text-[var(--accent)]" /> 每日收盘邮件提醒
                      <span className="text-[10px] px-1.5 py-0.5 rounded-full badge-accent font-bold">推荐 · 免装 App</span>
                    </div>
                    <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                      VIP 默认开启，每个交易日收盘后自动发送适配手机阅读的完整简报。
                    </p>
                  </div>
                  {user?.logged_in && (
                    <button
                      onClick={loadMemberStatus}
                      disabled={memberLoading}
                      className="p-1.5 rounded-lg hover:bg-[var(--bg-muted)] text-[var(--text-muted)]"
                      title="刷新状态"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${memberLoading ? 'animate-spin' : ''}`} />
                    </button>
                  )}
                </div>

                {!user?.logged_in ? (
                  <div className="p-4 rounded-xl bg-[var(--bg-subtle)] text-center space-y-2.5 text-xs">
                    <div className="text-[var(--text-secondary)]">登录后即可配置接收邮箱（默认使用注册邮箱）并发送测试简报</div>
                    <button onClick={() => setAuthOpen(true)} className="px-4 py-2 rounded-xl bg-[var(--accent)] text-white font-semibold">
                      立即登录设置
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3 text-xs">
                    <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] cursor-pointer">
                      <div>
                        <div className="font-semibold text-[var(--text-primary)]">开启每日收盘邮件推送</div>
                        <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                          {emailEnabled
                            ? `当前收件箱：${emailTargetDisplay || '未填写'}`
                            : '已暂停发送，随时可重新开启'}
                        </div>
                      </div>
                      <input
                        type="checkbox"
                        checked={emailEnabled}
                        disabled={emailBusy}
                        onChange={(e) => {
                          const next = e.target.checked
                          setEmailEnabled(next)
                          handleSaveEmailPush(next)
                        }}
                        className="w-4 h-4 rounded accent-[var(--accent)]"
                      />
                    </label>

                    <div className="space-y-1.5">
                      <label className="text-[11px] text-[var(--text-muted)] block">
                        自定义接收邮箱（留空则默认发往账号邮箱 <span className="font-mono">{user.email}</span>）
                      </label>
                      <div className="flex gap-2">
                        <input
                          type="email"
                          value={emailCustomDraft}
                          onChange={(e) => setEmailCustomDraft(e.target.value)}
                          placeholder={user.email || '例如 123456@qq.com'}
                          className="flex-1 min-w-0 px-3 py-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs outline-none focus:border-[var(--accent)]"
                        />
                        <button
                          onClick={() => handleSaveEmailPush()}
                          disabled={emailBusy}
                          className="px-3.5 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white font-semibold shrink-0 disabled:opacity-60"
                        >
                          {emailBusy ? '保存中...' : '保存'}
                        </button>
                      </div>
                    </div>

                    <div className="p-2.5 rounded-xl bg-[var(--accent-soft)]/25 border border-[var(--accent)]/20 text-[11px] text-[var(--text-secondary)] leading-relaxed">
                      💡 <strong>微信直接收提醒小技巧：</strong>填写你的 <strong>QQ 邮箱</strong>，并在微信里打开「设置 → 通用 → 辅助功能 → QQ邮箱提醒」，不用装任何新 App 就能在微信里秒弹盘后简报。
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        onClick={handleSendTestEmail}
                        disabled={emailBusy || !emailConfigured}
                        className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl border border-[var(--accent)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white font-semibold transition-colors disabled:opacity-50"
                      >
                        <Send className="w-3.5 h-3.5" />{' '}
                        {emailBusy
                          ? '发送中...'
                          : emailConfigured
                            ? `发送一封测试简报到 ${emailTargetDisplay || '我邮箱'}`
                            : '站点邮件通道待站长启用'}
                      </button>
                    </div>

                    {emailMsg && (
                      <div
                        className={`p-2.5 rounded-lg text-xs ${
                          emailMsg.tone === 'ok'
                            ? 'bg-[var(--down-soft)] text-down'
                            : emailMsg.tone === 'warn'
                              ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                              : 'bg-[var(--up-soft)] text-up'
                        }`}
                      >
                        {emailMsg.text}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Secondary Card: WxPusher Binding (Optional) */}
              <div className="card p-5 space-y-3.5">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-bold text-sm flex items-center gap-1.5">
                      <QrCode className="w-4 h-4 text-[var(--text-muted)]" /> WxPusher 推送绑定
                      <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-[var(--bg-muted)] text-[var(--text-muted)] font-medium">可选</span>
                    </div>
                    <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                      适合已安装 WxPusher 客户端的用户；如不想装额外 App，用上方邮件提醒即可。
                    </p>
                  </div>
                </div>

              {!user?.logged_in ? (
                <div className="p-4 rounded-xl bg-[var(--bg-subtle)] text-center space-y-2.5 text-xs">
                  <div className="text-[var(--text-secondary)]">登录后即可 10 秒扫码绑定微信，并自定义推送模块</div>
                  <button onClick={() => setAuthOpen(true)} className="px-4 py-2 rounded-xl bg-[var(--accent)] text-white font-semibold">
                    立即登录绑定
                  </button>
                </div>
              ) : wxBound ? (
                <div className="space-y-3">
                  <div className="p-3.5 rounded-xl bg-[var(--down-soft)]/50 border border-[var(--border-subtle)] text-xs space-y-1">
                    <div className="font-bold text-down flex items-center gap-1.5">
                      <CheckCircle2 className="w-4 h-4" /> 已绑定微信推送（UID 尾号 …{wxTail}）
                    </div>
                    <div className="text-[var(--text-secondary)]">
                      {user.is_vip
                        ? '你的账号处于 VIP 有效期，每个交易日收盘后将自动按右侧勾选模块推送专属简报。'
                        : '微信已绑定！你现在可以先点下方按钮预览测试一条简报；开通任意 VIP 后即可每个交易日自动接收。'}
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={handleSendTestPush}
                      disabled={wxBusy}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white text-xs font-semibold disabled:opacity-60"
                    >
                      <Send className="w-3.5 h-3.5" /> {wxBusy ? '发送中...' : '发送一条今日测试简报到我微信'}
                    </button>
                    <button
                      onClick={handleUnbindWx}
                      disabled={wxBusy}
                      className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-[var(--border-strong)] text-xs text-[var(--text-muted)] hover:text-up disabled:opacity-60"
                    >
                      <Unlink className="w-3.5 h-3.5" /> 解绑
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  {qrData ? (
                    <div className="p-4 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-3 text-center">
                      <img
                        src={qrData.url}
                        alt="WxPusher 绑定二维码"
                        className="w-44 h-44 mx-auto rounded-lg bg-white p-1.5 border border-[var(--border-subtle)]"
                      />
                      <ol className="text-left text-[11px] text-[var(--text-secondary)] space-y-1 max-w-xs mx-auto list-decimal list-inside">
                        <li>微信扫描上方二维码，关注「WxPusher 消息推送服务」；</li>
                        <li>确认关注后，点击下方蓝色「我已扫码，完成绑定」按钮；</li>
                        <li>绑定后即可立即发送一条测试简报核对效果。</li>
                      </ol>
                      <div className="flex gap-2 justify-center">
                        <button
                          onClick={handleConfirmQr}
                          disabled={wxBusy}
                          className="px-4 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white text-xs font-semibold disabled:opacity-60"
                        >
                          {wxBusy ? '核验中...' : '我已扫码，完成绑定'}
                        </button>
                        <button
                          onClick={handleGenerateQr}
                          disabled={wxBusy}
                          className="px-3 py-2 rounded-xl border border-[var(--border-strong)] text-xs font-semibold"
                        >
                          换一个码
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="p-4 rounded-xl bg-[var(--bg-subtle)] space-y-3 text-xs">
                      <div className="text-[var(--text-secondary)] leading-relaxed">
                        点击下方按钮生成专属绑定二维码，微信扫一扫关注推送服务号即可接收盘后决策简报（支持随时解绑）。
                      </div>
                      <button
                        onClick={handleGenerateQr}
                        disabled={wxBusy}
                        className="w-full inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white font-semibold disabled:opacity-60"
                      >
                        <QrCode className="w-4 h-4" /> {wxBusy ? '生成中...' : '生成微信绑定二维码'}
                      </button>
                    </div>
                  )}
                </div>
              )}

              {wxMsg && (
                <div
                  className={`p-2.5 rounded-lg text-xs ${
                    wxMsg.tone === 'ok'
                      ? 'bg-[var(--down-soft)] text-down'
                      : wxMsg.tone === 'warn'
                        ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        : 'bg-[var(--up-soft)] text-up'
                  }`}
                >
                  {wxMsg.text}
                </div>
              )}
              </div>
            </div>

            {/* Right: 7 Push Module Preferences */}
            <div className="lg:col-span-7 card p-5 space-y-3.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-bold text-sm flex items-center gap-1.5">
                    <Bell className="w-4 h-4 text-[var(--accent)]" /> 每日推送内容偏好设置
                  </div>
                  <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                    按你的交易风格勾选真正需要的内容模块，避免信息过载。
                  </p>
                </div>
                {user?.logged_in && (
                  <button
                    onClick={handleSavePrefs}
                    disabled={prefsSaving}
                    className="px-3.5 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white text-xs font-semibold disabled:opacity-60"
                  >
                    {prefsSaving ? '保存中...' : '保存推送偏好'}
                  </button>
                )}
              </div>

              <div className="grid sm:grid-cols-2 gap-2.5">
                {PUSH_PREF_ITEMS.map((item) => {
                  const checked = prefsDraft[item.key] !== false
                  return (
                    <label
                      key={item.key}
                      className={`flex items-start gap-2.5 p-2.5 rounded-xl border cursor-pointer transition-colors ${
                        checked
                          ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)]/25'
                          : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 opacity-75'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!user?.logged_in}
                        onChange={(e) => setPrefsDraft((prev) => ({ ...prev, [item.key]: e.target.checked }))}
                        className="mt-0.5 rounded accent-[var(--accent)]"
                      />
                      <div className="min-w-0">
                        <div className="text-xs font-semibold">{item.label}</div>
                        <div className="text-[11px] text-[var(--text-muted)] leading-snug mt-0.5">{item.desc}</div>
                      </div>
                    </label>
                  )
                })}
              </div>
            </div>
          </div>

          {/* S2-01: Active Alerts & Feishu/WeCom/DingTalk Webhook */}
          <div className="card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-[var(--accent)]" />
                <h3 className="font-bold text-sm">主动预警 &amp; 飞书 / 企业微信 / 钉钉 Webhook</h3>
                {alertMasked && (
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-300 font-semibold">
                    已绑定机器人
                  </span>
                )}
              </div>
              <label className="inline-flex items-center gap-2 text-xs font-semibold cursor-pointer">
                <input
                  type="checkbox"
                  checked={alertEnabled}
                  disabled={!user?.logged_in}
                  onChange={(e) => setAlertEnabled(e.target.checked)}
                  className="w-4 h-4 rounded accent-[var(--accent)]"
                />
                启用主动预警推送
              </label>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="space-y-2.5">
                <div className="flex items-center gap-2">
                  <select
                    value={alertType}
                    disabled={!user?.logged_in}
                    onChange={(e) => setAlertType(e.target.value as any)}
                    className="px-2.5 py-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] font-semibold"
                  >
                    <option value="feishu">飞书机器人</option>
                    <option value="wecom">企业微信机器人</option>
                    <option value="dingtalk">钉钉机器人</option>
                  </select>
                  <input
                    value={alertUrlDraft}
                    disabled={!user?.logged_in}
                    onChange={(e) => setAlertUrlDraft(e.target.value)}
                    placeholder={alertMasked ? `已保存：${alertMasked}（留空保持不变）` : '粘贴 HTTPS 官方群机器人 Webhook 地址'}
                    className="flex-1 px-3 py-2 rounded-xl border border-[var(--border-strong)] bg-[var(--bg-subtle)] outline-none focus:border-[var(--accent)]"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--text-muted)]">自选涨跌阈值 (±%)</span>
                    <input
                      type="number"
                      step="0.5"
                      min="1"
                      max="20"
                      value={alertPctAbs}
                      disabled={!user?.logged_in}
                      onChange={(e) => setAlertPctAbs(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--text-muted)]">极端普跌 (家)</span>
                    <input
                      type="number"
                      step="100"
                      min="1000"
                      max="5500"
                      value={alertExtDown}
                      disabled={!user?.logged_in}
                      onChange={(e) => setAlertExtDown(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[11px] text-[var(--text-muted)]">成交额阈值 (亿)</span>
                    <input
                      type="number"
                      step="1000"
                      min="5000"
                      max="50000"
                      value={alertAmtYi}
                      disabled={!user?.logged_in}
                      onChange={(e) => setAlertAmtYi(e.target.value)}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-subtle)]"
                    />
                  </label>
                </div>
                <div className="space-y-1.5">
                  <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                    <input
                      type="checkbox"
                      checked={alertAbnormal}
                      disabled={!user?.logged_in}
                      onChange={(e) => setAlertAbnormal(e.target.checked)}
                      className="rounded accent-[var(--accent)]"
                    />
                    自选股命中「明日涨停可触严重异动红线」时推送告警
                  </label>
                  <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                    <input
                      type="checkbox"
                      checked={alertEtfGuard}
                      disabled={!user?.logged_in}
                      onChange={(e) => setAlertEtfGuard(e.target.checked)}
                      className="rounded accent-[var(--accent)]"
                    />
                    大盘宽基 ETF（沪深300/上证50）异常放量或大额净申购时推送观察提醒
                  </label>
                  <label className="flex items-center gap-2 text-xs text-[var(--text-secondary)]">
                    <input
                      type="checkbox"
                      checked={alertLiqShock}
                      disabled={!user?.logged_in}
                      onChange={(e) => setAlertLiqShock(e.target.checked)}
                      className="rounded accent-[var(--accent)]"
                    />
                    极端流动性压力（IM 深度年化贴水或全市场大面积跌停）时推送风险预警
                  </label>
                </div>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    onClick={() => handleSaveAlertConfig(false)}
                    disabled={!user?.logged_in || alertBusy}
                    className="px-3.5 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white font-semibold disabled:opacity-50"
                  >
                    {alertBusy ? '保存中…' : '保存预警规则'}
                  </button>
                  <button
                    onClick={handleTestWebhook}
                    disabled={!user?.logged_in || alertBusy || !alertMasked}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[var(--accent)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white font-semibold disabled:opacity-50"
                  >
                    <Send className="w-3.5 h-3.5" /> 发送测试预警
                  </button>
                  {alertMasked && (
                    <button
                      onClick={() => handleSaveAlertConfig(true)}
                      disabled={alertBusy}
                      className="px-3 py-2 rounded-xl border border-[var(--border-strong)] text-[var(--text-muted)] hover:text-rose-500"
                    >
                      解绑
                    </button>
                  )}
                </div>
                {alertMsg && (
                  <div className={`text-xs px-3 py-2 rounded-lg ${alertMsg.tone === 'ok' ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300' : 'bg-rose-500/10 text-rose-600 dark:text-rose-300'}`}>
                    {alertMsg.text}
                  </div>
                )}
              </div>

              <div className="p-3.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[var(--text-primary)]">当前触发预览</span>
                  <span className="text-[11px] text-[var(--text-muted)]">
                    {alertPreview ? `命中 ${alertPreview.count || 0} 条 · ${alertPreview.is_live ? '盘中实时' : '收盘口径'}` : '登录后自动评估'}
                  </span>
                </div>
                {alertPreview?.triggers?.length > 0 ? (
                  <div className="space-y-1.5 max-h-40 overflow-y-auto">
                    {alertPreview.triggers.map((t: any, idx: number) => (
                      <div key={idx} className="p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                        <div className="font-semibold text-[var(--text-primary)]">{t.title}</div>
                        <div className="text-[11px] text-[var(--text-muted)]">{t.detail}</div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="text-[11px] text-[var(--text-muted)] leading-relaxed">
                    当前自选股与全市场均未触及预警阈值。仅支持官方 HTTPS 机器人域名（飞书 / 企业微信 / 钉钉），保障账号安全。
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Tiered AI Quota & Push Comparison */}
          <div className="card p-5 overflow-x-auto">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <div className="font-bold text-sm">AI 催化挖掘与收盘推送分级权益对照</div>
              <span className="text-[11px] text-[var(--text-muted)]">全站客观行情永久免费 · 推送仅提供客观事实与风险红线，绝不荐股</span>
            </div>
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-[var(--border-subtle)] text-[var(--text-muted)] text-left">
                  <th className="py-2 pr-3">权益项目</th>
                  <th className="py-2 px-3">免费账号</th>
                  <th className="py-2 px-3 text-[var(--accent)]">基础会员（Basic）</th>
                  <th className="py-2 pl-3 text-signal">进阶专业版（Pro）</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]">
                <tr>
                  <td className="py-2.5 pr-3 font-medium">全站盘面 / 异动监控 / RPS / 缠论 K 线</td>
                  <td className="py-2.5 px-3">完整免费</td>
                  <td className="py-2.5 px-3">完整免费</td>
                  <td className="py-2.5 pl-3">完整免费</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-medium">盘中行情刷新节奏（含 09:25 集合竞价）</td>
                  <td className="py-2.5 px-3">全站 30 秒半实时</td>
                  <td className="py-2.5 px-3 font-semibold text-[var(--accent)]">自选 &amp; 个股 10 秒极速 + 全站 30 秒</td>
                  <td className="py-2.5 pl-3 font-semibold text-signal">自选 &amp; 个股 10 秒极速 + 全站 30 秒</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-medium">7×24 快讯 & 公告一键催化挖掘</td>
                  <td className="py-2.5 px-3">5 次 / 日</td>
                  <td className="py-2.5 px-3 font-semibold text-[var(--accent)]">30 次 / 日</td>
                  <td className="py-2.5 pl-3 font-semibold text-signal">100 次 / 日</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-medium">个股 AI 龙头定位与扩散拆解</td>
                  <td className="py-2.5 px-3">3 次 / 日</td>
                  <td className="py-2.5 px-3 font-semibold text-[var(--accent)]">15 次 / 日</td>
                  <td className="py-2.5 pl-3 font-semibold text-signal">50 次 / 日</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-medium">可选 AI 模型引擎</td>
                  <td className="py-2.5 px-3">MiniMax-M3.1-Flash</td>
                  <td className="py-2.5 px-3">MiniMax-M3.1-Flash</td>
                  <td className="py-2.5 pl-3 font-semibold">Flash + MiniMax-M4 深度推理</td>
                </tr>
                <tr>
                  <td className="py-2.5 pr-3 font-medium">交易日收盘 6 段式决策简报（邮件 + 可选微信）</td>
                  <td className="py-2.5 px-3 text-[var(--text-faint)]">网页免费看公开版</td>
                  <td className="py-2.5 px-3 text-down font-semibold">包含（含自选体检 + 公告防雷 + 偏好定制）</td>
                  <td className="py-2.5 pl-3 text-down font-semibold">包含（全模块 + 深度模型权益）</td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Dual-Tier Subscription Plan Selector & Order Creation */}
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="inline-flex p-1 rounded-xl bg-[var(--bg-muted)] border border-[var(--border-subtle)]">
                <button
                  onClick={() => setPlanTierTab('basic')}
                  className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    planTierTab === 'basic'
                      ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  基础会员（Flash + 每日收盘推送）
                </button>
                <button
                  onClick={() => setPlanTierTab('pro')}
                  className={`inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    planTierTab === 'pro'
                      ? 'bg-[var(--bg-surface)] text-signal shadow-xs'
                      : 'text-[var(--text-secondary)]'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5" /> 进阶专业版（含 M4 高额度 + 收盘推送）
                </button>
              </div>

              <div className="flex items-center gap-2 text-xs">
                <span className="text-[var(--text-muted)]">付款方式：</span>
                {([
                  ['wechat', '微信支付'],
                  ['alipay', '支付宝'],
                ] as const).map(([m, lbl]) => (
                  <button
                    key={m}
                    onClick={() => setPayMethod(m)}
                    className={`px-2.5 py-1 rounded-lg border text-xs font-medium ${
                      payMethod === m
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]/40 text-[var(--accent)]'
                        : 'border-[var(--border-subtle)] text-[var(--text-secondary)]'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            {orderNotice && (
              <div
                className={`p-3 rounded-xl text-xs ${
                  orderNotice.tone === 'ok' ? 'bg-[var(--down-soft)] text-down' : 'bg-[var(--up-soft)] text-up'
                }`}
              >
                {orderNotice.text}
              </div>
            )}

            <div className="grid md:grid-cols-3 gap-4 tabular-nums">
              {visiblePlanEntries.map(([key, plan]) => {
                const isRec = key === 'quarterly' || key === 'pro_quarterly'
                const isPro = planTierTab === 'pro'
                return (
                  <div
                    key={key}
                    className={`card p-5 flex flex-col justify-between gap-4 ${
                      isRec ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/25' : ''
                    }`}
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-base">{plan.name}</span>
                        {isRec && (
                          <span className={`text-[10px] px-2 py-0.5 rounded-full font-bold ${isPro ? 'badge-signal' : 'badge-accent'}`}>
                            推荐
                          </span>
                        )}
                      </div>
                      <div className="text-3xl font-bold">¥{plan.price_cny}</div>
                      <div className="text-xs text-[var(--text-muted)]">
                        {plan.months} 个月 · 折合 ¥{(plan.price_cny / Math.max(1, plan.months)).toFixed(2)} / 月
                      </div>
                      <ul className="pt-2 space-y-1.5 text-xs text-[var(--text-secondary)]">
                        <li className="flex items-center gap-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5 text-down shrink-0" />
                          交易日收盘 6 段式决策简报（邮件免装 App + 可选微信）
                        </li>
                        <li className="flex items-center gap-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5 text-down shrink-0" />
                          自选体检 + 严重异动红线 + 官方公告防雷
                        </li>
                        <li className="flex items-center gap-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5 text-down shrink-0" />
                          {isPro
                            ? '每日 100 次快讯挖掘 / 50 次个股拆解 + M4 模型'
                            : '每日 30 次快讯挖掘 / 15 次个股拆解（Flash）'}
                        </li>
                      </ul>
                    </div>
                    <button
                      onClick={() => handleCreateOrder(key)}
                      disabled={orderBusyKey === key}
                      className={`w-full py-2.5 rounded-xl text-xs font-semibold transition-colors disabled:opacity-60 ${
                        isRec
                          ? 'bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white'
                          : 'bg-[var(--bg-muted)] hover:bg-[var(--accent-soft)] text-[var(--text-primary)]'
                      }`}
                    >
                      {!user?.logged_in
                        ? '登录后开通订阅'
                        : orderBusyKey === key
                          ? '创建订单中...'
                          : '创建订阅订单'}
                    </button>
                  </div>
                )
              })}
            </div>

            {/* Active Payment Guide (shown when user has pending orders or just created one) */}
            {(activeOrder || pendingOrders.length > 0) && (() => {
              const curOrder = activeOrder || pendingOrders[0]
              const isAli = curOrder?.payment_method === 'alipay'
              const qrSrc = isAli
                ? (paymentGuide.alipay_qr_url || paymentGuide.qr_url || '')
                : (paymentGuide.wechat_qr_url || paymentGuide.qr_url || '')
              return (
                <div className="card p-5 border-[var(--accent)]/40 bg-[var(--accent-soft)]/15 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-bold text-sm">待核对订单与扫码付款指引</span>
                      {lastOrderNotified === true && (
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--down-soft)] text-down font-semibold">
                          ✓ 已微信通知站长核对
                        </span>
                      )}
                      {lastOrderNotified === false && (
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold">
                          ⚠️ 自动通知未送达，付款后请务必手动联系站长
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                        订单号：{curOrder?.order_no}
                      </span>
                      <button
                        onClick={() => copyOrderNo(String(curOrder?.order_no || ''))}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-strong)] text-[11px] font-medium hover:border-[var(--accent)]"
                      >
                        <Copy className="w-3 h-3" /> {copiedOrderNo ? '已复制' : '复制'}
                      </button>
                    </div>
                  </div>
                  <div className="grid md:grid-cols-3 gap-4 items-center text-xs">
                    <div className="md:col-span-2 space-y-2 text-[var(--text-secondary)]">
                      <div>
                        <span className="text-[var(--text-muted)]">应付金额：</span>
                        <strong className="text-base text-up font-bold">¥{curOrder?.amount}</strong>
                        <span className="mx-2 text-[var(--text-faint)]">|</span>
                        <span className="text-[var(--text-muted)]">支付方式：</span>
                        <strong className="text-[var(--text-primary)]">{isAli ? '支付宝扫码' : '微信扫码'}</strong>
                      </div>
                      <div>
                        <span className="text-[var(--text-muted)]">收款与核对方式：</span>
                        <strong className="text-[var(--text-primary)]">{paymentGuide.contact}</strong>
                      </div>
                      <div className="leading-relaxed">{paymentGuide.note}</div>
                      <div className="text-[11px] text-[var(--text-muted)]">
                        提示：站长点击确认收款后，系统将自动向你的邮箱（及已绑定的 WxPusher）发送「👑 会员已开通」回执。
                      </div>
                    </div>
                    {qrSrc && (
                      <div className="text-center space-y-1">
                        <img
                          src={qrSrc}
                          alt={isAli ? '支付宝收款码' : '微信收款码'}
                          className="w-44 h-44 mx-auto rounded-xl bg-white p-1.5 border border-[var(--border-subtle)] object-contain shadow-xs"
                        />
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {isAli ? '请使用支付宝扫码并备注订单号' : '请使用微信扫码并备注订单号'}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )
            })()}

            {/* User's Order History */}
            {user?.logged_in && orders.length > 0 && (
              <div className="card overflow-hidden">
                <div className="px-4 py-3 border-b border-[var(--border-subtle)] font-bold text-xs">我的订阅订单记录</div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs tabular-nums">
                    <thead>
                      <tr className="bg-[var(--bg-subtle)] text-[var(--text-muted)] text-left border-b border-[var(--border-subtle)]">
                        <th className="py-2 px-4">订单号</th>
                        <th className="py-2 px-3">套餐</th>
                        <th className="py-2 px-3 text-right">金额</th>
                        <th className="py-2 px-3">状态</th>
                        <th className="py-2 px-3">创建时间</th>
                        <th className="py-2 px-4 text-right">操作</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]">
                      {orders.map((o: any) => {
                        const pInfo = allPlans[o.plan_name]
                        const statusMap: Record<string, { label: string; cls: string }> = {
                          pending: { label: '待站长核对', cls: 'badge-signal' },
                          completed: { label: '已开通', cls: 'bg-[var(--down-soft)] text-down' },
                          confirmed: { label: '已开通', cls: 'bg-[var(--down-soft)] text-down' },
                          cancelled: { label: '已取消', cls: 'bg-[var(--bg-muted)] text-[var(--text-muted)]' },
                          expired: { label: '已超时作废', cls: 'bg-[var(--bg-muted)] text-[var(--text-muted)]' },
                        }
                        const st = statusMap[o.status] || { label: o.status, cls: 'bg-[var(--bg-muted)]' }
                        return (
                          <tr key={o.id}>
                            <td className="py-2.5 px-4 font-mono text-[11px]">{o.order_no}</td>
                            <td className="py-2.5 px-3 font-medium">{pInfo?.name || o.plan_name}</td>
                            <td className="py-2.5 px-3 text-right font-bold">¥{o.amount}</td>
                            <td className="py-2.5 px-3">
                              <span className={`text-[11px] px-2 py-0.5 rounded font-semibold ${st.cls}`}>{st.label}</span>
                            </td>
                            <td className="py-2.5 px-3 text-[var(--text-muted)]">
                              {String(o.created_at || '').slice(0, 16).replace('T', ' ')}
                            </td>
                            <td className="py-2.5 px-4 text-right">
                              {o.status === 'pending' ? (
                                <button
                                  onClick={() => handleCancelOrder(o.id)}
                                  className="text-[11px] text-[var(--text-muted)] hover:text-up font-medium"
                                >
                                  取消订单
                                </button>
                              ) : (
                                <span className="text-[var(--text-faint)]">—</span>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
