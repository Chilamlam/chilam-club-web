import React, { lazy, Suspense, useState } from 'react'
import { NavLink, useLocation } from 'react-router-dom'
import {
  Compass,
  Sunrise,
  Flame,
  Filter,
  ClipboardCheck,
  Star,
  Wrench,
  Search,
  Sun,
  Moon,
  User,
  MessageSquarePlus,
  Sparkles,
  Crown,
  X,
  LogOut,
  KeyRound,
  Bot,
} from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiSend } from '../lib/api'

const SearchModal = lazy(() => import('./SearchModal').then((m) => ({ default: m.SearchModal })))
const StockDrawer = lazy(() => import('./StockDrawer').then((m) => ({ default: m.StockDrawer })))
const AgentConnectModal = lazy(() => import('./AgentConnectModal').then((m) => ({ default: m.AgentConnectModal })))

const NAV_ITEMS = [
  { to: '/', label: '今日驾驶舱', short: '驾驶舱', hint: '10 秒定调全天盘面', icon: Compass },
  { to: '/auction', label: '集合竞价台', short: '竞价', hint: '09:25 定格快照与全天对照', icon: Sunrise },
  { to: '/market', label: '盘面与主线', short: '盘面', hint: '情绪、题材周期与行业信号', icon: Flame },
  { to: '/stocks', label: '选股与诊股', short: '选股', hint: '连板、RPS、突破与 K 线', icon: Filter },
  { to: '/review', label: '盘后复盘台', short: '复盘', hint: '收盘摘要、计划与战绩', icon: ClipboardCheck },
  { to: '/watchlist', label: '自选与档案', short: '自选', hint: '我的池子与个人跟踪', icon: Star },
  { to: '/toolbox', label: '扩展工具箱', short: '工具', hint: '快讯、宏观、可转债与期权', icon: Wrench },
]

