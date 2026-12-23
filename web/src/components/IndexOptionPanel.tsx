import { useCallback, useEffect, useMemo, useState } from 'react'
import { Layers, RefreshCw } from 'lucide-react'
import { apiGet } from '../lib/api'
import { fmtInt, fmtNum, fmtPct, pctColorClass } from '../lib/format'
import { useAutoRefresh } from '../lib/useAutoRefresh'
import { EChart } from './EChart'
import { useApp } from '../context/AppContext'
import { OptionStrategyPlanner } from './OptionStrategyPlanner'

interface OptionContract {
  ts_code: string
  name: string
  underlying: string
  expiry: string
  call_put: 'C' | 'P' | string
  strike: number | null
  close: number | null
  pct_chg?: number | null
  volume: number | null
  oi: number | null
  amount_yi: number | null
  iv?: number | null
  delta?: number | null
  theta?: number | null
  spot?: number | null
}

type ExchangeCode = 'CFFEX' | 'SSE' | 'SZSE'

const EXCHANGE_TABS: Array<{ code: ExchangeCode; label: string; desc: string }> = [
  { code: 'CFFEX', label: '中金所股指期权', desc: '沪深300 / 上证50 / 中证1000' },
  { code: 'SSE', label: '上交所 ETF 期权', desc: '50ETF / 300ETF / 500ETF / 科创50' },
  { code: 'SZSE', label: '深交所 ETF 期权', desc: '创业板 / 深100 / 300ETF / 500ETF' },
]

function getProductKey(c: OptionContract, exchange: ExchangeCode): string {
  if (exchange === 'CFFEX') {
    const m = String(c.underlying || '').match(/^([A-Z]+)/)
    return m ? m[1] : String(c.underlying || 'OTHER')
  }
  return String(c.underlying || 'OTHER')
}

function getProductLabel(key: string): string {
  const map: Record<string, string> = {
    IO: '沪深300股指 (IO)',
    HO: '上证50股指 (HO)',
    MO: '中证1000股指 (MO)',
    'OP510050.SH': '上证50ETF (510050)',
    'OP510300.SH': '沪深300ETF (510300)',
    'OP510500.SH': '中证500ETF (510500)',
    'OP588000.SH': '科创50ETF (588000)',
    'OP588080.SH': '科创50易方达 (588080)',
    'OP159901.SZ': '深证100ETF (159901)',
    'OP159915.SZ': '创业板ETF (159915)',
    'OP159919.SZ': '嘉实300ETF (159919)',
    'OP159922.SZ': '嘉实500ETF (159922)',
  }
  return map[key] || key
}

