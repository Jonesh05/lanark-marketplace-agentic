import Link from "next/link"
import { StoreBrandLogo } from "@/components/store/store-brand-logo"
import { StoreImage } from "@/components/store/store-image"

export interface StoreFachadaProps {
  name: string
  slug?: string | null
  logoUrl?: string | null
  bannerUrl?: string | null
  rubric?: string | null
  byline?: string | null
  description?: string | null
  productCount?: number
  prepTimeMinutes?: number | null
  cityLabel?: string | null
  /** Derived strictly from real DB flags (celo_rail_status / fiat_split_status). Never fabricated. */
  paymentRailsLabel?: string | null
  verified?: boolean
  backHref: string
  backLabel: string
}

/**
 * Clean, honest merchant storefront identity header.
 * - Zero 1px neon amber pills.
 * - Zero technical jargon ("0 SKUs") and never renders "0 productos".
 * - Never fabricates payment rails or delivery fees: only displays real DB facts.
 * - Sits cleanly above the side-split so the sticky category rail gets 100% of
 *   the viewport height without clipping on 768px laptops.
 */
export function StoreFachada({
  name,
  slug,
  logoUrl,
  bannerUrl,
  rubric,
  byline,
  description,
  productCount,
  prepTimeMinutes,
  cityLabel,
  paymentRailsLabel,
  verified = false,
  backHref,
  backLabel,
}: StoreFachadaProps) {
  const cleanDescription = description?.trim() ?? ""
  const cleanBannerUrl = bannerUrl?.trim() ?? ""
  const cleanSubtitle =
    [rubric?.trim(), cityLabel?.trim()].filter(Boolean).join(" · ") ||
    byline?.trim() ||
    null

  const hasPrep =
    typeof prepTimeMinutes === "number" &&
    Number.isFinite(prepTimeMinutes) &&
    prepTimeMinutes > 0
  const hasProducts = typeof productCount === "number" && productCount > 0
  const cleanPayments = paymentRailsLabel?.trim() || null

  const metrics: Array<{ label: string; value: string }> = []
  if (hasPrep) {
    metrics.push({ label: "Alistamiento", value: `~${Math.round(prepTimeMinutes!)} min` })
  }
  if (hasProducts) {
    metrics.push({
      label: "Productos",
      value: `${productCount} ${productCount === 1 ? "producto" : "productos"}`,
    })
  }
  if (cleanPayments) {
    metrics.push({ label: "Medios de pago", value: cleanPayments })
  }

  const assistantHref = slug
    ? `/app?store=${encodeURIComponent(slug)}&storeName=${encodeURIComponent(name)}`
    : `/app?q=${encodeURIComponent(name)}`

  return (
    <header className="mb-6">
      <div className="mb-3 flex items-center justify-between gap-3">
        <nav
          aria-label="Ruta de navegación"
          className="flex min-h-9 items-center gap-2 text-xs text-muted-foreground"
        >
          <Link
            href={backHref}
            className="inline-flex min-h-9 items-center gap-1 transition-colors hover:text-foreground"
          >
            <span aria-hidden>←</span>
            <span>{backLabel}</span>
          </Link>
          <span aria-hidden>/</span>
          <span className="truncate text-foreground">{name}</span>
        </nav>

        <Link
          href={assistantHref}
          className="inline-flex min-h-9 shrink-0 items-center text-xs text-muted-foreground underline underline-offset-4 transition-colors hover:text-foreground"
        >
          Consultar con el asistente
        </Link>
      </div>

      {cleanBannerUrl.length > 0 && (
        <div className="relative h-24 w-full overflow-hidden rounded-2xl bg-secondary/40 sm:h-32">
          <StoreImage
            src={cleanBannerUrl}
            alt={`Portada de ${name}`}
            fallback={null}
            className="h-full w-full object-cover"
          />
        </div>
      )}

      <div
        className={
          cleanBannerUrl.length > 0
            ? "mt-3 flex flex-col gap-4 px-1 sm:mt-4 sm:flex-row sm:items-start sm:justify-between sm:px-3"
            : "flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between"
        }
      >
        <div className="flex min-w-0 items-start gap-3.5 sm:gap-4">
          <div
            className={
              cleanBannerUrl.length > 0
                ? "relative z-10 -mt-10 shrink-0 rounded-2xl ring-4 ring-background sm:-mt-12"
                : "shrink-0 rounded-2xl ring-2 ring-background"
            }
          >
            <StoreBrandLogo name={name} logoUrl={logoUrl} rubric={rubric} size="md" />
          </div>

          <div className="min-w-0 pt-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate font-sans text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
                {name}
              </h1>
              {verified && (
                <span className="text-xs font-medium text-accent">
                  · Verificado
                </span>
              )}
            </div>
            {cleanSubtitle && (
              <p className="mt-0.5 truncate text-xs text-muted-foreground sm:text-sm">
                {cleanSubtitle}
              </p>
            )}
            {cleanDescription.length > 0 && (
              <p className="mt-1 line-clamp-2 max-w-2xl text-xs leading-relaxed text-muted-foreground">
                {cleanDescription}
              </p>
            )}
          </div>
        </div>

        {metrics.length > 0 && (
          <dl className="flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-border/40 pt-3 sm:shrink-0 sm:border-t-0 sm:pt-0">
            {metrics.map((metric) => (
              <div key={metric.label} className="min-w-0">
                <dt className="text-[11px] text-muted-foreground">{metric.label}</dt>
                <dd className="mt-0.5 text-xs font-medium tabular-nums text-foreground">
                  {metric.value}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </header>
  )
}
