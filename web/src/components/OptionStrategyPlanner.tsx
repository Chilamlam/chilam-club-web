import { useMemo, useState } from 'react'
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  ShieldCheck,
  Sparkles,
  Target,
} from 'lucide-react'
import { EChart } from './EChart'
import { useApp } from '../context/AppContext'
import { fmtInt, fmtNum } from '../lib/format'

export interface PlannerOptionContract {
  ts_code: string
  name: string
  underlying: string
  expiry: string
  call_put: 'C' | 'P' | string
  strike: number | null
  close: number | null
  volume: number | null
  oi: number | null
  amount_yi: number | null
  spot?: number | null
}

export interface PlannerStrikeRow {
  strike: number
  call?: PlannerOptionContract
  put?: PlannerOptionContract
  callVol: number
  putVol: number
  callOi: number
  putOi: number
}

interface OptionStrategyPlannerProps {
  exchange: 'CFFEX' | 'SSE' | 'SZSE'
  productLabel: string
  expiryLabel: string
  tradeDate: string
  strikeRows: PlannerStrikeRow[]
  volPcr: number | null
  oiPcr: number | null
  callVol: number
  putVol: number
  callOi: number
  putOi: number
  maxCallOiStrike: number | null
  maxPutOiStrike: number | null
}

type MarketViewId =
  | 'bull_call'
  | 'bull_put'
  | 'bear_put'
  | 'bear_call'
  | 'iron_condor'
  | 'long_straddle'
  | 'covered_call'
  | 'collar'

interface ViewDef {
  id: MarketViewId
  viewTitle: string
  viewSub: string
  strategyName: string
  tag: string
  profitSource: string
  worstCase: string
  threshold: string
  needsSpot?: boolean
}

const VIEW_DEFS: ViewDef[] = [
  {
    id: 'bull_call',
    viewTitle: '温和看涨（上有顶）',
    viewSub: '预期反弹但上方有压制',
    strategyName: '牛市认购价差 (Bull Call Spread)',
    tag: '买方价差 · 盈亏有限',
    profitSource: '温和上涨方向收益，卖出高行权价降低权利金成本',
    worstCase: '标的横盘不动或下跌，最大亏损锁定为净支出权利金',
    threshold: '低（净支出权利金，无需额外卖方保证金，适合练手）',
  },
  {
    id: 'bull_put',
    viewTitle: '看不跌（横盘或上涨）',
    viewSub: '守住下方支撑位即盈利',
    strategyName: '牛市认沽价差 (Bull Put Spread)',
    tag: '卖方收租 · 胜率较高',
    profitSource: '时间价值衰减 + 标的企稳不破支撑位',
    worstCase: '单边暴跌跌穿卖沽行权价，但下方买沽已锁死最大亏损',
    threshold: '较低（净收入权利金，需占用价差组合保证金）',
  },
  {
    id: 'bear_put',
    viewTitle: '温和看跌（下有底）',
    viewSub: '预期回调但下方有支撑',
    strategyName: '熊市认沽价差 (Bear Put Spread)',
    tag: '买方价差 · 盈亏有限',
    profitSource: '温和下跌方向收益，卖出低行权价抵消部分成本',
    worstCase: '标的横盘或反弹，最大亏损锁定为净支出权利金',
    threshold: '低（风险锁死，操作简单）',
  },
  {
    id: 'bear_call',
    viewTitle: '看不涨（横盘或下跌）',
    viewSub: '压制位难突破，赚时间价值',
    strategyName: '熊市认购价差 (Bear Call Spread)',
    tag: '卖方收租 · 胜率较高',
    profitSource: '时间价值衰减 + 标的受阻于上方压制位',
    worstCase: '放量单边暴涨突破卖购行权价，上方买购已锁死最大亏损',
    threshold: '较低（净收入权利金，需占用价差组合保证金）',
  },
  {
    id: 'iron_condor',
    viewTitle: '箱体震荡（上有顶下有底）',
    viewSub: '高抛低吸区间收租',
    strategyName: '铁鹰价差 (Iron Condor)',
    tag: '双向收租 · 风险锁死',
    profitSource: '标的停留在机构支撑与压制箱体内，双向赚取时间价值',
    worstCase: '大幅单边突破箱体任一侧，两侧保护腿已封顶最大亏损',
    threshold: '中（4 条腿组合，建议分步或使用交易所组合保证金）',
  },
  {
    id: 'long_straddle',
    viewTitle: '赌大变盘（波动率暴涨）',
    viewSub: '方向不明但预期大涨或大跌',
    strategyName: '买入跨式 (Long Straddle)',
    tag: '做多波动 · 亏损有限',
    profitSource: '波动率急升 + 标的大幅单边突破（涨跌皆可）',
    worstCase: '利好/利空落地后横盘不动，双边权利金被时间价值磨损',
    threshold: '低（净支出权利金，亏损有限但胜率偏低）',
  },
  {
    id: 'covered_call',
    viewTitle: '持仓增厚（已有现货/ETF）',
    viewSub: '震荡慢涨时卖购收租降成本',
    strategyName: '备兑开仓 (Covered Call)',
    tag: '现货增强 · 降本增效',
    profitSource: '现货上涨收益 + 卖出虚值认购的时间价值',
    worstCase: '单边暴跌（现货承担跌幅）或突然暴涨踏空（上方收益封顶）',
    threshold: '较低（ETF 期权需持有对应 10,000 份/张现货）',
    needsSpot: true,
  },
  {
    id: 'collar',
    viewTitle: '持仓防暴跌（领口保护）',
    viewSub: '买沽上保险 + 卖购省保费',
    strategyName: '领口策略 (Collar)',
    tag: '尾部风控 · 低成本对冲',
    profitSource: '规避尾部暴跌风险，同时用卖出上方认购补贴认沽保费',
    worstCase: '长期窄幅横盘或突然暴涨导致上方收益被封顶',
    threshold: '较低（ETF 期权即可操作，需持有对应标的现货）',
    needsSpot: true,
  },
]