function fmtExpiry(raw: string): string {
  const s = String(raw || '')
  if (s.length === 8 && /^\d+$/.test(s)) {
    return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`
  }
  return s || '—'
}

export function IndexOptionPanel() {
  const { theme } = useApp()
  const isDark = theme === 'dark'

  const [exchange, setExchange] = useState<ExchangeCode>('CFFEX')
  const [rawResp, setRawResp] = useState<any>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [selectedProduct, setSelectedProduct] = useState<string>('')
  const [selectedExpiry, setSelectedExpiry] = useState<string>('')
  const [chartMetric, setChartMetric] = useState<'oi' | 'volume'>('oi')
  const [tableView, setTableView] = useState<'tquote' | 'active'>('tquote')
  const [autoRefresh, setAutoRefresh] = useState(true)

  const load = useCallback((ex: ExchangeCode, force = false, silent = false) => {
    if (!silent) setLoading(true)
    setError(null)
    apiGet(`/api/v2/options/chain?exchange=${ex}${force ? '&refresh=1' : ''}`)
      .then((res: any) => {
        setRawResp(res)
      })
      .catch((e: any) => {
        if (!silent) {
          setError(e?.message || '期权数据读取失败')
          setRawResp(null)
        }
      })
      .finally(() => {
        if (!silent) setLoading(false)
      })
  }, [])

  useEffect(() => {
    load(exchange, false, false)
  }, [exchange, load])

  const isLiveData = Boolean(rawResp?.is_live)
  useAutoRefresh(() => load(exchange, false, true), 30_000, isLiveData && autoRefresh)

  const contracts: OptionContract[] = useMemo(() => {
    const arr = rawResp?.options || rawResp?.data?.options || []
    return Array.isArray(arr) ? arr : []
  }, [rawResp])

  const tradeDate: string = rawResp?.trade_date || ''
  const quoteTime: string = rawResp?.quote_time || ''
  const sourceLabel: string = rawResp?.source || ''
  const metaNote: string = rawResp?.note || ''

  // Available products sorted by total OI + volume
  const products = useMemo(() => {
    const agg = new Map<string, { key: string; label: string; oi: number; vol: number; count: number }>()
    for (const c of contracts) {
      const key = getProductKey(c, exchange)
      const prev = agg.get(key) || { key, label: getProductLabel(key), oi: 0, vol: 0, count: 0 }
      prev.oi += Number(c.oi || 0)
      prev.vol += Number(c.volume || 0)
      prev.count += 1
      agg.set(key, prev)
    }
    return Array.from(agg.values()).sort((a, b) => b.oi - a.oi || b.vol - a.vol)
  }, [contracts, exchange])

  // Auto-select top product when exchange loads
  useEffect(() => {
    if (!products.length) {
      setSelectedProduct('')
      return
    }
    if (!products.some((p) => p.key === selectedProduct)) {
      setSelectedProduct(products[0].key)
    }
  }, [products, selectedProduct])

  const productContracts = useMemo(() => {
    if (!selectedProduct) return contracts
    return contracts.filter((c) => getProductKey(c, exchange) === selectedProduct)
  }, [contracts, exchange, selectedProduct])

  // Available expiries for selected product
  const expiries = useMemo(() => {
    const agg = new Map<string, { expiry: string; oi: number; vol: number; count: number }>()
    for (const c of productContracts) {
      const exp = String(c.expiry || '')
      if (!exp) continue
      const prev = agg.get(exp) || { expiry: exp, oi: 0, vol: 0, count: 0 }
      prev.oi += Number(c.oi || 0)
      prev.vol += Number(c.volume || 0)
      prev.count += 1
      agg.set(exp, prev)
    }
    return Array.from(agg.values()).sort((a, b) => a.expiry.localeCompare(b.expiry))
  }, [productContracts])

  // Default to the expiry with the largest OI (avoids expired 0-OI front month)
  useEffect(() => {
    if (!expiries.length) {
      setSelectedExpiry('')
      return
    }
    if (selectedExpiry !== 'ALL' && !expiries.some((e) => e.expiry === selectedExpiry)) {
      const main = [...expiries].sort((a, b) => b.oi - a.oi || b.vol - a.vol)[0]
      setSelectedExpiry(main ? main.expiry : expiries[0].expiry)
    }
  }, [expiries, selectedExpiry])

  const filteredContracts = useMemo(() => {
    if (!selectedExpiry || selectedExpiry === 'ALL') return productContracts
    return productContracts.filter((c) => String(c.expiry || '') === selectedExpiry)
  }, [productContracts, selectedExpiry])

  // Summary metrics + Strike pairing (Call vs Put)
  const analytics = useMemo(() => {
    let callVol = 0
    let putVol = 0
    let callOi = 0
    let putOi = 0
    let callAmt = 0
    let putAmt = 0

    const byStrike = new Map<number, { strike: number; call?: OptionContract; put?: OptionContract; callVol: number; putVol: number; callOi: number; putOi: number }>()

    for (const c of filteredContracts) {
      const v = Number(c.volume || 0)
      const oi = Number(c.oi || 0)
      const amt = Number(c.amount_yi || 0)
      const isCall = c.call_put === 'C'
      if (isCall) {
        callVol += v
        callOi += oi
        callAmt += amt
      } else if (c.call_put === 'P') {
        putVol += v
        putOi += oi
        putAmt += amt
      }
      if (c.strike != null) {
        const row = byStrike.get(c.strike) || {
          strike: c.strike,
          callVol: 0,
          putVol: 0,
          callOi: 0,
          putOi: 0,
        }
        if (isCall) {
          row.call = c
          row.callVol += v
          row.callOi += oi
        } else if (c.call_put === 'P') {
          row.put = c
          row.putVol += v
          row.putOi += oi
        }
        byStrike.set(c.strike, row)
      }
    }

    const strikeRows = Array.from(byStrike.values()).sort((a, b) => a.strike - b.strike)
    const maxCallOiRow = strikeRows.reduce<(typeof strikeRows)[0] | null>(
      (best, r) => (!best || r.callOi > best.callOi ? r : best),
      null
    )
    const maxPutOiRow = strikeRows.reduce<(typeof strikeRows)[0] | null>(
      (best, r) => (!best || r.putOi > best.putOi ? r : best),
      null
    )

    return {
      callVol,
      putVol,
      callOi,
      putOi,
      totalAmt: callAmt + putAmt,
      volPcr: callVol > 0 ? putVol / callVol : null,
      oiPcr: callOi > 0 ? putOi / callOi : null,
      strikeRows,
      maxCallOiStrike: maxCallOiRow && maxCallOiRow.callOi > 0 ? maxCallOiRow.strike : null,
      maxPutOiStrike: maxPutOiRow && maxPutOiRow.putOi > 0 ? maxPutOiRow.strike : null,
    }
  }, [filteredContracts])

  const activeContracts = useMemo(() => {
    return [...filteredContracts]
      .sort((a, b) => Number(b.volume || 0) - Number(a.volume || 0) || Number(b.oi || 0) - Number(a.oi || 0))
      .slice(0, 25)
  }, [filteredContracts])

  const chartOption = useMemo(() => {
    if (!analytics.strikeRows.length) return null
    const textColor = isDark ? '#94a3b8' : '#64748b'
    const gridBorder = isDark ? 'rgba(148,163,184,0.14)' : 'rgba(15,23,42,0.08)'
    const strikes = analytics.strikeRows.map((r) => String(r.strike))
    const callData = analytics.strikeRows.map((r) => (chartMetric === 'oi' ? Math.round(r.callOi) : Math.round(r.callVol)))
    const putData = analytics.strikeRows.map((r) => (chartMetric === 'oi' ? Math.round(r.putOi) : Math.round(r.putVol)))

    return {
      animation: false,
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
      },
      legend: {
        top: 0,
        textStyle: { color: textColor, fontSize: 11 },
      },
      grid: { left: 16, right: 16, top: 32, bottom: 24, containLabel: true },
      xAxis: {
        type: 'category',
        data: strikes,
        axisLabel: { color: textColor, fontSize: 10 },
        axisLine: { lineStyle: { color: gridBorder } },
      },
      yAxis: {
        type: 'value',
        name: chartMetric === 'oi' ? '持仓(手)' : '成交(手)',
        nameTextStyle: { color: textColor, fontSize: 10 },
        axisLabel: { color: textColor, fontSize: 10 },
        splitLine: { lineStyle: { color: gridBorder } },
      },
      series: [
        {
          name: chartMetric === 'oi' ? '认购持仓 (Call OI)' : '认购成交 (Call Vol)',
          type: 'bar',
          data: callData,
          itemStyle: { color: '#ef4444', borderRadius: [3, 3, 0, 0] },
          barMaxWidth: 16,
        },
        {
          name: chartMetric === 'oi' ? '认沽持仓 (Put OI)' : '认沽成交 (Put Vol)',
          type: 'bar',
          data: putData,
          itemStyle: { color: '#10b981', borderRadius: [3, 3, 0, 0] },
          barMaxWidth: 16,
        },
      ],
    }
  }, [analytics.strikeRows, chartMetric, isDark])

  return (
    <div className="space-y-4">
      {/* Header & Exchange / Product / Expiry Controls */}
      <div className="card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="inline-flex items-center gap-1.5 font-bold text-sm sm:text-base">
              <Layers className="w-4 h-4 text-[var(--accent)]" />
              指数与 ETF 期权链监控
            </span>
            {isLiveData ? (
              <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-md bg-emerald-500/12 border border-emerald-500/30 text-down font-semibold tabular-nums">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                实时 {tradeDate} {quoteTime} · {sourceLabel}
              </span>
            ) : (
              tradeDate && (
                <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-[var(--text-muted)] tabular-nums">
                  {sourceLabel || '日频'} {tradeDate} · 共 {contracts.length} 个合约
                </span>
              )
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {isLiveData && (
              <button
                onClick={() => setAutoRefresh((v) => !v)}
                className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg border text-[11px] font-medium ${
                  autoRefresh
                    ? 'border-emerald-500/40 bg-emerald-500/10 text-down'
                    : 'border-[var(--border-subtle)] text-[var(--text-muted)]'
                }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full bg-current ${autoRefresh ? 'animate-pulse' : ''}`} />
                {autoRefresh ? '30s实时' : '已暂停'}
              </button>
            )}
            <button
              onClick={() => load(exchange, true, false)}
              disabled={loading}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] hover:bg-[var(--bg-subtle)] text-xs font-medium"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              刷新
            </button>
          </div>
        </div>

        {/* Exchange Switcher */}
        <div className="flex flex-wrap gap-2">
          {EXCHANGE_TABS.map((ex) => (
            <button
              key={ex.code}
              onClick={() => {
                if (exchange === ex.code) return
                setRawResp(null)
                setExchange(ex.code)
                setSelectedProduct('')
                setSelectedExpiry('')
              }}
              className={`px-3 py-1.5 rounded-lg border text-left transition-colors ${
                exchange === ex.code
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)]/30 text-[var(--accent)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 text-[var(--text-secondary)] hover:border-[var(--border-strong)]'
              }`}
            >
              <div className="text-xs font-bold">{ex.label}</div>
              <div className="text-[10px] text-[var(--text-muted)]">{ex.desc}</div>
            </button>
          ))}
        </div>

        {/* Product & Expiry Selector */}
        {products.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[var(--border-subtle)]">
            <div className="flex flex-wrap items-center gap-1.5">
              {products.map((p) => (
                <button
                  key={p.key}
                  onClick={() => {
                    setSelectedProduct(p.key)
                    setSelectedExpiry('')
                  }}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                    selectedProduct === p.key
                      ? 'bg-[var(--accent)] text-white font-semibold'
                      : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>

            {expiries.length > 0 && (
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-[var(--text-muted)]">到期日：</span>
                <select
                  value={selectedExpiry}
                  onChange={(e) => setSelectedExpiry(e.target.value)}
                  className="px-2.5 py-1 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-surface)] text-xs font-mono"
                >
                  {expiries.map((e) => (
                    <option key={e.expiry} value={e.expiry}>
                      {fmtExpiry(e.expiry)}（持仓 {fmtInt(e.oi)} 手）
                    </option>
                  ))}
                  <option value="ALL">全部到期日汇总</option>
                </select>
              </div>
            )}
          </div>
        )}
      </div>

      {error && (
        <div className="card p-4 text-xs text-down">{error}</div>
      )}

      {loading && !contracts.length ? (
        <div className="card p-10 text-center text-xs text-[var(--text-muted)]">正在加载期权链数据…</div>
      ) : !filteredContracts.length ? (
        <div className="card p-10 text-center text-xs text-[var(--text-muted)]">当前筛选条件下暂无期权合约数据。</div>
      ) : (
        <>
          {/* 4 KPI Summary Cards */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
            <div className="card p-3.5">
              <div className="text-[11px] text-[var(--text-muted)]">成交量 PCR (认沽/认购)</div>
              <div className="text-xl font-bold mt-1">
                {analytics.volPcr != null ? fmtNum(analytics.volPcr, 2) : '—'}
              </div>
              <div className="text-[11px] text-[var(--text-muted)] mt-1">
                购 <span className="text-up font-medium">{fmtInt(analytics.callVol)}</span> · 沽{' '}
                <span className="text-down font-medium">{fmtInt(analytics.putVol)}</span> 手
              </div>
            </div>

            <div className="card p-3.5">
              <div className="text-[11px] text-[var(--text-muted)]">持仓量 PCR (OI Put/Call)</div>
              <div className="text-xl font-bold mt-1">
                {analytics.oiPcr != null ? fmtNum(analytics.oiPcr, 2) : '—'}
              </div>
              <div className="text-[11px] text-[var(--text-muted)] mt-1">
                购 <span className="text-up font-medium">{fmtInt(analytics.callOi)}</span> · 沽{' '}
                <span className="text-down font-medium">{fmtInt(analytics.putOi)}</span> 手
              </div>
            </div>

            <div className="card p-3.5">
              <div className="text-[11px] text-[var(--text-muted)]">区间总成交额</div>
              <div className="text-xl font-bold mt-1">{fmtNum(analytics.totalAmt, 2)} 亿</div>
              <div className="text-[11px] text-[var(--text-muted)] mt-1">
                覆盖 {analytics.strikeRows.length} 个行权价 · {filteredContracts.length} 个合约
              </div>
            </div>

            <div className="card p-3.5">
              <div className="text-[11px] text-[var(--text-muted)]">持仓筹码密集行权价</div>
              <div className="mt-1 space-y-0.5 text-xs font-bold">
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-muted)] font-normal">认购最大持仓(压制)</span>
                  <span className="text-up">{analytics.maxCallOiStrike ?? '—'}</span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-[var(--text-muted)] font-normal">认沽最大持仓(支撑)</span>
                  <span className="text-down">{analytics.maxPutOiStrike ?? '—'}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Interactive Market View -> Option Strategy Blueprint Planner */}
          {selectedExpiry && selectedExpiry !== 'ALL' ? (
            <OptionStrategyPlanner
              exchange={exchange}
              productLabel={getProductLabel(selectedProduct)}
              expiryLabel={fmtExpiry(selectedExpiry)}
              tradeDate={tradeDate}
              strikeRows={analytics.strikeRows}
              volPcr={analytics.volPcr}
              oiPcr={analytics.oiPcr}
              callVol={analytics.callVol}
              putVol={analytics.putVol}
              callOi={analytics.callOi}
              putOi={analytics.putOi}
              maxCallOiStrike={analytics.maxCallOiStrike}
              maxPutOiStrike={analytics.maxPutOiStrike}
            />
          ) : (
            <div className="card p-3.5 text-xs text-[var(--text-muted)]">
              提示：选择上方具体的单一到期日后，将自动开启「观点 → 期权策略规划器」并匹配同到期日真实合约与损益曲线。
            </div>
          )}

          {/* Strike Distribution Bar Chart */}
          <div className="card p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-bold text-sm">各行权价认购 / 认沽分布</h2>
                <p className="text-[11px] text-[var(--text-muted)]">
                  红柱为认购（Call）、绿柱为认沽（Put），用于观察筹码密集区与支撑/阻力分布。
                </p>
              </div>
              <div className="inline-flex gap-1 p-0.5 rounded-lg bg-[var(--bg-muted)] text-xs">
                <button
                  onClick={() => setChartMetric('oi')}
                  className={`px-2.5 py-1 rounded-md font-semibold ${
                    chartMetric === 'oi' ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-secondary)]'
                  }`}
                >
                  持仓量分布 (OI)
                </button>
                <button
                  onClick={() => setChartMetric('volume')}
                  className={`px-2.5 py-1 rounded-md font-semibold ${
                    chartMetric === 'volume' ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-secondary)]'
                  }`}
                >
                  成交量分布 (Vol)
                </button>
              </div>
            </div>
            {chartOption && <EChart option={chartOption} height={270} />}
          </div>

          {/* T-Quote Chain / Active Contracts Table */}
          <div className="card p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--bg-muted)] text-xs">
                <button
                  onClick={() => setTableView('tquote')}
                  className={`px-3 py-1 rounded-md font-semibold ${
                    tableView === 'tquote' ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-secondary)]'
                  }`}
                >
                  T 型报价表（按行权价配对）
                </button>
                <button
                  onClick={() => setTableView('active')}
                  className={`px-3 py-1 rounded-md font-semibold ${
                    tableView === 'active' ? 'bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs' : 'text-[var(--text-secondary)]'
                  }`}
                >
                  活跃合约 Top 25
                </button>
              </div>
              {metaNote && <span className="text-[11px] text-[var(--text-muted)]">{metaNote}</span>}
            </div>

            {tableView === 'tquote' ? (
              <div className="overflow-x-auto max-h-[480px] overflow-y-auto">
                <table className="w-full text-xs tabular-nums">
                  <thead className="sticky top-0 bg-[var(--bg-surface)] text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                    <tr>
                      <th className="py-2 text-right font-medium">认购额(亿)</th>
                      <th className="py-2 text-right font-medium">认购持仓</th>
                      <th className="py-2 text-right font-medium">认购成交</th>
                      <th className="py-2 text-right font-semibold text-up pr-3">{isLiveData ? '认购现价' : '认购收盘'}</th>
                      <th className="py-2 text-center font-bold bg-[var(--bg-subtle)] text-[var(--text-primary)] px-3">
                        行权价
                      </th>
                      <th className="py-2 text-left font-semibold text-down pl-3">{isLiveData ? '认沽现价' : '认沽收盘'}</th>
                      <th className="py-2 text-right font-medium">认沽成交</th>
                      <th className="py-2 text-right font-medium">认沽持仓</th>
                      <th className="py-2 text-right font-medium">认沽额(亿)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]/70">
                    {analytics.strikeRows.map((row) => {
                      const isMaxCall = analytics.maxCallOiStrike === row.strike
                      const isMaxPut = analytics.maxPutOiStrike === row.strike
                      return (
                        <tr key={row.strike} className="hover:bg-[var(--bg-subtle)]/60">
                          <td className="py-1.5 text-right text-[var(--text-muted)]">
                            {row.call?.amount_yi != null ? fmtNum(row.call.amount_yi, 3) : '—'}
                          </td>
                          <td className={`py-1.5 text-right ${isMaxCall ? 'font-bold text-up' : ''}`}>
                            {row.callOi > 0 ? fmtInt(row.callOi) : '—'}
                          </td>
                          <td className="py-1.5 text-right">
                            {row.callVol > 0 ? fmtInt(row.callVol) : '—'}
                          </td>
                          <td className="py-1.5 text-right font-semibold text-up pr-3">
                            {row.call?.close != null ? fmtNum(row.call.close, 4) : '—'}
                          </td>
                          <td className="py-1.5 text-center font-bold bg-[var(--bg-subtle)]/80 px-3">
                            <span>{row.strike}</span>
                            {isMaxCall && <span className="ml-1 text-[9px] text-up">购顶</span>}
                            {isMaxPut && <span className="ml-1 text-[9px] text-down">沽顶</span>}
                          </td>
                          <td className="py-1.5 text-left font-semibold text-down pl-3">
                            {row.put?.close != null ? fmtNum(row.put.close, 4) : '—'}
                          </td>
                          <td className="py-1.5 text-right">
                            {row.putVol > 0 ? fmtInt(row.putVol) : '—'}
                          </td>
                          <td className={`py-1.5 text-right ${isMaxPut ? 'font-bold text-down' : ''}`}>
                            {row.putOi > 0 ? fmtInt(row.putOi) : '—'}
                          </td>
                          <td className="py-1.5 text-right text-[var(--text-muted)]">
                            {row.put?.amount_yi != null ? fmtNum(row.put.amount_yi, 3) : '—'}
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="overflow-x-auto max-h-[480px] overflow-y-auto">
                <table className="w-full text-xs tabular-nums">
                  <thead className="sticky top-0 bg-[var(--bg-surface)] text-[11px] text-[var(--text-muted)] border-b border-[var(--border-subtle)]">
                    <tr>
                      <th className="py-2 text-left font-medium">合约名称 / 代码</th>
                      <th className="py-2 text-center font-medium">方向</th>
                      <th className="py-2 text-right font-medium">行权价</th>
                      <th className="py-2 text-center font-medium">到期日</th>
                      <th className="py-2 text-right font-medium">{isLiveData ? '最新价 / 涨跌' : '收盘价'}</th>
                      <th className="py-2 text-right font-medium">成交量(手)</th>
                      <th className="py-2 text-right font-medium">持仓量(手)</th>
                      <th className="py-2 text-right font-medium">成交额(亿)</th>
                      {exchange === 'CFFEX' && isLiveData && <th className="py-2 text-right font-medium">IV / Delta</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border-subtle)]/70">
                    {activeContracts.map((c) => {
                      const isCall = c.call_put === 'C'
                      return (
                        <tr key={c.ts_code} className="hover:bg-[var(--bg-subtle)]/60">
                          <td className="py-2">
                            <div className="font-semibold text-[var(--text-primary)]">{c.name}</div>
                            <div className="text-[10px] font-mono text-[var(--text-muted)]">{c.ts_code}</div>
                          </td>
                          <td className="py-2 text-center">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                isCall ? 'badge-up' : 'badge-down'
                              }`}
                            >
                              {isCall ? '认购 Call' : '认沽 Put'}
                            </span>
                          </td>
                          <td className="py-2 text-right font-semibold">{c.strike ?? '—'}</td>
                          <td className="py-2 text-center font-mono text-[11px] text-[var(--text-muted)]">
                            {fmtExpiry(c.expiry)}
                          </td>
                          <td className="py-2 text-right font-semibold">
                            <div>{c.close != null ? fmtNum(c.close, 4) : '—'}</div>
                            {c.pct_chg != null && (
                              <div className={`text-[10px] ${pctColorClass(c.pct_chg)}`}>{fmtPct(c.pct_chg)}</div>
                            )}
                          </td>
                          <td className="py-2 text-right font-semibold">{c.volume != null ? fmtInt(c.volume) : '—'}</td>
                          <td className="py-2 text-right">{c.oi != null ? fmtInt(c.oi) : '—'}</td>
                          <td className="py-2 text-right text-[var(--text-muted)]">
                            {c.amount_yi != null ? fmtNum(c.amount_yi, 3) : '—'}
                          </td>
                          {exchange === 'CFFEX' && isLiveData && (
                            <td className="py-2 text-right text-[11px] text-[var(--text-secondary)]">
                              {c.iv != null ? `${fmtNum(c.iv, 1)}%` : '—'}
                              {c.delta != null ? ` / ${fmtNum(c.delta, 2)}` : ''}
                            </td>
                          )}
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  )
}
