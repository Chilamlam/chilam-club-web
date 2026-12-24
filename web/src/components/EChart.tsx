import { useEffect, useRef } from 'react'
import type { ECharts, EChartsCoreOption } from 'echarts/core'

let _echartsPromise: Promise<typeof import('echarts/core')> | null = null

function loadECharts() {
  if (!_echartsPromise) {
    _echartsPromise = import('../lib/echartsInit').then((m) => m.default)
  }
  return _echartsPromise
}

interface EChartProps {
  option: EChartsCoreOption
  height?: number | string
  className?: string
  onPointClick?: (params: any) => void
}

export function EChart({ option, height = 300, className = '', onPointClick }: EChartProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const instRef = useRef<ECharts | null>(null)
  const optionRef = useRef(option)
  const clickRef = useRef(onPointClick)

  optionRef.current = option
  clickRef.current = onPointClick

  useEffect(() => {
    const el = hostRef.current
    if (!el) return
    let cancelled = false
    let rafId = 0
    let ro: ResizeObserver | null = null

    loadECharts().then((echarts) => {
      if (cancelled || !hostRef.current) return
      const chart = echarts.init(hostRef.current, undefined, { renderer: 'canvas' })
      instRef.current = chart
      chart.setOption(optionRef.current, { notMerge: true, lazyUpdate: true })
      chart.on('click', (params: any) => {
        clickRef.current?.(params)
      })
      ro = new ResizeObserver(() => {
        cancelAnimationFrame(rafId)
        rafId = requestAnimationFrame(() => chart.resize())
      })
      ro.observe(hostRef.current)
    })

    return () => {
      cancelled = true
      cancelAnimationFrame(rafId)
      ro?.disconnect()
      instRef.current?.dispose()
      instRef.current = null
    }
  }, [])

  useEffect(() => {
    const chart = instRef.current
    if (!chart) return
    chart.setOption(option, { notMerge: true, lazyUpdate: true })
  }, [option])

  return (
    <div
      ref={hostRef}
      className={`w-full ${className}`}
      style={{ height: typeof height === 'number' ? `${height}px` : height }}
    />
  )
}
