/** Strict financial number formatting — never leak raw floats or .0 integers. */

export function fmtNum(val: number | null | undefined, digits = 2, fallback = '—'): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return fallback
  return val.toLocaleString('zh-CN', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })
}

export function fmtInt(val: number | null | undefined, fallback = '—'): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return fallback
  return Math.round(val).toLocaleString('zh-CN')
}

export function fmtPct(val: number | null | undefined, digits = 2, signed = true, fallback = '—'): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return fallback
  const sign = signed && val > 0 ? '+' : ''
  return `${sign}${val.toFixed(digits)}%`
}

export function fmtYi(val: number | null | undefined, digits = 2, fallback = '—'): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return fallback
  if (Math.abs(val) >= 10000) {
    return `${(val / 10000).toFixed(2)} 万亿`
  }
  return `${val.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })} 亿`
}

export function pctColorClass(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val) || val === 0) {
    return 'text-[var(--text-secondary)]'
  }
  return val > 0 ? 'text-up' : 'text-down'
}

export function toneClass(tone?: string): string {
  if (tone === 'hot' || tone === 'up') return 'badge-up'
  if (tone === 'down') return 'badge-down'
  if (tone === 'signal' || tone === 'warn') return 'badge-signal'
  if (tone === 'trend' || tone === 'accent') return 'badge-accent'
  return 'badge-neutral'
}
