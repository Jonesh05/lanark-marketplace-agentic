import Link from "next/link"
import type { CSSProperties, ReactNode } from "react"
import { ArrowRight } from "lucide-react"
import type { Product } from "@/lib/types"
import { ProductTile } from "@/components/product-tile"
import { OverflowTrack } from "@/components/catalog/overflow-track"
import { cn } from "@/lib/utils"
import copy from "@/lib/copy/en"

/** Most tiles a scrolling rail shows before handing over to the full list. */
export const RAIL_LIMIT = 12
/** Default threshold used by storefront links to the complete aisle. */
export const RAIL_MIN_SCROLL = 4
/** Tiles whose image loads eagerly; the rest are lazy. */
const EAGER_TILES = 3

const FOCUS_RING = "focus-visible:outline-2 focus-visible:outline-accent"

export interface RailProps {
  /** Optional accessible name; kept compatible with existing callers. */
  label?: string
  /** Serif title. Without it the rail has no header and no top rule. */
  title?: string
  titleHref?: string
  /** Mono micro-label above the title. */
  eyebrow?: string
  /** Text link on the right of the header. */
  linkHref?: string
  linkLabel?: string
  /** Anchor id of the rail. */
  id?: string
  /** Cell count, available to consuming styles. Overflow is measured separately. */
  cells?: number
  headingLevel?: 2 | 3
  className?: string
  children: ReactNode
}

/**
 * The shell of a rail: a header on a hairline top rule (serif title, optional
 * micro-label, a text link on the right), and whatever
 * the rail holds. No box, no background, no radius.
 *
 * Geometry comes from the `rail` utility in app/globals.css. On small screens
 * the track runs into the page gutter (`--rail-gutter`, 1rem by default), so
 * the rail expects a parent with that inline padding.
 */
export function Rail({
  label,
  title,
  titleHref,
  eyebrow,
  linkHref,
  linkLabel,
  id,
  cells,
  headingLevel = 3,
  className,
  children,
}: RailProps) {
  const Root = title ? "section" : "div"
  const Heading = headingLevel === 2 ? "h2" : "h3"
  const style = cells ? ({ "--rail-count": cells } as CSSProperties) : undefined

  return (
    <Root
      id={id}
      aria-label={label}
      style={style}
      className={cn("rail scroll-mt-28", className)}
    >
      {title && (
        <header className="border-t border-border pt-5 pb-4">
          {eyebrow && <p className="micro-label mb-2.5">{eyebrow}</p>}
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
            <Heading className="min-w-0 font-serif text-[2rem] leading-[1.1] tracking-[-0.01em] text-balance sm:text-4xl">
              {titleHref ? (
                <Link
                  href={titleHref}
                  className={cn(
                    "decoration-accent decoration-1 underline-offset-[6px] hover:underline focus-visible:outline-offset-4",
                    FOCUS_RING,
                  )}
                >
                  {title}
                </Link>
              ) : (
                title
              )}
            </Heading>
            {linkHref && linkLabel && (
              <Link
                href={linkHref}
                className={cn(
                  "inline-flex min-h-11 shrink-0 items-center gap-2 text-sm leading-5 text-foreground underline decoration-border decoration-1 underline-offset-[6px] transition-colors hover:decoration-accent focus-visible:outline-offset-4",
                  FOCUS_RING,
                )}
              >
                {linkLabel}
                <ArrowRight aria-hidden className="h-4 w-4" />
              </Link>
            )}
          </div>
        </header>
      )}
      {children}
    </Root>
  )
}

/**
 * The scrollable track: a keyboard-focusable, labelled region (arrow keys
 * scroll it natively) holding a list of cells. It is the rail's only landmark;
 * the shell around it is named by its heading. Scrolling is native; measured
 * overflow enables optional desktop arrows and a mobile swipe cue.
 */
export function RailTrack({
  label,
  className,
  children,
}: {
  label: string
  className?: string
  children: ReactNode
}) {
  return (
    <OverflowTrack label={label} className={className}>
      {children}
    </OverflowTrack>
  )
}

