"use client"

import { useEffect, useId, useRef, useState, type ReactNode } from "react"
import { ArrowLeft, ArrowRight } from "lucide-react"
import { cn } from "@/lib/utils"

/** Native horizontal scrolling with quiet floating desktop arrows on hover/focus (zero footer bloat). */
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
    const gap = Number.parseFloat(getComputedStyle(track.firstElementChild ?? track).gap) || 12
    const step = cell ? (cell.getBoundingClientRect().width + gap) * 2 : track.clientWidth * 0.8
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    track.scrollBy({ left: direction * step, behavior: reduceMotion ? "instant" : "smooth" })
  }

  return (
    <div className={cn("group/track relative min-w-0", className)}>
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

      {position.overflow && !position.start && (
        <button
          type="button"
          aria-label={`Productos anteriores: ${label}`}
          aria-controls={id}
          onClick={() => scroll(-1)}
          className="absolute left-1 top-[34%] z-20 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-border/80 bg-background/90 text-foreground shadow-sm backdrop-blur-xs transition-opacity sm:flex sm:opacity-0 sm:group-hover/track:opacity-100 sm:focus-visible:opacity-100 hover:border-foreground/50"
        >
          <ArrowLeft aria-hidden className="h-4 w-4" />
        </button>
      )}

      {position.overflow && !position.end && (
        <button
          type="button"
          aria-label={`Más productos: ${label}`}
          aria-controls={id}
          onClick={() => scroll(1)}
          className="absolute right-1 top-[34%] z-20 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-border/80 bg-background/90 text-foreground shadow-sm backdrop-blur-xs transition-opacity sm:flex sm:opacity-0 sm:group-hover/track:opacity-100 sm:focus-visible:opacity-100 hover:border-foreground/50"
        >
          <ArrowRight aria-hidden className="h-4 w-4" />
        </button>
      )}
    </div>
  )
}