const TOOLBOX_QUICK_COMPARE = [
  {
    name: '期货吃贴水',
    source: '基差收敛（贴水归零）',
    fear: '单边暴跌（防追保）',
    threshold: '门槛高（IM 一手名义价值超百万，需备足现金）',
  },
  {
    name: '备兑开仓',
    source: '标的上涨 + 时间价值',
    fear: '单边暴跌 / 突然暴涨踏空',
    threshold: '较低（ETF 期权几万元即可起步）',
  },
  {
    name: '垂直价差（四类）',
    source: '温和方向 / 区间震荡',
    fear: '反向单边突破',
    threshold: '低（风险锁死，最适合新手练手）',
  },
  {
    name: '期货空头对冲',
    source: '个股跑赢大盘（Alpha）',
    fear: '指数大涨但个股大跌',
    threshold: '高（需匹配市值，且有贴水成本）',
  },
  {
    name: '保护性认沽 / 领口',
    source: '规避尾部暴跌风险',
    fear: '长期窄幅横盘（磨保费）',
    threshold: '较低（ETF 期权即可操作）',
  },
  {
    name: '买跨式（赌变盘）',
    source: '波动率暴涨 + 大幅单边',
    fear: '利好/利空落地后横盘不动',
    threshold: '低（亏损有限，但胜率偏低）',
  },
]

interface StrategyLeg {
  side: 'buy' | 'sell'
  type: 'C' | 'P' | 'SPOT'
  strike: number
  price: number
  contract?: PlannerOptionContract
  role: string
}

function pickNearestIdx(rows: PlannerStrikeRow[], target: number): number {
  let best = 0
  let bestDiff = Infinity
  for (let i = 0; i < rows.length; i++) {
    const d = Math.abs(rows[i].strike - target)
    if (d < bestDiff) {
      bestDiff = d
      best = i
    }
  }
  return best
}

function findValidContractRow(
  rows: PlannerStrikeRow[],
  startIdx: number,
  side: 'C' | 'P',
  dir: 1 | -1
): number {
  const clamp = (i: number) => Math.max(0, Math.min(rows.length - 1, i))
  let idx = clamp(startIdx)
  for (let step = 0; step < rows.length; step++) {
    const cand = clamp(idx + step * dir)
    const c = side === 'C' ? rows[cand].call : rows[cand].put
    if (c && c.close != null && c.close > 0) return cand
  }
  for (let step = 1; step < rows.length; step++) {
    const cand = clamp(idx - step * dir)
    const c = side === 'C' ? rows[cand].call : rows[cand].put
    if (c && c.close != null && c.close > 0) return cand
  }
  return idx
}

