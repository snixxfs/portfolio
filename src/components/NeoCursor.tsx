import { useEffect, useRef } from 'react'

/**
 * Decorative lime ring that trails the REAL pointer. The native cursor is never hidden,
 * so it can't vanish or lag; the ring only adds flair (grows on links, squeezes on click).
 * One rAF loop writes a transform directly: no React state, no page re-renders.
 */
export function NeoCursor() {
  const ring = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return
    const r = ring.current!
    const root = document.documentElement

    let x = innerWidth / 2, y = innerHeight / 2, rx = x, ry = y, raf = 0, inside = false
    const move = (e: PointerEvent) => {
      x = e.clientX
      y = e.clientY
      if (!inside) { inside = true; rx = x; ry = y; root.classList.add('neo-cursor-on') }
    }
    const loop = () => {
      rx += (x - rx) * 0.25
      ry += (y - ry) * 0.25
      r.style.transform = `translate3d(${rx}px, ${ry}px, 0)`
      raf = requestAnimationFrame(loop)
    }
    const over = (e: MouseEvent) => {
      r.classList.toggle('is-hover', !!(e.target as Element).closest?.('a, button, [role="tab"]'))
    }
    const leave = () => { inside = false; root.classList.remove('neo-cursor-on') }
    const down = () => r.classList.add('is-down')
    const up = () => r.classList.remove('is-down')

    addEventListener('pointermove', move, { passive: true })
    addEventListener('mouseover', over, { passive: true })
    addEventListener('pointerdown', down, { passive: true })
    addEventListener('pointerup', up, { passive: true })
    document.addEventListener('mouseleave', leave)
    raf = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(raf)
      removeEventListener('pointermove', move)
      removeEventListener('mouseover', over)
      removeEventListener('pointerdown', down)
      removeEventListener('pointerup', up)
      document.removeEventListener('mouseleave', leave)
      root.classList.remove('neo-cursor-on')
    }
  }, [])

  return <div ref={ring} className="neo-cursor-ring" aria-hidden="true" />
}
