"use client"

import { useEffect, useRef, useState } from "react"

export interface AisleIndexItem {
  /** DOM id of the aisle section. */
  anchor: string
  label: string
  count: number
  /** The count spelled out for screen readers, e.g. "14 productos". */
  countLabel: string
}

/**
 * Px taken by the sticky site header plus this index: the line an aisle has
 * to reach to become the current one.
 */
const STICKY_STACK = 112
/** Room kept between the current link and the edge of the index. */
const EDGE = 16

/**
 * The store's aisle index: a sticky, horizontally scrollable line of plain
 * text links, one per aisle, with its product count. The aisle being read is
 * underlined in accent.
 *
 * The links are ordinary in-page anchors and work without script. Script only
 * marks the current aisle (an IntersectionObserver, no scroll listener), keeps
 * its link in view, and lands on the aisle named in the URL on a direct visit.
 */
export function AisleIndex({
  items,
  label,
}: {
  items: AisleIndexItem[]
  label: string
}) {
  const [current, setCurrent] = useState<string | null>(null)
  const listRef = useRef<HTMLOListElement>(null)
  const aligned = useRef(false)

  // A link straight to an aisle (#pasillo-...): the page streams in, so the
  // browser looks for the anchor before it exists. Align to it once.
  useEffect(() => {
    if (aligned.current) return
    aligned.current = true
    const anchor = decodeURIComponent(window.location.hash.slice(1))
    if (!anchor || window.scrollY > 0) return
    if (!items.some((item) => item.anchor === anchor)) return
    document.getElementById(anchor)?.scrollIntoView()
  }, [items])

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return
    const inBand = new Set<string>()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) inBand.add(entry.target.id)
          else inBand.delete(entry.target.id)
        }
        const first = items.find((item) => inBand.has(item.anchor))
        if (first) {
          setCurrent(first.anchor)
          return
        }
        // Nothing on the line: between two aisles the last one stays current,
        // but above the first aisle (the storefront) none is.
        const top = items[0] ? document.getElementById(items[0].anchor) : null
        if (top && top.getBoundingClientRect().top > STICKY_STACK) {
          setCurrent(null)
        }
      },
      { rootMargin: `-${STICKY_STACK}px 0px -60% 0px` },
    )
    for (const item of items) {
      const section = document.getElementById(item.anchor)
      if (section) observer.observe(section)
    }
    return () => observer.disconnect()
  }, [items])

  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    const behavior = calm ? "auto" : "smooth"
    const link = list.querySelector<HTMLElement>("[aria-current]")
    if (!current || !link) {
      list.scrollTo({ left: 0, behavior })
      return
    }
    const listBox = list.getBoundingClientRect()
    const linkBox = link.getBoundingClientRect()
    const before = linkBox.left - listBox.left - EDGE
    const after = linkBox.right - listBox.right + EDGE
    const delta = before < 0 ? before : after > 0 ? after : 0
    if (delta !== 0) list.scrollBy({ left: delta, behavior })
  }, [current])

  return (
    <nav
      aria-label={label}
      className="sticky top-14 z-30 -mx-4 bg-background after:absolute after:inset-x-0 after:bottom-0 after:h-px after:bg-border lg:mx-0"
    >
      <ol
        ref={listRef}
        role="list"
        className="no-scrollbar relative z-10 flex gap-x-7 overflow-x-auto overflow-y-hidden px-4 lg:px-0"
      >
        {items.map((item) => (
          <li key={item.anchor} className="shrink-0">
            <a
              href={`#${item.anchor}`}
              aria-current={current === item.anchor ? "location" : undefined}
              className="relative flex h-11 items-center gap-1.5 text-sm text-muted-foreground transition-colors after:absolute after:inset-x-0 after:bottom-0 after:h-px after:origin-left after:scale-x-0 after:bg-accent after:transition-transform after:duration-300 hover:text-foreground hover:after:scale-x-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent aria-[current=location]:text-foreground aria-[current=location]:after:scale-x-100"
            >
              {item.label}
              <span
                aria-hidden
                className="font-mono text-[0.6875rem] text-muted-foreground tabular-nums"
              >
                {item.count}
              </span>
              <span className="sr-only">, {item.countLabel}</span>
            </a>
          </li>
        ))}
      </ol>
    </nav>
  )
}
