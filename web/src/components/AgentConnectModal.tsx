import React, { useEffect, useMemo, useState } from 'react'
import {
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  KeyRound,
  Plus,
  Radio,
  SearchCode,
  BarChart3,
  ClipboardList,
  Newspaper,
  Landmark,
  Trash2,
  X,
} from 'lucide-react'
import { useApp } from '../context/AppContext'
import { apiGet, apiSend } from '../lib/api'

interface AgentKeyRow {
  id: string
  name: string
  key_prefix: string
  last_used_at?: string | null
  created_at?: string | null
}

interface AgentStatusResp {
  logged_in: boolean
  tier: string
  quota: {
    date: string
    tier: string
    tier_label: string
    used: number
    daily_limit: number
    remaining: number
  }
  keys: AgentKeyRow[]
  key_table_ready: boolean
  key_note?: string
  mcp_url: string
  setup_url: string
  tools_schema_url: string
  llms_txt_url: string
}

type ScenarioId = 'review' | 'watch' | 'stock' | 'fundamental' | 'news' | 'backtest'

const POOL_OPTIONS = [
  { id: 'rps', label: 'RPS 强势股池（scorecard）' },
  { id: 'breakout', label: '阶段新高突破池（scorecard）' },
  { id: 'pool_10am_first', label: '10:00 前换手首板池' },
  { id: 'pool_2b_pk', label: '换手二板与同身位组' },
  { id: 'pool_ma6_pullback', label: '高位股回踩 MA6/MA12 池' },
  { id: 'pool_ice_rebound', label: '多次炸板回封池' },
]

