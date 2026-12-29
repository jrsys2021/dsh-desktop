/** Resolve xterm colors from the host theme tokens applied to our own element. */
import { useEffect, useState } from 'react'
import type { RefObject } from 'react'

export interface XtermColors {
  background?: string
  foreground?: string
  cursor?: string
  selectionBackground?: string
}

function usableColor(value: string | undefined): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (trimmed === '' || trimmed === 'transparent' || /^rgba\(\s*0,\s*0,\s*0,\s*0\s*\)$/.test(trimmed)) return undefined
  return trimmed
}

/**
 * Read the element's computed background and foreground, which our own CSS
 * binds to `--dsw-alias-*` tokens. No colors are hard-coded here.
 */
export function readXtermColors(element: HTMLElement | null): XtermColors {
  if (element === null || typeof getComputedStyle !== 'function') return {}
  const style = getComputedStyle(element)
  const background = usableColor(style.backgroundColor)
  const foreground = usableColor(style.color)
  const colors: XtermColors = {}
  if (background !== undefined) colors.background = background
  if (foreground !== undefined) {
    colors.foreground = foreground
    colors.cursor = foreground
  }
  return colors
}

function sameColors(a: XtermColors, b: XtermColors): boolean {
  return a.background === b.background && a.foreground === b.foreground && a.cursor === b.cursor && a.selectionBackground === b.selectionBackground
}

/** Re-resolve the colors when the host switches theme on the root element. */
export function useXtermColors(ref: RefObject<HTMLElement | null>): XtermColors {
  const [colors, setColors] = useState<XtermColors>(() => readXtermColors(ref.current))
  useEffect(() => {
    let alive = true
    const update = (): void => {
      if (!alive) return
      const next = readXtermColors(ref.current)
      setColors(previous => (sameColors(previous, next) ? previous : next))
    }
    update()
    if (typeof MutationObserver === 'undefined' || typeof document === 'undefined') return () => { alive = false }
    const observer = new MutationObserver(update)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme', 'data-color-scheme'],
    })
    const media = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : undefined
    media?.addEventListener?.('change', update)
    return () => {
      alive = false
      observer.disconnect()
      media?.removeEventListener?.('change', update)
    }
  }, [ref])
  return colors
}
