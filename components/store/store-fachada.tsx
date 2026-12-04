import Link from "next/link"
import { StoreBrandLogo } from "@/components/store/store-brand-logo"
import { StoreImage } from "@/components/store/store-image"
import { resolveStoreBrandTheme } from "@/domain/value-objects/store-brand"

export interface StoreFachadaProps {
  name: string
  logoUrl?: string | null
  bannerUrl?: string | null
  rubric?: string | null
  byline?: string | null
  description?: string | null
  facts?: string[]
  backHref: string
  backLabel: string
}

export function StoreFachada({
  name,
  logoUrl,
  bannerUrl,
  rubric,
  byline,
  description,
  facts = [],
  backHref,
  backLabel,
}: StoreFachadaProps) {
  const theme = resolveStoreBrandTheme({ name, rubric, logoUrl })
  const eyebrowLabel = rubric?.trim() || theme.label
  const cleanDescription = description?.trim() ?? ""
  const cleanBannerUrl = bannerUrl?.trim() ?? ""

  return (
    <header className="pb-7 pt-3 sm:pb-9 sm:pt-5">
      <nav
        aria-label="Ruta de navegación"
        className="mb-4 flex min-h-11 items-center gap-3 text-sm text-muted-foreground"
      >
        <Link
          href={backHref}
          className="inline-flex min-h-11 items-center hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent"
        >
          {backLabel}
        </Link>
        <span aria-hidden>/</span>
        <span className="truncate text-foreground">{name}</span>
      </nav>

      <div className="relative overflow-hidden rounded-2xl border border-border/80 bg-card shadow-sm">
        {cleanBannerUrl.length > 0 && (
          <div className="relative h-28 w-full overflow-hidden border-b border-border/60 bg-muted/20 sm:h-40">
            <StoreImage
              src={cleanBannerUrl}
              alt={`Portada de ${name}`}
              fallback={null}
              className="h-full w-full object-cover"
            />
          </div>
        )}

        <div className="flex flex-col gap-5 p-5 sm:flex-row sm:items-start sm:gap-6 sm:p-7">
          <StoreBrandLogo
            name={name}
            logoUrl={logoUrl}
            rubric={rubric}
            size="lg"
          />

          <div className="min-w-0 flex-1">
            <div className="mb-2 flex flex-wrap items-center gap-2">
              <span
                className="inline-flex items-center rounded-md border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider"
                style={{
                  borderColor: `${theme.border}66`,
                  color: theme.primary,
                  backgroundColor: `${theme.bg}`,
                }}
              >
                {eyebrowLabel}
              </span>
            </div>

            <h1 className="max-w-3xl break-words font-serif text-3xl leading-[1.08] tracking-tight sm:text-5xl">
              {name}
            </h1>

            {byline && (
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground sm:text-base">
                {byline}
              </p>
            )}

            {cleanDescription.length > 0 && (
              <p className="mt-3 max-w-2xl whitespace-pre-line text-sm leading-relaxed text-muted-foreground sm:text-base">
                {cleanDescription}
              </p>
            )}

            {facts.length > 0 && (
              <ul className="mt-4 flex flex-wrap gap-2 text-xs text-foreground">
                {facts.map((fact) => (
                  <li
                    key={fact}
                    className="rounded-lg border border-border/70 bg-background/70 px-2.5 py-1 text-muted-foreground"
                  >
                    {fact}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </div>
    </header>
  )
}