export function AgentConnectModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user, watchlist, setAuthOpen, showToast } = useApp()
  const [status, setStatus] = useState<AgentStatusResp | null>(null)
  const [loading, setLoading] = useState(false)
  const [scenario, setScenario] = useState<ScenarioId>('review')
  const [copiedId, setCopiedId] = useState<string>('')

  // Scenario customizable inputs (pre-filled from user's real watchlist!)
  const defaultWl = useMemo(() => (watchlist && watchlist.length ? watchlist.slice(0, 5).join(',') : '300703,002242'), [watchlist])
  const [watchCodes, setWatchCodes] = useState(defaultWl)
  const [watchRule, setWatchRule] = useState('')
  const [stockQuery, setStockQuery] = useState(() => (watchlist && watchlist.length ? watchlist[0] : '300703'))
  const [newsQuery, setNewsQuery] = useState('')
  const [poolKey, setPoolKey] = useState('rps')
  const [upMin, setUpMin] = useState('45')

  // Personal API key state
  const [newKeyName, setNewKeyName] = useState('我的 AI 助手')
  const [freshRawKey, setFreshRawKey] = useState('')
  const [keyBusy, setKeyBusy] = useState(false)
  const [keyErr, setKeyErr] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(false)

  useEffect(() => {
    if (!open) return
    setWatchCodes((prev) => (prev ? prev : defaultWl))
    if (watchlist && watchlist.length && stockQuery === '300703') {
      setStockQuery(watchlist[0])
    }
    setLoading(true)
    apiGet<AgentStatusResp>('/api/v2/agent/status')
      .then((res) => setStatus(res))
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [open, user?.logged_in])

  if (!open) return null

  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://chilam.club'
  const setupUrl = status?.setup_url || `${origin}/agent-setup.md`
  const mcpUrl = status?.mcp_url || `${origin}/mcp`
  const keyClause = freshRawKey ? `\n我的专属访问密钥：${freshRawKey}` : ''
  const keyInline = freshRawKey ? `（密钥：${freshRawKey}）` : ''

  const activePrompt = (() => {
    if (scenario === 'review') {
      return (
        `请帮我接入 Chilam Club A股复盘工具站，并做一次最新盘面复盘。\n` +
        `请先阅读接入说明书并自动选择最稳的方式接入（若自定义 MCP 需我点「信任」，请先用 CLI 或 Markdown 通道立刻完成本次复盘，别卡住）：${setupUrl}${keyClause}\n` +
        `接通后优先调用一键复盘工作流（MCP 用 run_research_workflow: daily_review；CLI 用 workflow --type daily_review --format md，已内置市场形象与 6 轴风格基因），直接用大白话告诉我：\n` +
        `1. 当前数据截止时间、市场形象定性、6 轴风格基因/拐点与四维接力温度；\n` +
        `2. 高拥挤共识方向 vs 低拥挤盲区、语境松动/破冰锚定标的，以及高标异动红线；\n` +
        `3. 昨天盘后至今最影响盘面的 2~3 条重要催化（可补查 news --mode digest --hours 24 --format md）；\n` +
        `4. 按纪律给出 2 个值得观察的方向，并写明触发条件与失效条件（不喊单、不编造）。`
      )
    }
    if (scenario === 'watch') {
      const codes = watchCodes.trim() || '300703,002242'
      const ruleText = watchRule.trim() ? `，监控规则：${watchRule.trim()}` : ''
      return (
        `请先按 ${setupUrl} 自动接入 Chilam Club A股复盘工具站${keyInline}（若 MCP 需点「信任」请先用 CLI 完成本次巡检）。\n` +
        `接通后用盘中看盘哨兵（get_intraday_watch；CLI 可加 --format md）帮我查一下自选股 ${codes} 的实时状态${ruleText}。\n` +
        `告诉我目前有没有触警、盘中领涨方向是谁；如果你支持后台轮询，请用零 Token 的 5 分钟哨兵模式（--loop 300 --exit-on-alert）帮我盯盘，只有真触警时再叫我。`
      )
    }
    if (scenario === 'stock') {
      const sym = stockQuery.trim() || '300703'
      return (
        `请先按 ${setupUrl} 自动接入 Chilam Club A股复盘工具站${keyInline}（若 MCP 需点「信任」请先用 CLI --format md 完成本次研讨）。\n` +
        `接通后帮我深度研讨 ${sym}：优先调用一键深研工作流（run_research_workflow: stock_deep_dive；CLI 用 workflow --type stock_deep_dive --symbol ${sym} --format md，自动并发拉取全息研报包、精确异动红线、近期快讯公告与基本面估值），再结合当前市场体制，按「数据口径 → 客观事实 → 正方依据 → 反证与风险 → 触发与失效条件」汇报，输出前用纪律质检工具（lint）自检通过后再发给我。`
      )
    }
    if (scenario === 'fundamental') {
      const sym = stockQuery.trim() || '002242'
      return (
        `请先按 ${setupUrl} 自动接入 Chilam Club A股复盘工具站${keyInline}（CLI 建议追加 --format md）。\n` +
        `接通后用基本面估值工具（get_fundamental_valuation）和公告快讯工具（get_news_and_catalysts）帮我深度体检 ${sym}：\n` +
        `核对近 8 季营收/扣非/ROE/毛利率/经营现金流与净现比、最新业绩预告、近 3 年 PE 历史分位带、交易所官方公告和宏观 ERP 坐标，重点标出财务红旗与失效条件。`
      )
    }
    if (scenario === 'news') {
      const qClause = newsQuery.trim() ? `围绕「${newsQuery.trim()}」检索快讯与近 7 日新闻` : '调用 24 小时重要催化摘要模式（mode=digest, hours=24）扫描昨天盘后至今的核心宏观与市场催化'
      return (
        `请先按 ${setupUrl} 自动接入 Chilam Club A股复盘工具站${keyInline}（CLI 建议追加 --format md）。\n` +
        `接通后调用快讯联动工具（get_news_and_catalysts），${qClause}，并用零幻觉盘面接地核对相关申万行业、概念、涨停梯队与 RPS 表现：告诉我哪些是消息与盘面资金共振，哪些只是空喊利好无承接。`
      )
    }
    const upClause = upMin.trim() ? `在市场上涨占比 >= ${upMin.trim()}% 条件下` : '在全样本及各市场情绪档位下'
    return (
      `请先按 ${setupUrl} 自动接入 Chilam Club A股复盘工具站${keyInline}（CLI 建议追加 --format md）。\n` +
      `接通后用防未来函数事件研究工具（run_pool_event_study）帮我回测 ${poolKey} 策略池${upClause}的 T+1 / T+3 / T+5 扣费后表现。\n` +
      `请务必同时列出：样本数、价格覆盖率、各市场情绪档位对比，以及最差 5 笔亏损案例（不要只报喜不报忧）。`
    )
  })()

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        'chilam-club': {
          url: mcpUrl,
          ...(freshRawKey ? { headers: { Authorization: `Bearer ${freshRawKey}` } } : {}),
        },
      },
    },
    null,
    2,
  )

  const copyText = async (text: string, id: string, toastMsg: string) => {
    try {
      await navigator.clipboard.writeText(text)
    } catch {
      const ta = document.createElement('textarea')
      ta.value = text
      document.body.appendChild(ta)
      ta.select()
      document.execCommand('copy')
      document.body.removeChild(ta)
    }
    setCopiedId(id)
    showToast(toastMsg)
    window.setTimeout(() => setCopiedId((cur) => (cur === id ? '' : cur)), 2200)
  }

  const handleCreateKey = async () => {
    setKeyErr('')
    setKeyBusy(true)
    try {
      const res = await apiSend<{ ok: boolean; key?: { id: string; name: string; key_prefix: string; raw_key: string } }>(
        '/api/v2/agent/keys',
        'POST',
        { name: newKeyName.trim() || '我的 AI 助手' },
      )
      if (res.key?.raw_key) {
        setFreshRawKey(res.key.raw_key)
        showToast('专属密钥已生成并自动填入下方指令（仅显示这一次，请顺手复制）')
      }
      const next = await apiGet<AgentStatusResp>('/api/v2/agent/status')
      setStatus(next)
    } catch (ex: any) {
      setKeyErr(ex.message || '生成失败')
    } finally {
      setKeyBusy(false)
    }
  }

  const handleRevokeKey = async (keyId: string) => {
    setKeyErr('')
    setKeyBusy(true)
    try {
      await apiSend(`/api/v2/agent/keys/${encodeURIComponent(keyId)}`, 'DELETE')
      showToast('已吊销该密钥')
      const next = await apiGet<AgentStatusResp>('/api/v2/agent/status')
      setStatus(next)
    } catch (ex: any) {
      setKeyErr(ex.message || '吊销失败')
    } finally {
      setKeyBusy(false)
    }
  }

  const SCENARIOS: { id: ScenarioId; label: string; desc: string; icon: React.ComponentType<{ className?: string }> }[] = [
    { id: 'review', label: '今日复盘', desc: '体制温度 · 主线 · 异动红线', icon: ClipboardList },
    { id: 'watch', label: '盘中哨兵', desc: '实时差分 · 自选触发/失效', icon: Radio },
    { id: 'news', label: '快讯联动', desc: '快讯公告 · 零幻觉盘面验证', icon: Newspaper },
    { id: 'fundamental', label: '基本面体检', desc: '8季财报现金流 · PE分位 · ERP', icon: Landmark },
    { id: 'stock', label: '个股研讨', desc: '全息研报 · 反证 · 纪律质检', icon: SearchCode },
    { id: 'backtest', label: '策略回测', desc: '防未来函数 · 最差亏损案例', icon: BarChart3 },
  ]

  return (
    <div className="fixed inset-0 z-[110] bg-black/55 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-4" onClick={onClose}>
      <div
        className="w-full max-w-2xl max-h-[90vh] overflow-y-auto card p-5 sm:p-6 space-y-4 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-blue-500 to-indigo-600 text-white grid place-items-center shrink-0 shadow-sm">
              <Bot className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-base sm:text-lg font-bold">接给我的 AI Agent</h3>
                <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/12 text-emerald-600 dark:text-emerald-400">
                  一句话开箱即用
                </span>
              </div>
              <p className="text-xs text-[var(--text-muted)] mt-1 leading-relaxed">
                不用改 JSON、不用装插件：点下面按钮复制一段话，直接粘贴发给 <b>WorkBuddy / DeepSeek / OpenClaw / Claude / Cursor / 豆包 / Kimi</b> 等任何 AI，它会自动选择最佳方式接通本站 10 大研究工具。
              </p>
            </div>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-[var(--bg-muted)] text-[var(--text-muted)] shrink-0">
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Quota & Optional Personal API Key Strip */}
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3.5 space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-xs">
              <KeyRound className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
              <span className="font-semibold">
                {status?.quota
                  ? `${status.quota.tier_label} · 今日剩余 ${status.quota.remaining} / ${status.quota.daily_limit} 次`
                  : loading
                  ? '正在读取额度...'
                  : '体验通道已就绪'}
              </span>
            </div>
            {!user?.logged_in ? (
              <button
                onClick={() => {
                  onClose()
                  setAuthOpen(true)
                }}
                className="text-xs font-semibold text-[var(--accent)] hover:underline"
              >
                登录解锁专属密钥（200~3000 次/日）→
              </button>
            ) : status?.key_table_ready ? (
              <div className="flex items-center gap-1.5">
                <input
                  value={newKeyName}
                  onChange={(e) => setNewKeyName(e.target.value)}
                  placeholder="密钥备注名"
                  className="w-28 sm:w-32 px-2 py-1 text-xs rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                />
                <button
                  onClick={handleCreateKey}
                  disabled={keyBusy}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--accent)] hover:bg-[var(--accent-strong)] text-white text-xs font-semibold disabled:opacity-50"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>生成专属密钥</span>
                </button>
              </div>
            ) : null}
          </div>

          {freshRawKey && (
            <div className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-2.5 flex items-center justify-between gap-2 flex-wrap text-xs">
              <div className="min-w-0">
                <div className="font-semibold text-emerald-700 dark:text-emerald-300">
                  新密钥已自动填入下方指令（明文仅展示这一次）：
                </div>
                <code className="block mt-1 font-mono text-[11px] break-all select-all">{freshRawKey}</code>
              </div>
              <button
                onClick={() => copyText(freshRawKey, 'raw-key', '已复制专属密钥')}
                className="px-2.5 py-1 rounded-md bg-emerald-600 text-white text-[11px] font-semibold shrink-0"
              >
                {copiedId === 'raw-key' ? '已复制' : '复制密钥'}
              </button>
            </div>
          )}

          {status?.keys && status.keys.length > 0 && (
            <div className="space-y-1 pt-1 border-t border-[var(--border-subtle)]">
              {status.keys.map((k) => (
                <div key={k.id} className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-medium truncate">{k.name}</span>
                    <code className="px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] font-mono">
                      {k.key_prefix}…
                    </code>
                  </div>
                  <button
                    onClick={() => handleRevokeKey(k.id)}
                    disabled={keyBusy}
                    title="吊销该密钥"
                    className="inline-flex items-center gap-0.5 text-rose-500 hover:text-rose-600 shrink-0"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>吊销</span>
                  </button>
                </div>
              ))}
            </div>
          )}

          {keyErr && <div className="text-xs text-rose-500">{keyErr}</div>}
          {!freshRawKey && status?.key_note && (
            <div className="text-[11px] text-[var(--text-muted)] leading-relaxed">{status.key_note}</div>
          )}
        </div>

        {/* 6 Scenario Selector Cards */}
        <div>
          <div className="text-xs font-semibold text-[var(--text-secondary)] mb-2">第一步：选一个你想让 Agent 立刻帮你干的事</div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {SCENARIOS.map((sc) => {
              const Icon = sc.icon
              const active = scenario === sc.id
              return (
                <button
                  key={sc.id}
                  onClick={() => setScenario(sc.id)}
                  className={`text-left p-2.5 rounded-xl border transition-all ${
                    active
                      ? 'border-[var(--accent)] bg-[var(--accent)]/10 shadow-xs'
                      : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)]'
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'}`} />
                    <span className={`text-xs font-bold ${active ? 'text-[var(--accent)]' : ''}`}>{sc.label}</span>
                  </div>
                  <div className="text-[10px] text-[var(--text-muted)] mt-1 leading-snug">{sc.desc}</div>
                </button>
              )
            })}
          </div>
        </div>

        {/* Dynamic lightweight inputs per scenario */}
        {scenario === 'watch' && (
          <div className="grid sm:grid-cols-2 gap-2.5">
            <label className="block">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">盯盘自选股（逗号分隔，已自动带入你的自选）</span>
              <input
                value={watchCodes}
                onChange={(e) => setWatchCodes(e.target.value)}
                placeholder="如 300703,002242"
                className="mt-1 w-full px-3 py-1.5 text-xs rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
              />
            </label>
            <label className="block">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">可选价格触发/失效位（留空只盯盘面异动）</span>
              <input
                value={watchRule}
                onChange={(e) => setWatchRule(e.target.value)}
                placeholder="如 300703:above=19.5,below=17.2"
                className="mt-1 w-full px-3 py-1.5 text-xs rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
              />
            </label>
          </div>
        )}

        {(scenario === 'stock' || scenario === 'fundamental') && (
          <label className="block">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
              {scenario === 'fundamental' ? '输入要做基本面与估值体检的股票代码或名称' : '输入要研讨的股票代码或名称'}
            </span>
            <input
              value={stockQuery}
              onChange={(e) => setStockQuery(e.target.value)}
              placeholder={scenario === 'fundamental' ? '如 002242 或 九阳股份' : '如 300703 或 创源股份'}
              className="mt-1 w-full px-3 py-1.5 text-xs rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
            />
          </label>
        )}

        {scenario === 'news' && (
          <label className="block">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">可选：输入要联动的催化主题或关键词（留空直接扫最新快讯）</span>
            <input
              value={newsQuery}
              onChange={(e) => setNewsQuery(e.target.value)}
              placeholder="如 半导体 / 机器人 / 业绩预增"
              className="mt-1 w-full px-3 py-1.5 text-xs rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
            />
          </label>
        )}

        {scenario === 'backtest' && (
          <div className="grid sm:grid-cols-2 gap-2.5">
            <label className="block">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">要检验的站内归档战法池</span>
              <select
                value={poolKey}
                onChange={(e) => setPoolKey(e.target.value)}
                className="mt-1 w-full px-3 py-1.5 text-xs rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
              >
                {POOL_OPTIONS.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="text-[11px] font-medium text-[var(--text-secondary)]">T 日全市场上涨占比下限 %（留空跑全样本）</span>
              <input
                value={upMin}
                onChange={(e) => setUpMin(e.target.value)}
                placeholder="如 45"
                className="mt-1 w-full px-3 py-1.5 text-xs rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
              />
            </label>
          </div>
        )}

        {/* Ready-to-copy One-Prompt Box */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-[var(--text-secondary)]">第二步：复制这段话，直接粘贴发给你的 Agent</span>
            <span className="text-[11px] text-[var(--text-muted)]">支持 MCP / 终端脚本 / 纯网页三通道自动适配</span>
          </div>
          <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] p-3.5 text-xs leading-relaxed whitespace-pre-wrap select-all font-sans text-[var(--text-primary)]">
            {activePrompt}
          </div>
          <button
            onClick={() => copyText(activePrompt, 'main-prompt', '已复制接入指令！现在直接粘贴发给你的 AI Agent 即可')}
            className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white text-sm font-bold flex items-center justify-center gap-2 shadow-sm transition-all cursor-pointer"
          >
            {copiedId === 'main-prompt' ? (
              <>
                <Check className="w-4 h-4" />
                <span>已复制！现在去粘贴发给你的 Agent 吧</span>
              </>
            ) : (
              <>
                <Copy className="w-4 h-4" />
                <span>一键复制指令，发给我的 Agent</span>
              </>
            )}
          </button>
        </div>

        {/* Collapsible Power-User / Developer Config */}
        <div className="border-t border-[var(--border-subtle)] pt-3">
          <button
            onClick={() => setAdvancedOpen((v) => !v)}
            className="w-full flex items-center justify-between text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          >
            <span>开发者 / 极客手动配置（MCP JSON · OpenAI/DeepSeek Tools Schema · llms.txt）</span>
            {advancedOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </button>
          {advancedOpen && (
            <div className="mt-3 space-y-2.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-secondary)] font-semibold">Remote MCP (Streamable HTTP)</span>
                <button
                  onClick={() => copyText(mcpSnippet, 'mcp-json', '已复制 MCP 配置 JSON')}
                  className="text-[11px] font-semibold text-[var(--accent)] hover:underline"
                >
                  {copiedId === 'mcp-json' ? '已复制' : '复制 JSON'}
                </button>
              </div>
              <pre className="p-3 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[11px] font-mono overflow-x-auto">
                {mcpSnippet}
              </pre>
              <div className="flex flex-wrap gap-2 text-[11px]">
                <a href={setupUrl} target="_blank" rel="noreferrer" className="px-2.5 py-1 rounded-md border border-[var(--border-subtle)] hover:border-[var(--accent)]">
                  /agent-setup.md
                </a>
                <a href={status?.llms_txt_url || `${origin}/llms.txt`} target="_blank" rel="noreferrer" className="px-2.5 py-1 rounded-md border border-[var(--border-subtle)] hover:border-[var(--accent)]">
                  /llms.txt
                </a>
                <a href={status?.tools_schema_url || `${origin}/api/agent/v1/tools.json`} target="_blank" rel="noreferrer" className="px-2.5 py-1 rounded-md border border-[var(--border-subtle)] hover:border-[var(--accent)]">
                  /api/agent/v1/tools.json
                </a>
                <a href={`${origin}/api/agent/v1/brief.md`} target="_blank" rel="noreferrer" className="px-2.5 py-1 rounded-md border border-[var(--border-subtle)] hover:border-[var(--accent)]">
                  /api/agent/v1/brief.md
                </a>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
