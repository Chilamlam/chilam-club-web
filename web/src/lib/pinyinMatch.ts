/**
 * Lightweight zero-dependency Chinese pinyin-initials matcher for all client-side
 * search/filter inputs across the site (supports code, Chinese name, and pinyin initials
 * including common A-share polyphones like 银行 -> yh, 重庆 -> cq, 长春 -> cc).
 */

const LETTERS = 'abcdefghjklmnopqrstwxyz'
const BOUNDARIES = '阿芭擦搭蛾发噶哈击喀拉妈拿哦啪期然撒塌挖昔压匝'

const POLYPHONES: Record<string, string[]> = {
  行: ['h', 'x'],
  重: ['c', 'z'],
  长: ['c', 'z'],
  乐: ['l', 'y'],
  厦: ['x', 's'],
  藏: ['z', 'c'],
  调: ['t', 'd'],
  朝: ['c', 'z'],
  盛: ['s', 'c'],
  传: ['c', 'z'],
  广: ['g'],
  奇: ['q', 'j'],
  露: ['l'],
  艾: ['a'],
}

let collator: Intl.Collator | null = null
try {
  collator = new Intl.Collator('zh-Hans-CN-u-co-pinyin')
} catch {
  try {
    collator = new Intl.Collator('zh-CN')
  } catch {
    collator = null
  }
}

const charCache = new Map<string, string[]>()
const strCache = new Map<string, string[]>()

function charInitials(ch: string): string[] {
  const hit = charCache.get(ch)
  if (hit) return hit
  let res: string[]
  if (/[a-zA-Z0-9]/.test(ch)) {
    res = [ch.toLowerCase()]
  } else if (POLYPHONES[ch]) {
    res = POLYPHONES[ch]
  } else if (/[\u4e00-\u9fff]/.test(ch) && collator) {
    let found = ''
    for (let i = LETTERS.length - 1; i >= 0; i--) {
      if (collator.compare(ch, BOUNDARIES[i]) >= 0) {
        found = LETTERS[i]
        break
      }
    }
    res = found ? [found] : ['']
  } else {
    res = ['']
  }
  charCache.set(ch, res)
  return res
}

/** Generate pinyin initial variants for a string (capped to avoid combinatorial blowup). */
export function getPinyinInitials(text: string): string[] {
  if (!text) return ['']
  const hit = strCache.get(text)
  if (hit) return hit

  let variants = ['']
  for (const ch of text) {
    const opts = charInitials(ch)
    if (opts.length === 1) {
      const c = opts[0]
      if (c) variants = variants.map((v) => v + c)
    } else if (variants.length < 8) {
      const next: string[] = []
      for (const v of variants) {
        for (const c of opts) next.push(v + c)
      }
      variants = next
    } else {
      const c = opts[0]
      if (c) variants = variants.map((v) => v + c)
    }
  }

  if (strCache.size > 6000) strCache.clear()
  strCache.set(text, variants)
  return variants
}

/**
 * Match a user query against one or more candidate text fields.
 * Supports:
 * - Case-insensitive substring match (code, Chinese name, English ticker)
 * - Pinyin initials match (e.g. "kly" -> "凯莱英", "rjfw" -> "软件服务", "yh" -> "银行")
 */
export function matchesQuery(query: string, ...fields: Array<string | null | undefined>): boolean {
  const q = (query || '').trim().toLowerCase()
  if (!q) return true
  const isAsciiAlphaNum = /^[a-z0-9]+$/.test(q)
  for (const raw of fields) {
    if (!raw) continue
    const s = String(raw)
    if (s.toLowerCase().includes(q)) return true
    if (isAsciiAlphaNum && /[\u4e00-\u9fff]/.test(s)) {
      const variants = getPinyinInitials(s)
      for (const v of variants) {
        if (v.includes(q)) return true
      }
    }
  }
  return false
}
