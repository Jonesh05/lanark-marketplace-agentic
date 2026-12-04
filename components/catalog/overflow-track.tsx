"use client"

import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import { ArrowLeft, ArrowRight } from "lucide-react"
import { cn } from "@/lib/utils"

/** Native scrolling with controls derived from actual overflow, not item count. */
export function OverflowTrack({
  label,
  className,
  children,
}: {
  label: string
  className?: string
  children: ReactNode
}) {
  const id = useId()
  const trackRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ overflow: false, start: true, end: false })

  useEffect(() => {
    const track = trackRef.current
    if (!track) return
    const measure = () => {
      const max = track.scrollWidth - track.clientWidth
      const next = { overflow: max > 2, start: track.scrollLeft <= 2, end: track.scrollLeft >= max - 2 }
      setPosition((previous) =>
        previous.overflow === next.overflow && previous.start === next.start && previous.end === next.end
          ? previous : next,
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(track)
    if (track.firstElementChild) observer.observe(track.firstElementChild)
    track.addEventListener("scroll", measure, { passive: true })
    return () => {
      observer.disconnect()
      track.removeEventListener("scroll", measure)
    }
  }, [children])

  function scroll(direction: -1 | 1) {
    const track = trackRef.current
    if (!track) return
    const cell = track.querySelector<HTMLElement>(".rail-cell")
    const gap = Number.parseFloat(getComputedStyle(track.firstElementChild ?? track).gap) || 16
    const step = cell ? cell.getBoundingClientRect().width + gap : track.clientWidth * 0.85
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    track.scrollBy({ left: direction * step, behavior: reduceMotion ? "instant" : "smooth" })
  }

  return (
    <div className={cn("min-w-0", className)}>
      <div
        ref={trackRef}
        id={id}
        role="region"
        aria-label={label}
        tabIndex={position.overflow ? 0 : -1}
        className="rail-track no-scrollbar focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        <ul role="list" className="rail-list">{children}</ul>
      </div>
      {position.overflow && (
        <div className="flex min-h-11 items-center justify-between gap-4 border-t border-border pt-2">
          <p className="text-xs text-muted-foreground">
            <span className="sm:hidden">Desliza para explorar</span>
            <span className="hidden sm:inline">Explora los productos</span>
          </p>
          <div className="hidden gap-2 sm:flex">
            <button
              type="button"
              aria-label={`Productos anteriores: ${label}`}
              aria-controls={id}
              disabled={position.start}
              onClick={() => scroll(-1)}
              className="flex h-11 w-11 items-center justify-center rounded-full border border-border hover:border-foreground disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-accent"
            >
              <ArrowLeft aria-hidden className="h-5 w-5" />
            </button>
            <button
              type="button"
              aria-label={`Más productos: ${label}`}
              aria-controls={id}
              disabled={position.end}
              onClick={() => scroll(1)}
              className="flex h-11 w-11 items-center justify-center rounded-full border border-border hover:border-foreground disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-accent"
            >
              <ArrowRight aria-hidden className="h-5 w-5" />
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
