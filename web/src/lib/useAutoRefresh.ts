import { useEffect, useRef } from 'react'

/**
 * Silent visibility-aware auto-refresh hook with:
 * - In-flight re-entrancy guard (prevents stacking slow responses)
 * - Small random jitter on visibility catch-up (prevents thundering herd on tab resume)
 * - Event-driven SSE integration: when live SSE stream is active, suppresses blind polling
 *   and triggers immediately on `chilam:live-tick` push events (falling back to polling if SSE drops).
 */
export function useAutoRefresh(
  callback: () => void | Promise<void>,
  intervalMs: number,
  enabled: boolean,
  sseEventType: string = 'market'
) {
  const cbRef = useRef(callback)
  const lastRunRef = useRef<number>(Date.now())
  const inFlightRef = useRef<boolean>(false)

  useEffect(() => {
    cbRef.current = callback
  }, [callback])

  useEffect(() => {
    if (!enabled || intervalMs <= 0) return

    let timer: number | undefined
    let jitterTimer: number | undefined

    const run = () => {
      if (document.visibilityState !== 'visible' || inFlightRef.current) return
      inFlightRef.current = true
      lastRunRef.current = Date.now()
      Promise.resolve(cbRef.current()).finally(() => {
        inFlightRef.current = false
      })
    }

    timer = window.setInterval(() => {
      // When SSE stream is healthy and interval is >= 20s, skip redundant blind timer ticks
      const sseActive = Boolean((window as any).__chilamSseConnected)
      if (sseActive && intervalMs >= 20_000 && Date.now() - lastRunRef.current < intervalMs * 3) {
        return
      }
      run()
    }, intervalMs)

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastRunRef.current >= intervalMs) {
        if (jitterTimer !== undefined) window.clearTimeout(jitterTimer)
        jitterTimer = window.setTimeout(run, Math.floor(Math.random() * 600))
      }
    }

    const onSseTick = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail
      if (!detail || detail.kind === sseEventType || detail.kind === 'all') {
        run()
      }
    }

    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('chilam:live-tick', onSseTick)

    return () => {
      if (timer !== undefined) window.clearInterval(timer)
      if (jitterTimer !== undefined) window.clearTimeout(jitterTimer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('chilam:live-tick', onSseTick)
    }
  }, [intervalMs, enabled, sseEventType])
}
