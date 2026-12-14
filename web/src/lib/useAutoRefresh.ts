import { useEffect, useRef } from 'react'

/**
 * Silent visibility-aware auto-refresh hook.
 * - Only ticks when `enabled` is true and the browser tab is visible.
 * - Immediately triggers a gentle catch-up tick when user returns to the tab after intervalMs.
 */
export function useAutoRefresh(callback: () => void | Promise<void>, intervalMs: number, enabled: boolean) {
  const cbRef = useRef(callback)
  const lastRunRef = useRef<number>(Date.now())

  useEffect(() => {
    cbRef.current = callback
  }, [callback])

  useEffect(() => {
    if (!enabled || intervalMs <= 0) return

    let timer: number | undefined
    const run = () => {
      if (document.visibilityState !== 'visible') return
      lastRunRef.current = Date.now()
      void cbRef.current()
    }

    timer = window.setInterval(run, intervalMs)

    const onVisibility = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastRunRef.current >= intervalMs) {
        run()
      }
    }
    document.addEventListener('visibilitychange', onVisibility)

    return () => {
      if (timer !== undefined) window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [intervalMs, enabled])
}
