import { useLayoutEffect, useRef, type ReactNode } from 'react'

// Only the rows scroll. Their viewport and the overlay share a containing block.
export function ScrollOverlay({ children, label }: { children: ReactNode; label: string }) {
  const viewport = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const thumb = useRef<HTMLSpanElement>(null)
  const grab = useRef(0)

  useLayoutEffect(() => {
    const list = viewport.current!
    const rail = track.current!
    const handle = thumb.current!
    let timer = 0
    function sync() {
      const height = list.scrollHeight
      const range = height - list.clientHeight
      rail.hidden = range <= 0
      if (rail.hidden) return
      const length = rail.clientHeight
      const size = Math.min(length, Math.max(32, (length * list.clientHeight) / height))
      const fraction = Math.min(1, Math.max(0, list.scrollTop / range))
      handle.style.height = size + 'px'
      handle.style.transform = 'translateY(' + (length - size) * fraction + 'px)'
      rail.setAttribute('aria-valuenow', String(Math.round(fraction * 100)))
    }
    function onScroll() {
      sync()
      rail.classList.add('scrolling')
      window.clearTimeout(timer)
      timer = window.setTimeout(() => rail.classList.remove('scrolling'), 850)
    }
    function onKey(e: KeyboardEvent) {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      if (
        e.target instanceof Element &&
        e.target.closest('input, textarea, select, dialog, [contenteditable]')
      )
        return
      const deltas: Record<string, number> = {
        Home: -list.scrollHeight,
        End: list.scrollHeight,
        PageUp: -list.clientHeight * 0.9,
        PageDown: list.clientHeight * 0.9,
        ArrowUp: -40,
        ArrowDown: 40,
      }
      if (Object.hasOwn(deltas, e.key) && !rail.hidden) {
        e.preventDefault()
        list.scrollBy(0, deltas[e.key])
      }
    }
    const observer = new ResizeObserver(sync)
    observer.observe(list)
    observer.observe(content.current!)
    window.addEventListener('keydown', onKey)
    list.addEventListener('scroll', onScroll, { passive: true })
    sync()
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
      window.removeEventListener('keydown', onKey)
      list.removeEventListener('scroll', onScroll)
    }
  }, [])

  function move(y: number) {
    const rail = track.current!.getBoundingClientRect()
    const travel = rail.height - thumb.current!.getBoundingClientRect().height
    if (travel <= 0) return
    const list = viewport.current!
    const range = list.scrollHeight - list.clientHeight
    list.scrollTop = ((y - rail.top - grab.current) / travel) * range
  }

  return (
    <div className="scroll-region">
      <div ref={viewport} id="app-list" role="region" aria-label={label} tabIndex={0}>
        <div ref={content} className="scroll-content wrap">
          {children}
        </div>
      </div>
      <div
        ref={track}
        className="scroll-overlay"
        role="scrollbar"
        aria-label={label + '滚动条'}
        aria-controls="app-list"
        aria-orientation="vertical"
        aria-valuenow={0}
        tabIndex={0}
        onWheel={(e) => {
          if (!e.ctrlKey) viewport.current!.scrollBy(0, e.deltaY)
        }}
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return
          e.preventDefault()
          e.currentTarget.setPointerCapture(e.pointerId)
          const box = thumb.current!.getBoundingClientRect()
          grab.current = e.target === thumb.current ? e.clientY - box.top : box.height / 2
          move(e.clientY)
        }}
        onPointerMove={(e) => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) move(e.clientY)
        }}
      >
        <span ref={thumb} />
      </div>
    </div>
  )
}