export function OptionStrategyPlanner({
  exchange,
  productLabel,
  expiryLabel,
  tradeDate,
  strikeRows,
  volPcr,
  oiPcr,
  callVol,
  putVol,
  callOi,
  putOi,
  maxCallOiStrike,
  maxPutOiStrike,
}: OptionStrategyPlannerProps) {
  const { theme } = useApp()
  const isDark = theme === 'dark'

  const multiplier = exchange === 'CFFEX' ? 100 : 10000
  const priceDecimals = exchange === 'CFFEX' ? 1 : 4

  // 1. Infer current ATM / battleground strike from peak total volume (fallback: Call-Put parity or middle strike)
  const marketSignals = useMemo(() => {
    if (!strikeRows.length) return null

    let maxVolRow = strikeRows[Math.floor(strikeRows.length / 2)]
    let bestTotVol = -1
    for (const r of strikeRows) {
      const tv = r.callVol + r.putVol
      if (tv > bestTotVol) {
        bestTotVol = tv
        maxVolRow = r
      }
    }

    // Prefer live underlying spot price if provided by feed; otherwise refine via Put-Call parity
    const liveSpot = strikeRows.map((r) => r.call?.spot ?? r.put?.spot).find((s) => s != null && s > 0)
    let estSpot = liveSpot ?? maxVolRow.strike
    if (liveSpot == null && maxVolRow.call?.close != null && maxVolRow.put?.close != null) {
      const parity = maxVolRow.strike + (maxVolRow.call.close - maxVolRow.put.close)
      if (Number.isFinite(parity) && parity > 0) {
        estSpot = parity
      }
    }

    const support = maxPutOiStrike ?? strikeRows[Math.max(0, pickNearestIdx(strikeRows, estSpot) - 2)]?.strike
    const resistance =
      maxCallOiStrike ?? strikeRows[Math.min(strikeRows.length - 1, pickNearestIdx(strikeRows, estSpot) + 2)]?.strike

    let moodLabel = '多空均衡震荡'
    let moodTone: 'up' | 'down' | 'neutral' = 'neutral'
    let suggestedView: MarketViewId = 'iron_condor'

    if (volPcr != null && volPcr < 0.82) {
      moodLabel = oiPcr != null && oiPcr > 0.95 ? '短线偏多博弈、机构偏稳健' : '短期情绪偏乐观（震荡偏多）'
      moodTone = 'up'
      suggestedView = resistance && estSpot < resistance ? 'bull_call' : 'bull_put'
    } else if (volPcr != null && volPcr > 1.15) {
      moodLabel = '防御 / 偏空情绪升温'
      moodTone = 'down'
      suggestedView = support && estSpot > support ? 'bear_put' : 'bear_call'
    } else if (support && resistance && support < resistance) {
      moodLabel = '箱体震荡博弈'
      moodTone = 'neutral'
      suggestedView = 'iron_condor'
    }

    return {
      estSpot,
      battlegroundStrike: maxVolRow.strike,
      support,
      resistance,
      moodLabel,
      moodTone,
      suggestedView,
    }
  }, [strikeRows, volPcr, oiPcr, maxCallOiStrike, maxPutOiStrike])

  const [selectedView, setSelectedView] = useState<MarketViewId | null>(null)
  const [widthMode, setWidthMode] = useState<'tight' | 'balanced' | 'wide'>('balanced')
  const [lots, setLots] = useState<number>(1)
  const [copied, setCopied] = useState(false)
  const [showQuickRef, setShowQuickRef] = useState(false)

  const activeViewId: MarketViewId = selectedView || marketSignals?.suggestedView || 'bull_call'
  const activeViewDef = VIEW_DEFS.find((v) => v.id === activeViewId) || VIEW_DEFS[0]

  // 2. Construct concrete strategy legs from REAL option chain contracts
  const strategyPlan = useMemo(() => {
    if (!strikeRows.length || !marketSignals) return null
    const atmIdx = pickNearestIdx(strikeRows, marketSignals.estSpot)
    const stepSpan = widthMode === 'tight' ? 1 : widthMode === 'wide' ? 3 : 2
    const supIdx =
      marketSignals.support != null ? pickNearestIdx(strikeRows, marketSignals.support) : Math.max(0, atmIdx - stepSpan)
    const resIdx =
      marketSignals.resistance != null
        ? pickNearestIdx(strikeRows, marketSignals.resistance)
        : Math.min(strikeRows.length - 1, atmIdx + stepSpan)

    const legs: StrategyLeg[] = []

    const pushOpt = (idx: number, side: 'buy' | 'sell', type: 'C' | 'P', role: string) => {
      const r = strikeRows[idx]
      const c = type === 'C' ? r?.call : r?.put
      if (!r || !c || c.close == null) return false
      legs.push({ side, type, strike: r.strike, price: c.close, contract: c, role })
      return true
    }

    if (activeViewId === 'bull_call') {
      const lowIdx = findValidContractRow(strikeRows, atmIdx, 'C', -1)
      const desiredHigh = Math.max(lowIdx + 1, Math.min(strikeRows.length - 1, Math.max(resIdx, lowIdx + stepSpan)))
      const highIdx = findValidContractRow(strikeRows, desiredHigh, 'C', 1)
      pushOpt(lowIdx, 'buy', 'C', '买平值/低行权价认购（获取上涨敞口）')
      if (highIdx !== lowIdx) pushOpt(highIdx, 'sell', 'C', '卖上方压制位认购（降低权利金成本）')
    } else if (activeViewId === 'bull_put') {
      const desiredHigh = Math.min(atmIdx, Math.max(1, supIdx))
      const highIdx = findValidContractRow(strikeRows, desiredHigh, 'P', -1)
      const lowIdx = findValidContractRow(strikeRows, Math.max(0, highIdx - stepSpan), 'P', -1)
      pushOpt(highIdx, 'sell', 'P', '卖下方支撑位认沽（收取权利金）')
      if (lowIdx !== highIdx) pushOpt(lowIdx, 'buy', 'P', '买更低行权价认沽（锁死尾部暴跌风险）')
    } else if (activeViewId === 'bear_put') {
      const highIdx = findValidContractRow(strikeRows, atmIdx, 'P', 1)
      const desiredLow = Math.min(highIdx - 1, Math.max(0, Math.min(supIdx, highIdx - stepSpan)))
      const lowIdx = findValidContractRow(strikeRows, Math.max(0, desiredLow), 'P', -1)
      pushOpt(highIdx, 'buy', 'P', '买平值/高行权价认沽（获取下跌收益）')
      if (lowIdx !== highIdx) pushOpt(lowIdx, 'sell', 'P', '卖下方支撑位认沽（抵消权利金成本）')
    } else if (activeViewId === 'bear_call') {
      const desiredLow = Math.max(atmIdx, Math.min(strikeRows.length - 2, resIdx))
      const lowIdx = findValidContractRow(strikeRows, desiredLow, 'C', 1)
      const highIdx = findValidContractRow(strikeRows, Math.min(strikeRows.length - 1, lowIdx + stepSpan), 'C', 1)
      pushOpt(lowIdx, 'sell', 'C', '卖上方压制位认购（收取权利金）')
      if (highIdx !== lowIdx) pushOpt(highIdx, 'buy', 'C', '买更高行权价认购（锁死暴涨踏空风险）')
    } else if (activeViewId === 'iron_condor') {
      const sellPutIdx = findValidContractRow(strikeRows, Math.min(atmIdx - 1, Math.max(1, supIdx)), 'P', -1)
      const buyPutIdx = findValidContractRow(strikeRows, Math.max(0, sellPutIdx - stepSpan), 'P', -1)
      const sellCallIdx = findValidContractRow(
        strikeRows,
        Math.max(atmIdx + 1, Math.min(strikeRows.length - 2, resIdx)),
        'C',
        1
      )
      const buyCallIdx = findValidContractRow(
        strikeRows,
        Math.min(strikeRows.length - 1, sellCallIdx + stepSpan),
        'C',
        1
      )
      pushOpt(sellPutIdx, 'sell', 'P', '卖下沿支撑认沽（收租）')
      if (buyPutIdx !== sellPutIdx) pushOpt(buyPutIdx, 'buy', 'P', '买下沿保护认沽（封顶风险）')
      pushOpt(sellCallIdx, 'sell', 'C', '卖上沿压制认购（收租）')
      if (buyCallIdx !== sellCallIdx) pushOpt(buyCallIdx, 'buy', 'C', '买上沿保护认购（封顶风险）')
    } else if (activeViewId === 'long_straddle') {
      const callIdx = findValidContractRow(strikeRows, atmIdx, 'C', 1)
      const putIdx = findValidContractRow(strikeRows, atmIdx, 'P', -1)
      pushOpt(callIdx, 'buy', 'C', '买平值认购（博弈向上突破）')
      pushOpt(putIdx, 'buy', 'P', '买平值认沽（博弈向下突破）')
    } else if (activeViewId === 'covered_call') {
      legs.push({
        side: 'buy',
        type: 'SPOT',
        strike: Number(marketSignals.estSpot.toFixed(priceDecimals)),
        price: Number(marketSignals.estSpot.toFixed(priceDecimals)),
        role: '持有标的现货/ETF（多头底仓）',
      })
      const sellCallIdx = findValidContractRow(
        strikeRows,
        Math.max(atmIdx + 1, Math.min(strikeRows.length - 1, resIdx)),
        'C',
        1
      )
      pushOpt(sellCallIdx, 'sell', 'C', '卖上方虚值认购（收取权利金增厚收益）')
    } else if (activeViewId === 'collar') {
      legs.push({
        side: 'buy',
        type: 'SPOT',
        strike: Number(marketSignals.estSpot.toFixed(priceDecimals)),
        price: Number(marketSignals.estSpot.toFixed(priceDecimals)),
        role: '持有标的现货/ETF（多头底仓）',
      })
      const buyPutIdx = findValidContractRow(strikeRows, Math.min(atmIdx, Math.max(0, supIdx)), 'P', -1)
      const sellCallIdx = findValidContractRow(
        strikeRows,
        Math.max(atmIdx + 1, Math.min(strikeRows.length - 1, resIdx)),
        'C',
        1
      )
      pushOpt(buyPutIdx, 'buy', 'P', '买下方认沽（给底仓买下跌保险）')
      pushOpt(sellCallIdx, 'sell', 'C', '卖上方认购（补贴认沽保费）')
    }

    if (!legs.length) return null

    // Net option cashflow per 1 unit (positive = net credit received, negative = net debit paid)
    const optionNetUnit = legs
      .filter((l) => l.type !== 'SPOT')
      .reduce((acc, l) => acc + (l.side === 'sell' ? l.price : -l.price), 0)

    const optionNetCny = optionNetUnit * multiplier * lots

    // Compute expiry payoff across price grid
    const strikesUsed = legs.map((l) => l.strike)
    const minS = Math.min(...strikesUsed, marketSignals.estSpot)
    const maxS = Math.max(...strikesUsed, marketSignals.estSpot)
    const span = Math.max(maxS - minS, marketSignals.estSpot * 0.08)
    const lowBound = Math.max(0.01, minS - span * 0.45)
    const highBound = maxS + span * 0.45
    const steps = 64

    const evalPayoff = (spot: number) => {
      let pnlPerUnit = 0
      for (const l of legs) {
        if (l.type === 'SPOT') {
          pnlPerUnit += (spot - l.price) * (l.side === 'buy' ? 1 : -1)
        } else {
          const intrinsic = l.type === 'C' ? Math.max(0, spot - l.strike) : Math.max(0, l.strike - spot)
          pnlPerUnit += l.side === 'buy' ? intrinsic - l.price : l.price - intrinsic
        }
      }
      return pnlPerUnit * multiplier * lots
    }

    const curve: Array<{ spot: number; pnl: number }> = []
    for (let i = 0; i <= steps; i++) {
      const s = lowBound + ((highBound - lowBound) * i) / steps
      curve.push({ spot: Number(s.toFixed(priceDecimals)), pnl: Math.round(evalPayoff(s)) })
    }

    // Find breakeven points (sign changes along curve)
    const breakevens: number[] = []
    for (let i = 1; i < curve.length; i++) {
      const a = curve[i - 1]
      const b = curve[i]
      if ((a.pnl <= 0 && b.pnl > 0) || (a.pnl >= 0 && b.pnl < 0)) {
        const ratio = Math.abs(a.pnl) / (Math.abs(a.pnl) + Math.abs(b.pnl))
        const be = a.spot + (b.spot - a.spot) * ratio
        breakevens.push(Number(be.toFixed(priceDecimals)))
      }
    }

    const pnls = curve.map((p) => p.pnl)
    const maxProfit = Math.max(...pnls)
    const maxLoss = Math.min(...pnls)
    const unlimitedUpside = activeViewId === 'long_straddle'
    const unboundedDownside = activeViewId === 'covered_call'

    return {
      legs,
      optionNetUnit,
      optionNetCny,
      curve,
      breakevens,
      maxProfit,
      maxLoss,
      unlimitedUpside,
      unboundedDownside,
    }
  }, [strikeRows, marketSignals, activeViewId, widthMode, lots, multiplier, priceDecimals])

  // 3. EChart Payoff Option
  const payoffChartOption = useMemo(() => {
    if (!strategyPlan || !marketSignals) return null
    const textColor = isDark ? '#94a3b8' : '#64748b'
    const gridBorder = isDark ? 'rgba(148,163,184,0.14)' : 'rgba(15,23,42,0.08)'
    const xs = strategyPlan.curve.map((p) => String(p.spot))
    const ys = strategyPlan.curve.map((p) => p.pnl)
    const minPnl = Math.min(...ys, 0)
    const maxPnl = Math.max(...ys, 0)

    const markLines: any[] = [
      {
        yAxis: 0,
        lineStyle: { color: isDark ? '#64748b' : '#94a3b8', type: 'dashed', width: 1.2 },
        label: { formatter: '盈亏平衡 0', position: 'insideEndTop', color: textColor, fontSize: 10 },
      },
    ]

    if (strategyPlan.curve.length > 0) {
      const spotIdx = strategyPlan.curve.reduce(
        (best, p, i) => (Math.abs(p.spot - marketSignals.estSpot) < Math.abs(strategyPlan.curve[best].spot - marketSignals.estSpot) ? i : best),
        0
      )
      if (xs[spotIdx] !== undefined) {
        markLines.push({
          xAxis: xs[spotIdx],
          lineStyle: { color: '#2563eb', type: 'dotted', width: 1.4 },
          label: { formatter: `参考点位 ${fmtNum(marketSignals.estSpot, priceDecimals)}`, position: 'insideEndTop', color: '#2563eb', fontSize: 10 },
        })
      }
    }

    return {
      animation: false,
      tooltip: {
        trigger: 'axis',
        formatter: (params: any) => {
          const item = Array.isArray(params) ? params[0] : params
          if (!item) return ''
          const v = Number(item.value)
          const col = v >= 0 ? '#ef4444' : '#10b981'
          return `<div>到期标的价格：<b>${item.axisValue}</b></div><div>理论到期盈亏：<b style="color:${col}">${v >= 0 ? '+' : ''}${fmtInt(v)} 元</b></div>`
        },
      },
      grid: { left: 16, right: 20, top: 26, bottom: 24, containLabel: true },
      xAxis: {
        type: 'category',
        data: xs,
        axisLabel: { color: textColor, fontSize: 10 },
        axisLine: { lineStyle: { color: gridBorder } },
      },
      yAxis: {
        type: 'value',
        name: '到期盈亏(元)',
        nameTextStyle: { color: textColor, fontSize: 10 },
        min: Math.floor(minPnl * 1.12),
        max: Math.ceil(maxPnl * 1.12),
        axisLabel: { color: textColor, fontSize: 10 },
        splitLine: { lineStyle: { color: gridBorder } },
      },
      visualMap: {
        show: false,
        pieces: [
          { gte: 0, color: '#ef4444' },
          { lt: 0, color: '#10b981' },
        ],
      },
      series: [
        {
          name: '到期理论盈亏',
          type: 'line',
          data: ys,
          showSymbol: false,
          lineStyle: { width: 2.2 },
          areaStyle: { opacity: 0.14 },
          markLine: { silent: true, symbol: ['none', 'none'], data: markLines },
        },
      ],
    }
  }, [strategyPlan, marketSignals, isDark, priceDecimals])

  const handleCopyBlueprint = async () => {
    if (!strategyPlan || !marketSignals) return
    const lines = [
      `# 期权策略规划单 · ${productLabel}（到期 ${expiryLabel}）`,
      `- 数据基准日：${tradeDate} | 参考平值点位：${fmtNum(marketSignals.estSpot, priceDecimals)}`,
      `- 盘面信号：${marketSignals.moodLabel}（成交 PCR ${volPcr != null ? fmtNum(volPcr, 2) : '—'} / 持仓 PCR ${oiPcr != null ? fmtNum(oiPcr, 2) : '—'}；支撑 ${marketSignals.support ?? '—'} ~ 压制 ${marketSignals.resistance ?? '—'}）`,
      `- 选定观点：${activeViewDef.viewTitle}`,
      `- 对应策略：${activeViewDef.strategyName}（${lots} 组，乘数 ${multiplier}）`,
      '',
      '## 合约腿构成',
      ...strategyPlan.legs.map((l, idx) =>
        `${idx + 1}. [${l.side === 'buy' ? '买入' : '卖出'}] ${
          l.type === 'SPOT'
            ? `标的现货/ETF @ ${fmtNum(l.price, priceDecimals)}`
            : `${l.contract?.name || l.contract?.ts_code}（${l.contract?.ts_code}）| 行权价 ${l.strike} | 收盘价 ${fmtNum(l.price, priceDecimals)}`
        } — ${l.role}`
      ),
      '',
      '## 盈亏与风控测算（理论到期日，不含手续费与滑点）',
      `- 期权净权利金：${strategyPlan.optionNetCny >= 0 ? '净收入 +' : '净支出 '}${fmtInt(Math.abs(strategyPlan.optionNetCny))} 元`,
      `- 理论最大盈利：${strategyPlan.unlimitedUpside ? '理论上不封顶（随波动放大）' : `+${fmtInt(strategyPlan.maxProfit)} 元`}`,
      `- 理论最大亏损：${strategyPlan.unboundedDownside ? '随现货下跌线性扩大' : `${fmtInt(strategyPlan.maxLoss)} 元`}`,
      `- 盈亏平衡点：${strategyPlan.breakevens.length ? strategyPlan.breakevens.join(' / ') : '—'}`,
      `- 核心赚钱来源：${activeViewDef.profitSource}`,
      `- 最怕的行情：${activeViewDef.worstCase}`,
      '',
      '> 风险提示：本方案基于盘后收盘价与到期理论损益模型自动生成，仅用于策略结构推演与学习，不构成投资建议。',
    ]
    try {
      await navigator.clipboard.writeText(lines.join('\n'))
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {}
  }

  if (!marketSignals || !strategyPlan) return null

  return (
    <div className="card p-4 space-y-4 border-[var(--accent)]/30">
      {/* Section Header */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1.5 font-bold text-sm sm:text-base text-[var(--text-primary)]">
            <Sparkles className="w-4 h-4 text-[var(--accent)]" />
            观点 → 期权策略规划器
          </span>
          <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--accent-soft)]/30 text-[var(--accent)] font-semibold">
            基于当前真实期权链自动配腿与损益测算
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowQuickRef((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]"
          >
            <BookOpen className="w-3.5 h-3.5" />
            工具箱速查表
            {showQuickRef ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
          </button>
          <button
            onClick={handleCopyBlueprint}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[var(--accent)] text-white text-[11px] font-semibold hover:opacity-90"
          >
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            {copied ? '已复制策略单' : '复制策略规划单'}
          </button>
        </div>
      </div>

      {/* Auto Market View Readout (4-dimension signal summary) */}
      <div className="rounded-xl bg-[var(--bg-subtle)]/70 border border-[var(--border-subtle)] p-3 space-y-2 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="font-bold text-[var(--text-primary)]">当前期权链盘面解读：</span>
            <span
              className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                marketSignals.moodTone === 'up'
                  ? 'badge-up'
                  : marketSignals.moodTone === 'down'
                  ? 'badge-down'
                  : 'bg-[var(--bg-muted)] text-[var(--text-primary)]'
              }`}
            >
              {marketSignals.moodLabel}
            </span>
          </div>
          <span className="text-[11px] text-[var(--text-muted)] tabular-nums">
            机构箱体：{marketSignals.support ?? '—'}（强支撑）~ {marketSignals.resistance ?? '—'}（强压制）· 多空主战场 {marketSignals.battlegroundStrike}
          </span>
        </div>

        <div className="grid sm:grid-cols-3 gap-2 text-[11px] text-[var(--text-secondary)] leading-relaxed">
          <div className="p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            <span className="font-semibold text-[var(--text-primary)]">1. 情绪温度（PCR）：</span>
            成交 PCR {volPcr != null ? fmtNum(volPcr, 2) : '—'}（购 {fmtInt(callVol)} vs 沽 {fmtInt(putVol)}），持仓 PCR{' '}
            {oiPcr != null ? fmtNum(oiPcr, 2) : '—'}（购 {fmtInt(callOi)} vs 沽 {fmtInt(putOi)}）。
          </div>
          <div className="p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            <span className="font-semibold text-[var(--text-primary)]">2. 机构筹码箱体：</span>
            认沽最大持仓在 <b>{marketSignals.support ?? '—'}</b>（卖方防守下沿），认购最大持仓在{' '}
            <b>{marketSignals.resistance ?? '—'}</b>（卖方压制上沿）。
          </div>
          <div className="p-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
            <span className="font-semibold text-[var(--text-primary)]">3. 多空主战场：</span>
            成交峰值集中在 <b>{marketSignals.battlegroundStrike}</b> 附近（平值推算约{' '}
            <b>{fmtNum(marketSignals.estSpot, priceDecimals)}</b>），适合围绕该中枢与箱体边界构筑策略。
          </div>
        </div>
      </div>

      {/* Step 1: Select Market View */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-bold text-[var(--text-primary)] flex items-center gap-1.5">
            <Target className="w-3.5 h-3.5 text-[var(--accent)]" />
            第一步：选择你的市场观点（已按盘面默认推荐，可自由切换）
          </div>
          <div className="flex items-center gap-2 text-[11px]">
            <div className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-[var(--bg-muted)]">
              {([
                ['tight', '窄间距'],
                ['balanced', '均衡(默认)'],
                ['wide', '宽间距'],
              ] as const).map(([k, lbl]) => (
                <button
                  key={k}
                  onClick={() => setWidthMode(k)}
                  className={`px-2 py-0.5 rounded-md font-medium ${
                    widthMode === k ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs font-semibold' : 'text-[var(--text-muted)]'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <label className="inline-flex items-center gap-1 text-[var(--text-muted)]">
              组数:
              <input
                type="number"
                min={1}
                max={100}
                value={lots}
                onChange={(e) => setLots(Math.max(1, Math.min(100, Number(e.target.value) || 1)))}
                className="w-12 px-1.5 py-0.5 rounded border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs text-center font-mono text-[var(--text-primary)]"
              />
            </label>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {VIEW_DEFS.map((v) => {
            const active = activeViewId === v.id
            const isSuggested = marketSignals.suggestedView === v.id
            return (
              <button
                key={v.id}
                onClick={() => setSelectedView(v.id)}
                className={`text-left p-2.5 rounded-xl border transition-all ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]/30 shadow-xs'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 hover:border-[var(--border-strong)]'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-bold text-[var(--text-primary)]">{v.viewTitle}</span>
                  {isSuggested && (
                    <span className="px-1 py-0.5 rounded text-[9px] font-bold bg-[var(--accent)] text-white shrink-0">
                      盘面推荐
                    </span>
                  )}
                </div>
                <div className="text-[10px] text-[var(--text-muted)] mt-0.5">{v.viewSub}</div>
              </button>
            )
          })}
        </div>
      </div>

      {/* Step 2: Generated Strategy Blueprint Output */}
      <div className="grid lg:grid-cols-12 gap-3.5 items-start">
        {/* Left 7 Cols: Concrete Legs & Metrics */}
        <div className="lg:col-span-7 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border-subtle)]">
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-bold text-sm text-[var(--text-primary)]">{activeViewDef.strategyName}</span>
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--accent-soft)]/30 text-[var(--accent)] font-semibold">
                  {activeViewDef.tag}
                </span>
              </div>
              <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                {productLabel} · 到期 {expiryLabel} · 乘数 {multiplier} · {lots} 组
              </div>
            </div>
          </div>

          {/* 4 Strategy Payoff KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 tabular-nums">
            <div className="p-2 rounded-lg bg-[var(--bg-subtle)]/70">
              <div className="text-[10px] text-[var(--text-muted)]">
                {strategyPlan.optionNetCny >= 0 ? '期权净收权利金' : '期权净付权利金'}
              </div>
              <div className={`text-sm font-bold mt-0.5 ${strategyPlan.optionNetCny >= 0 ? 'text-up' : 'text-[var(--text-primary)]'}`}>
                {strategyPlan.optionNetCny >= 0 ? '+' : '-'}
                {fmtInt(Math.abs(strategyPlan.optionNetCny))} 元
              </div>
            </div>
            <div className="p-2 rounded-lg bg-[var(--bg-subtle)]/70">
              <div className="text-[10px] text-[var(--text-muted)]">理论最大盈利</div>
              <div className="text-sm font-bold text-up mt-0.5">
                {strategyPlan.unlimitedUpside ? '不封顶' : `+${fmtInt(strategyPlan.maxProfit)} 元`}
              </div>
            </div>
            <div className="p-2 rounded-lg bg-[var(--bg-subtle)]/70">
              <div className="text-[10px] text-[var(--text-muted)]">理论最大亏损</div>
              <div className="text-sm font-bold text-down mt-0.5">
                {strategyPlan.unboundedDownside ? '随现货下跌' : `${fmtInt(strategyPlan.maxLoss)} 元`}
              </div>
            </div>
            <div className="p-2 rounded-lg bg-[var(--bg-subtle)]/70">
              <div className="text-[10px] text-[var(--text-muted)]">到期盈亏平衡点</div>
              <div className="text-sm font-bold text-[var(--text-primary)] mt-0.5">
                {strategyPlan.breakevens.length ? strategyPlan.breakevens.join(' / ') : '—'}
              </div>
            </div>
          </div>

          {/* Concrete Legs Table */}
          <div className="overflow-x-auto">
            <table className="w-full text-xs tabular-nums">
              <thead className="text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                <tr>
                  <th className="py-1.5 text-left font-medium">方向</th>
                  <th className="py-1.5 text-left font-medium">具体合约 / 标的</th>
                  <th className="py-1.5 text-right font-medium">行权价</th>
                  <th className="py-1.5 text-right font-medium">收盘参考价</th>
                  <th className="py-1.5 text-left pl-2 font-medium">作用</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]/70">
                {strategyPlan.legs.map((l, idx) => (
                  <tr key={idx}>
                    <td className="py-2">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                          l.side === 'buy' ? 'badge-up' : 'badge-down'
                        }`}
                      >
                        {l.side === 'buy' ? '买入' : '卖出'}
                      </span>
                    </td>
                    <td className="py-2">
                      {l.type === 'SPOT' ? (
                        <div className="font-semibold text-[var(--text-primary)]">标的现货 / ETF 底仓</div>
                      ) : (
                        <>
                          <div className="font-semibold text-[var(--text-primary)]">{l.contract?.name}</div>
                          <div className="text-[10px] font-mono text-[var(--text-muted)]">{l.contract?.ts_code}</div>
                        </>
                      )}
                    </td>
                    <td className="py-2 text-right font-semibold">{l.strike}</td>
                    <td className="py-2 text-right font-semibold">{fmtNum(l.price, priceDecimals)}</td>
                    <td className="py-2 pl-2 text-[11px] text-[var(--text-secondary)]">{l.role}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Risk / Source Notes */}
          <div className="grid sm:grid-cols-2 gap-2 text-[11px] pt-1">
            <div className="p-2.5 rounded-lg bg-emerald-500/[0.06] border border-emerald-500/20 space-y-0.5">
              <div className="font-semibold text-[var(--text-primary)] flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-500" /> 核心赚钱来源
              </div>
              <div className="text-[var(--text-secondary)]">{activeViewDef.profitSource}</div>
            </div>
            <div className="p-2.5 rounded-lg bg-amber-500/[0.07] border border-amber-500/25 space-y-0.5">
              <div className="font-semibold text-[var(--text-primary)] flex items-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-500" /> 最怕的行情与门槛
              </div>
              <div className="text-[var(--text-secondary)]">
                {activeViewDef.worstCase} · 门槛：{activeViewDef.threshold}
              </div>
            </div>
          </div>
        </div>

        {/* Right 5 Cols: Expiry Payoff Diagram */}
        <div className="lg:col-span-5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="font-bold text-xs text-[var(--text-primary)]">到期理论损益曲线（元）</h3>
            <span className="text-[10px] text-[var(--text-muted)]">红盈 / 绿亏 · 不含手续费</span>
          </div>
          {payoffChartOption && <EChart option={payoffChartOption} height={265} />}
          <p className="text-[10px] text-[var(--text-muted)] leading-relaxed">
            提示：基于盘后收盘价测算到期日内在价值损益，未计入盘中隐含波动率（IV）变化、保证金占用变动及滑点，仅作交易结构推演参考，不构成投资建议。
          </p>
        </div>
      </div>

      {/* Collapsible Toolbox Quick Reference Table */}
      {showQuickRef && (
        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3.5 space-y-2">
          <div className="text-xs font-bold text-[var(--text-primary)]">衍生品工具箱速查对比</div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                <tr>
                  <th className="py-1.5 text-left font-medium">策略类型</th>
                  <th className="py-1.5 text-left font-medium">核心赚钱来源</th>
                  <th className="py-1.5 text-left font-medium">最怕的行情</th>
                  <th className="py-1.5 text-left font-medium">资金门槛 / 实操难度</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-subtle)]/70">
                {TOOLBOX_QUICK_COMPARE.map((r) => (
                  <tr key={r.name}>
                    <td className="py-1.5 font-semibold text-[var(--text-primary)]">{r.name}</td>
                    <td className="py-1.5 text-[var(--text-secondary)]">{r.source}</td>
                    <td className="py-1.5 text-[var(--text-secondary)]">{r.fear}</td>
                    <td className="py-1.5 text-[var(--text-muted)]">{r.threshold}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}