export function RailCell({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  return <li className={cn("rail-cell", className)}>{children}</li>
}

/** Closing cell of a capped rail: "Ver los N productos", set as type. */
function RailEnd({
  href,
  total,
  label,
}: {
  href: string
  total: number
  label: string
}) {
  return (
    <Link
      href={href}
      aria-label={`${copy.store.rail.seeAllLead} ${total} ${copy.store.products}: ${label}`}
      className={cn(
        "group/end flex h-full min-h-48 flex-col items-start justify-center rounded-xl border border-border/60 bg-card/40 px-4 transition-colors hover:border-foreground/30 hover:bg-card focus-visible:-outline-offset-2",
        FOCUS_RING,
      )}
    >
      <span className="text-xs text-muted-foreground">Catálogo completo</span>
      <span className="mt-1.5 font-sans text-lg font-semibold tabular-nums text-foreground">
        {total} {copy.store.products}
      </span>
      <span className="mt-3 flex items-center gap-1.5 text-xs font-medium text-accent">
        Ver tienda
        <ArrowRight aria-hidden strokeWidth={1.5} className="h-3.5 w-3.5" />
      </span>
    </Link>
  )
}

export interface ProductRailProps {
  items: Product[]
  /** Accessible name. Defaults to the title. */
  label?: string
  title?: string
  titleHref?: string
  eyebrow?: string
  id?: string
  /**
   * Where the whole list lives. Enables the header link, the cap of `limit`
   * tiles and the closing "Ver los N productos" cell.
   */
  seeAllHref?: string
  /** Header link text. Defaults to "Ver todo". */
  seeAllLabel?: string
  /** Products behind `seeAllHref` when `items` is only part of them. */
  total?: number
  limit?: number
  /**
   * auto  consistent finite-width tiles; scroll only when space requires it
   * grid  every product in a grid, no scroll (the "see everything" view)
   */
  layout?: "auto" | "grid"
  /** Show each tile's store line. */
  showStore?: boolean
  headingLevel?: 2 | 3
  className?: string
}

/**
 * A rail of products. Renders nothing when there is nothing to show.
 *
 * A rail never hides products it cannot lead to: the cap and the closing cell
 * apply only when `seeAllHref` says where the full list is.
 */
export function ProductRail({
  items,
  label,
  title,
  titleHref,
  eyebrow,
  id,
  seeAllHref,
  seeAllLabel,
  total,
  limit = RAIL_LIMIT,
  layout = "auto",
  showStore = true,
  headingLevel,
  className,
}: ProductRailProps) {
  if (items.length === 0) return null

  const name = label ?? title ?? copy.store.rail.available
  // Space under the header; a rail without one starts flush. The track
  // brings 4px of its own (room for focus rings), so it asks for less.
  const lead = title ? "mt-5" : undefined
  const trackLead = title ? "mt-4" : undefined
  const shell = {
    title,
    titleHref,
    eyebrow,
    id,
    headingLevel,
    className,
    linkHref: seeAllHref,
    linkLabel: seeAllLabel ?? copy.store.seeAll,
  }

  if (layout === "grid") {
    return (
      <Rail {...shell}>
        <ul
          role="list"
          style={{ "--catalog-count": Math.min(items.length, 6) } as CSSProperties}
          className={cn(
            "catalog-grid pb-5",
            lead,
          )}
        >
          {items.map((product, index) => (
            <li key={product.id}>
              <ProductTile
                product={product}
                size="grid"
                eager={index < EAGER_TILES}
                showStore={showStore}
              />
            </li>
          ))}
        </ul>
      </Rail>
    )
  }

  const tiles = seeAllHref ? items.slice(0, Math.max(1, limit)) : items
  const hasMore = Boolean(seeAllHref && Math.max(total ?? items.length, items.length) > tiles.length)
  const cells = tiles.length + (hasMore ? 1 : 0)

  return (
    <Rail {...shell} cells={cells}>
      <RailTrack label={name} className={trackLead}>
        {tiles.map((product, index) => (
          <RailCell key={product.id}>
            <ProductTile
              product={product}
              size="rail"
              eager={index < EAGER_TILES}
              showStore={showStore}
            />
          </RailCell>
        ))}
        {hasMore && seeAllHref && (
          <RailCell>
            <RailEnd
              href={seeAllHref}
              total={Math.max(total ?? items.length, items.length)}
              label={name}
            />
          </RailCell>
        )}
      </RailTrack>
    </Rail>
  )
}