function AuthModal() {
  const { authOpen, setAuthOpen, refreshUser, showToast, user } = useApp()
  const [mode, setMode] = useState<'login' | 'register' | 'forgot'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [resetCode, setResetCode] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [codeSentMsg, setCodeSentMsg] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  if (!authOpen) return null

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErr('')
    setBusy(true)
    try {
      await apiSend(mode === 'login' ? '/api/v2/auth/login' : '/api/v2/auth/register', 'POST', { email, password })
      await refreshUser()
      setAuthOpen(false)
      showToast(mode === 'login' ? '登录成功，已同步自选池' : '注册成功，欢迎加入 Chilam Club')
    } catch (ex: any) {
      setErr(ex.message || '操作失败')
    } finally {
      setBusy(false)
    }
  }

  const sendResetCode = async () => {
    if (!email.trim()) {
      setErr('请先填写你的注册邮箱')
      return
    }
    setErr('')
    setCodeSentMsg('')
    setBusy(true)
    try {
      const res = await apiSend<{ ok: boolean; status?: string; message?: string }>('/api/v2/auth/forgot-password', 'POST', { email })
      setCodeSentMsg(res.message || '重置码已发送，请查收邮件或微信推送。')
    } catch (ex: any) {
      setErr(ex.message || '发送失败')
    } finally {
      setBusy(false)
    }
  }

  const submitReset = async (e: React.FormEvent) => {
    e.preventDefault()
    setErr('')
    setBusy(true)
    try {
      const res = await apiSend<{ ok: boolean; message?: string }>('/api/v2/auth/reset-password', 'POST', {
        email,
        code: resetCode,
        new_password: newPassword,
        confirm_password: confirmPassword,
      })
      showToast(res.message || '密码重置成功，请用新密码登录')
      setPassword('')
      setResetCode('')
      setNewPassword('')
      setConfirmPassword('')
      setCodeSentMsg('')
      setMode('login')
    } catch (ex: any) {
      setErr(ex.message || '重置失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[105] bg-black/50 flex items-center justify-center p-4" onClick={() => setAuthOpen(false)}>
      <div className="w-full max-w-md card p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-lg font-bold">
              {mode === 'login' ? '登录 Chilam Club' : mode === 'register' ? '免费注册账号' : '找回 / 重置密码'}
            </h3>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              {mode === 'forgot'
                ? '系统会优先向你绑定的微信或注册邮箱发送 15 分钟有效重置码。'
                : '全站客观行情与选股免费开放；登录即可云端同步自选池与研究档案。'}
            </p>
          </div>
          <button onClick={() => setAuthOpen(false)} className="p-1 rounded-lg hover:bg-[var(--bg-muted)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex gap-1 p-1 rounded-lg bg-[var(--bg-muted)]">
          <button
            onClick={() => { setMode('login'); setErr(''); setCodeSentMsg('') }}
            className={`flex-1 py-1.5 rounded-md text-xs font-semibold ${mode === 'login' ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-muted)]'}`}
          >
            账号登录
          </button>
          <button
            onClick={() => { setMode('register'); setErr(''); setCodeSentMsg('') }}
            className={`flex-1 py-1.5 rounded-md text-xs font-semibold ${mode === 'register' ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-muted)]'}`}
          >
            免费注册
          </button>
          <button
            onClick={() => { setMode('forgot'); setErr('') }}
            className={`flex-1 py-1.5 rounded-md text-xs font-semibold ${mode === 'forgot' ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-muted)]'}`}
          >
            忘记密码
          </button>
        </div>

        {mode === 'forgot' ? (
          <form onSubmit={submitReset} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">注册邮箱</label>
              <div className="flex gap-2">
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="flex-1 min-w-0 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                />
                <button
                  type="button"
                  disabled={busy}
                  onClick={sendResetCode}
                  className="px-3 py-2 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white text-xs font-semibold whitespace-nowrap transition-colors disabled:opacity-50"
                >
                  {busy ? '发送中…' : '获取重置码'}
                </button>
              </div>
            </div>

            {codeSentMsg && (
              <div className="text-xs bg-[var(--down-soft)] text-down px-3 py-2 rounded-lg whitespace-pre-line leading-relaxed">
                {codeSentMsg}
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">收到的重置码（8 位）</label>
              <input
                type="text"
                required
                value={resetCode}
                onChange={(e) => setResetCode(e.target.value)}
                placeholder="输入邮件、微信或站长给你的重置码"
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm font-mono outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div className="grid sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">新密码</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  placeholder="至少 6 位"
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">确认新密码</label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="再次输入新密码"
                  className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
                />
              </div>
            </div>
            {err && <div className="text-xs text-up bg-[var(--up-soft)] px-3 py-2 rounded-lg">{err}</div>}
            <button
              disabled={busy}
              className="w-full py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white text-sm font-semibold transition-colors disabled:opacity-50"
            >
              {busy ? '处理中…' : '确认重置密码'}
            </button>
          </form>
        ) : (
          <form onSubmit={submit} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">电子邮箱</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@example.com"
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-medium text-[var(--text-secondary)]">密码</label>
                {mode === 'login' && (
                  <button
                    type="button"
                    onClick={() => { setMode('forgot'); setErr('') }}
                    className="text-[11px] text-[var(--accent)] hover:underline font-medium"
                  >
                    忘记密码？
                  </button>
                )}
              </div>
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="至少 6 位密码"
                className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
              />
            </div>
            {err && <div className="text-xs text-up bg-[var(--up-soft)] px-3 py-2 rounded-lg">{err}</div>}
            {!user?.supabase_ready && (
              <div className="text-[11px] text-[var(--text-muted)] bg-[var(--bg-subtle)] px-3 py-2 rounded-lg">
                提示：当前为本地离线开发预览，游客可直接使用本地自选与研究档案；上线生产后将自动衔接现有 Supabase 账号库。
              </div>
            )}
            <button
              disabled={busy}
              className="w-full py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white text-sm font-semibold transition-colors disabled:opacity-50"
            >
              {busy ? '处理中…' : mode === 'login' ? '立即登录（7天免重复登录）' : '免费创建账号'}
            </button>
          </form>
        )}
      </div>
    </div>
  )
}

function ChangePasswordModal() {
  const { passwordOpen, setPasswordOpen, user, showToast } = useApp()
  const [curPwd, setCurPwd] = useState('')
  const [newPwd, setNewPwd] = useState('')
  const [confirmPwd, setConfirmPwd] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  if (!passwordOpen || !user?.logged_in) return null

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErr('')
    if (newPwd !== confirmPwd) {
      setErr('两次输入的新密码不一致')
      return
    }
    setBusy(true)
    try {
      const res = await apiSend<{ ok: boolean; message?: string }>('/api/v2/auth/change-password', 'POST', {
        current_password: curPwd,
        new_password: newPwd,
        confirm_password: confirmPwd,
      })
      setCurPwd('')
      setNewPwd('')
      setConfirmPwd('')
      setPasswordOpen(false)
      showToast(res.message || '密码修改成功')
    } catch (ex: any) {
      setErr(ex.message || '修改失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[106] bg-black/50 flex items-center justify-center p-4" onClick={() => setPasswordOpen(false)}>
      <div className="w-full max-w-md card p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold flex items-center gap-1.5">
              <KeyRound className="w-4 h-4 text-[var(--accent)]" /> 修改登录密码
            </h3>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">当前账号：{user.email}</p>
          </div>
          <button onClick={() => setPasswordOpen(false)} className="p-1 rounded-lg hover:bg-[var(--bg-muted)]">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={submit} className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">当前密码</label>
            <input
              type="password"
              required
              value={curPwd}
              onChange={(e) => setCurPwd(e.target.value)}
              placeholder="请输入当前正在使用的密码"
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">新密码</label>
            <input
              type="password"
              required
              minLength={6}
              value={newPwd}
              onChange={(e) => setNewPwd(e.target.value)}
              placeholder="至少 6 位新密码"
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">确认新密码</label>
            <input
              type="password"
              required
              minLength={6}
              value={confirmPwd}
              onChange={(e) => setConfirmPwd(e.target.value)}
              placeholder="再次输入新密码"
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>
          {err && <div className="text-xs text-up bg-[var(--up-soft)] px-3 py-2 rounded-lg">{err}</div>}
          <button
            disabled={busy}
            className="w-full py-2.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white text-sm font-semibold transition-colors disabled:opacity-50"
          >
            {busy ? '保存中…' : '保存新密码'}
          </button>
        </form>
      </div>
    </div>
  )
}

const WISH_TOPICS = [
  '新指标 / 选股工具',
  '盘中盯盘 / 竞价',
  '复盘 / 题材推演',
  'AI 分析升级',
  '推送 / 提醒方式',
  '体验 / 其他脑洞',
] as const

function WishPoolModal() {
  const { wishOpen, setWishOpen, setFeedbackOpen, showToast } = useApp()
  const loc = useLocation()
  const [topic, setTopic] = useState<string>(WISH_TOPICS[0])
  const [idea, setIdea] = useState('')
  const [scenario, setScenario] = useState('')
  const [contact, setContact] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  if (!wishOpen) return null

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErr('')
    const trimmedIdea = idea.trim()
    if (trimmedIdea.length < 5) {
      setErr('请至少填写 5 个字，简单说说你想要什么功能或升级。')
      return
    }
    const trimmedScenario = scenario.trim()
    const fullMessage = trimmedScenario
      ? `${trimmedIdea}\n\n【使用场景】${trimmedScenario}`
      : trimmedIdea
    setBusy(true)
    try {
      const res = await apiSend<{ message?: string }>('/api/v2/feedback', 'POST', {
        kind: 'wish',
        category: '功能建议',
        section: `许愿池 · ${topic}`,
        message: fullMessage,
        contact: contact.trim(),
        page: loc.pathname,
      })
      setIdea('')
      setScenario('')
      setWishOpen(false)
      showToast(res.message || '愿望已投入许愿池，站长会认真评估每一条功能建议！')
    } catch (ex: any) {
      setErr(ex.message || '提交失败，请稍后重试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[106] bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-4" onClick={() => setWishOpen(false)}>
      <div className="w-full max-w-lg card p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <span className="w-7 h-7 rounded-lg bg-amber-500/15 text-amber-500 grid place-items-center shrink-0">
                <Sparkles className="w-4 h-4" />
              </span>
              <h3 className="text-base font-bold">功能许愿池</h3>
            </div>
            <p className="text-xs text-[var(--text-muted)] mt-1 leading-relaxed">
              网站功能持续由大家一起共创——把你最想要的新工具、指标或升级想法投进来，高频好点子会优先排期实现。
            </p>
          </div>
          <button
            type="button"
            onClick={() => setWishOpen(false)}
            className="p-1 rounded-lg hover:bg-[var(--bg-muted)] shrink-0"
            aria-label="关闭许愿池"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={submit} className="space-y-3.5">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">希望升级的方向</label>
            <div className="flex flex-wrap gap-1.5">
              {WISH_TOPICS.map((item) => (
                <button
                  key={item}
                  type="button"
                  onClick={() => setTopic(item)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                    topic === item
                      ? 'bg-amber-500/15 border-amber-500/50 text-amber-600 dark:text-amber-300 font-semibold'
                      : 'bg-[var(--bg-subtle)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
                  }`}
                >
                  {item}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">你最想要什么功能或升级？</label>
            <textarea
              required
              minLength={5}
              rows={3}
              value={idea}
              onChange={(e) => setIdea(e.target.value)}
              placeholder="例如：希望增加「自选股盘中资金异动榜」、或者「把几个板块叠加看强弱走势」…"
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">使用场景 / 解决什么痛点（可选）</label>
            <input
              value={scenario}
              onChange={(e) => setScenario(e.target.value)}
              placeholder="例如：每天 9:25 看竞价时来不及逐个翻自选股"
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">联系方式（可选）</label>
            <input
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              placeholder="微信或邮箱，功能上线后可第一时间通知你体验"
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] px-3 py-2 text-sm outline-none focus:border-[var(--accent)]"
            />
          </div>

          {err && <div className="text-xs text-up bg-[var(--up-soft)] px-3 py-2 rounded-lg">{err}</div>}

          <button
            disabled={busy}
            className="w-full py-2.5 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white text-sm font-semibold shadow-sm cursor-pointer disabled:opacity-50"
          >
            {busy ? '投递中…' : '✨ 投入许愿池'}
          </button>

          <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] pt-0.5">
            <span>自动附带当前页面（{loc.pathname}）</span>
            <button
              type="button"
              onClick={() => {
                setWishOpen(false)
                setFeedbackOpen(true)
              }}
              className="text-[var(--accent)] hover:underline cursor-pointer"
            >
              遇到报错 / 数据纠错？去产品反馈 →
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

function FeedbackModal() {
  const { feedbackOpen, setFeedbackOpen, setWishOpen, showToast } = useApp()
  const loc = useLocation()
  const [category, setCategory] = useState('数据有误')
  const [message, setMessage] = useState('')
  const [contact, setContact] = useState('')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  if (!feedbackOpen) return null

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setErr('')
    setBusy(true)
    try {
      const res = await apiSend<{ message?: string }>('/api/v2/feedback', 'POST', {
        category,
        message,
        contact,
        page: loc.pathname,
      })
      setMessage('')
      setFeedbackOpen(false)
      showToast(res.message || '感谢反馈，已记录！')
    } catch (ex: any) {
      setErr(ex.message || '提交失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="fixed inset-0 z-[105] bg-black/50 flex items-center justify-center p-4" onClick={() => setFeedbackOpen(false)}>
      <div className="w-full max-w-md card p-6 space-y-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold">产品反馈与数据纠错</h3>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">自动附带当前页面路径（{loc.pathname}）</p>
          </div>
          <button onClick={() => setFeedbackOpen(false)} className="p-1 rounded-lg hover:bg-[var(--bg-muted)]">
            <X className="w-4 h-4" />
          </button>
        </div>
        <form onSubmit={submit} className="space-y-3">
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">反馈类型</label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] px-3 py-2 text-sm outline-none"
            >
              <option value="数据有误">数据有误 / 口径疑问</option>
              <option value="页面报错">页面报错 / 排版适配问题</option>
              <option value="看不懂">指标说明看不懂</option>
              <option value="找不到功能">找不到想用的功能</option>
              <option value="功能建议">功能建议</option>
              <option value="其他">其他</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">具体内容</label>
            <textarea
              required
              minLength={5}
              rows={3}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="告诉我们你在哪个功能遇到不便、报错或数据偏差..."
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] px-3 py-2 text-sm outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1">联系方式（可选）</label>
            <input
              value={contact}
              onChange={(e) => setContact(e.target.value)}
              placeholder="微信或邮箱，便于回复跟进"
              className="w-full rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] px-3 py-2 text-sm outline-none"
            />
          </div>
          {err && <div className="text-xs text-up bg-[var(--up-soft)] px-3 py-2 rounded-lg">{err}</div>}
          <button
            disabled={busy}
            className="w-full py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white text-sm font-semibold"
          >
            {busy ? '提交中…' : '提交反馈'}
          </button>
          <div className="text-right text-[11px] text-[var(--text-muted)]">
            <button
              type="button"
              onClick={() => {
                setFeedbackOpen(false)
                setWishOpen(true)
              }}
              className="text-amber-500 hover:underline cursor-pointer"
            >
              ✨ 有新功能脑洞？去功能许愿池 →
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const { user, refreshUser, watchlist, drawerSymbol, searchOpen, setSearchOpen, setAuthOpen, setPasswordOpen, setFeedbackOpen, setWishOpen, theme, toggleTheme, showToast } = useApp()
  // Public Beta: all 10 Agent tools (incl. workflow & 24h digest) & Streamable HTTP MCP verified live.
  const SHOW_AGENT_ENTRY = true
  const [agentOpen, setAgentOpen] = useState(() => {
    if (typeof window === 'undefined') return false
    return new URLSearchParams(window.location.search).get('agent_preview') === '1'
  })

  const logout = async () => {
    await apiSend('/api/v2/auth/logout', 'POST', {})
    await refreshUser()
    showToast('已退出登录')
  }

  return (
    <div className="min-h-screen flex bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Desktop Deep-Navy Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-[248px] shrink-0 bg-[var(--bg-nav)] text-[#dbe4f2] border-r border-white/10 sticky top-0 h-screen">
        <div className="px-4 py-4 flex items-center gap-3 border-b border-white/10">
          <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-[#4b86f5] to-[#2563eb] grid place-items-center text-white font-serif italic font-bold text-xl shadow-sm">
            C
          </div>
          <div>
            <div className="font-bold text-base tracking-tight text-white leading-tight">Chilam.Club</div>
            <div className="text-[11px] tracking-[0.14em] text-[#8fa0b9] uppercase mt-0.5">A-SHARE TERMINAL</div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1.5 overflow-y-auto">
          <div className="px-2.5 pb-1 text-[11px] font-semibold tracking-wider text-[#7e92b0] uppercase">每日交易动线</div>
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.to === '/'}
                className={({ isActive }) =>
                  `group flex items-center gap-3 px-3 py-2.5 rounded-xl transition-all ${
                    isActive
                      ? 'bg-[#2563eb] text-white shadow-sm'
                      : 'text-[#d3deee] hover:bg-white/8 hover:text-white'
                  }`
                }
              >
                {({ isActive }) => (
                  <>
                    <Icon className={`w-[18px] h-[18px] shrink-0 ${isActive ? 'text-white' : 'text-[#8fa0b9] group-hover:text-white'}`} />
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold leading-tight flex items-center justify-between">
                        <span>{item.label}</span>
                        {item.to === '/watchlist' && watchlist.length > 0 && (
                          <span className={`text-[11px] px-1.5 py-0.5 rounded-full tabular-nums ${isActive ? 'bg-white/20 text-white' : 'bg-white/10 text-[#dbe4f2]'}`}>
                            {watchlist.length}
                          </span>
                        )}
                      </div>
                      <div className={`text-[11px] truncate mt-0.5 ${isActive ? 'text-blue-100' : 'text-[#8fa0b9]'}`}>
                        {item.hint}
                      </div>
                    </div>
                  </>
                )}
              </NavLink>
            )
          })}
        </nav>

        <div className="p-3 border-t border-white/10 space-y-2">
          {user?.is_admin && (
            <NavLink
              to="/admin"
              className="flex items-center gap-2 px-3 py-2 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 text-xs font-semibold text-amber-300 border border-amber-400/30 transition-colors"
            >
              <Crown className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span>站长管理后台</span>
            </NavLink>
          )}
          {SHOW_AGENT_ENTRY && (
            <button
              onClick={() => setAgentOpen(true)}
              title="一句话把本站 15 大复盘、市场形象与6轴风格因子、实时期权、分时脉冲、LSI 流动性与 24h 快讯接给你的 AI Agent"
              className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-gradient-to-r from-blue-500/20 to-indigo-500/15 hover:from-blue-500/30 hover:to-indigo-500/25 border border-blue-400/30 text-xs text-blue-100 hover:text-white font-semibold transition-colors cursor-pointer"
            >
              <span className="flex items-center gap-2 min-w-0">
                <Bot className="w-3.5 h-3.5 text-blue-300 shrink-0" />
                <span className="truncate">接给我的 Agent</span>
              </span>
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-400/20 text-blue-200 shrink-0">15工具</span>
            </button>
          )}

          <NavLink
            to="/watchlist?tab=membership"
            className="flex items-center gap-2 px-3 py-2 rounded-xl bg-white/6 hover:bg-white/10 text-xs font-medium text-[#e2e8f0] border border-white/10 transition-colors"
          >
            <Crown className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            <span>会员与收盘推送</span>
          </NavLink>

          <button
            onClick={() => setWishOpen(true)}
            className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-gradient-to-r from-amber-500/15 to-orange-500/10 hover:from-amber-500/25 hover:to-orange-500/20 border border-amber-400/25 text-xs text-amber-200 hover:text-white font-medium transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-2 min-w-0">
              <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span className="truncate">许愿池</span>
            </span>
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-400/15 text-amber-300 shrink-0">提新功能</span>
          </button>

          <button
            onClick={() => setFeedbackOpen(true)}
            className="w-full flex items-center gap-2 px-3 py-2 rounded-xl hover:bg-white/8 text-xs text-[#a9bad4] hover:text-white transition-colors cursor-pointer"
          >
            <MessageSquarePlus className="w-3.5 h-3.5 shrink-0" />
            <span>产品反馈 / 数据纠错</span>
          </button>

          <div className="px-2 pt-1 text-[10px] text-[#6d809e] leading-relaxed">
            数据来自公开披露与行情源，历史统计仅供研究参考，不构成收益承诺。
          </div>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 min-w-0 flex flex-col overflow-x-hidden">
        {/* Top Utility Header */}
        <header className="sticky top-0 z-40 h-15 bg-[var(--bg-surface)]/92 backdrop-blur-md border-b border-[var(--border-subtle)] px-3 sm:px-6 xl:px-8 flex items-center justify-between gap-2 sm:gap-3">
          <div className="flex items-center gap-1.5 lg:hidden shrink-0">
            <div className="w-7 h-7 rounded-lg bg-[#2563eb] grid place-items-center text-white font-serif italic font-bold text-sm">
              C
            </div>
            <span className="font-bold text-xs sm:text-sm tracking-tight hidden xs:inline sm:inline">Chilam</span>
          </div>

          {/* Global Ctrl+K Search Trigger */}
          <button
            onClick={() => setSearchOpen(true)}
            className="flex-1 min-w-0 max-w-xl flex items-center gap-2.5 px-3 sm:px-3.5 py-2 rounded-xl bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] text-xs sm:text-sm text-[var(--text-muted)] transition-colors text-left"
          >
            <Search className="w-4 h-4 shrink-0" />
            <span className="truncate sm:hidden">搜股票 / 板块 / 快讯</span>
            <span className="truncate hidden sm:inline">智能搜索：股票 / 行业板块 / 概念 / 7×24 快讯（如 gzmt / 固态电池 / 央行）</span>
            <kbd className="hidden md:inline-block ml-auto px-2 py-0.5 text-[11px] font-mono rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-faint)] whitespace-nowrap shrink-0">
              Ctrl K
            </kbd>
          </button>

          <div className="flex items-center gap-2 shrink-0">
            {SHOW_AGENT_ENTRY && (
              <button
                onClick={() => setAgentOpen(true)}
                title="一句话把本站 15 大复盘、市场形象与6轴风格因子、实时期权、分时脉冲、LSI 流动性与 24h 快讯接给你的 AI Agent"
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-blue-500/35 bg-blue-500/10 hover:bg-blue-500/20 text-blue-600 dark:text-blue-300 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
              >
                <Bot className="w-3.5 h-3.5 shrink-0" />
                <span className="sm:hidden">Agent</span>
                <span className="hidden sm:inline">接给我的 Agent</span>
                <span className="hidden md:inline text-[10px] px-1.5 py-0.2 rounded bg-blue-500/15 text-blue-600 dark:text-blue-300">15工具</span>
              </button>
            )}

            <button
              onClick={() => setWishOpen(true)}
              title="功能许愿池 / 提升级建议"
              className="lg:hidden inline-flex items-center gap-1 px-2 py-1.5 rounded-xl border border-amber-400/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-600 dark:text-amber-300 text-xs font-semibold transition-colors"
            >
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">许愿池</span>
            </button>

            <button
              onClick={toggleTheme}
              title={theme === 'light' ? '切换深色模式' : '切换浅色模式'}
              className="p-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] text-[var(--text-secondary)]"
            >
              {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4" />}
            </button>

            {user?.logged_in ? (
              <div className="flex items-center gap-1.5">
                <button
                  onClick={() => setPasswordOpen(true)}
                  title="修改登录密码"
                  className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[var(--bg-subtle)] hover:bg-[var(--bg-muted)] border border-[var(--border-subtle)] hover:border-[var(--accent)] text-xs font-medium transition-colors"
                >
                  <User className="w-3.5 h-3.5 text-[var(--accent)]" />
                  <span className="max-w-[130px] truncate">{user.email}</span>
                  {user.is_vip && <span className="px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-600 text-[10px] font-bold">VIP</span>}
                  <KeyRound className="w-3 h-3 text-[var(--text-muted)]" />
                </button>
                <button
                  onClick={() => setPasswordOpen(true)}
                  title="修改密码"
                  className="inline-flex items-center gap-1 px-2 py-1.5 rounded-xl border border-[var(--border-subtle)] hover:border-[var(--accent)] hover:bg-[var(--bg-muted)] text-xs font-medium text-[var(--text-secondary)]"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span className="hidden md:inline">改密</span>
                </button>
                <button
                  onClick={logout}
                  title="退出登录"
                  className="p-2 rounded-xl border border-[var(--border-subtle)] hover:bg-[var(--bg-muted)] text-[var(--text-muted)]"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              </div>
            ) : (
              <button
                onClick={() => setAuthOpen(true)}
                className="inline-flex items-center gap-1 px-2.5 sm:px-3 py-1.5 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white text-xs font-semibold transition-colors whitespace-nowrap"
              >
                <User className="w-3.5 h-3.5 shrink-0" />
                <span className="sm:hidden">登录</span>
                <span className="hidden sm:inline">登录 / 注册</span>
              </button>
            )}
          </div>
        </header>

        {/* Main Content — Fluid Full-Width Terminal Layout (no dead desktop margins!) */}
        <main className="flex-1 w-full px-3 sm:px-6 xl:px-8 py-5 pb-24 lg:pb-8 flex flex-col">
          <div className="flex-1">{children}</div>
          <footer className="mt-8 pt-3.5 border-t border-[var(--border-subtle)]/70 text-[11px] text-[var(--text-muted)] leading-relaxed flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <span>
              <strong className="font-semibold text-[var(--text-secondary)]">全站数据更新节奏（北京时间）：</strong>
              盘中行情 / 脉冲 / 资金 / 快讯 / 期权 10–30s 实时 · 集合竞价 09:25 定格 · 收盘全量（市场形象 / 风格因子 / 龙虎榜 / RPS / 突破 / 行业信号 / 复盘摘要）交易日 18:37 起更新（约 19:00 就绪） · 融资余额与 ETF 份额按交易所次日披露为准
            </span>
          </footer>
        </main>
      </div>

      {/* Mobile Bottom Navigation */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-50 bg-[var(--bg-surface)]/95 backdrop-blur-md border-t border-[var(--border-subtle)] grid grid-cols-7 px-1 py-1.5">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon
          return (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.to === '/'}
              className={({ isActive }) =>
                `flex flex-col items-center justify-center gap-0.5 py-1 rounded-lg text-[10px] font-medium ${
                  isActive ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
                }`
              }
            >
              <Icon className="w-4 h-4" />
              <span>{item.short}</span>
            </NavLink>
          )
        })}
      </nav>

      <Suspense fallback={null}>
        {searchOpen && <SearchModal />}
        {drawerSymbol && <StockDrawer />}
        {agentOpen && <AgentConnectModal open={agentOpen} onClose={() => setAgentOpen(false)} />}
      </Suspense>
      <AuthModal />
      <ChangePasswordModal />
      <FeedbackModal />
      <WishPoolModal />
    </div>
  )
}
