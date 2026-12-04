import Link from "next/link"
import type { Product } from "@/lib/types"

/** Compatibility surface only. Historical offers are retained, not reopened. */
export function OfferForm({ product }: { product: Product }) {
  return (
    <div className="border-t border-border py-5">
      <p className="text-base text-muted-foreground">Las negociaciones ya no están disponibles. Puedes comprar al precio publicado desde el carrito.</p>
      <Link href={`/marketplace/${product.id}`} className="mt-3 inline-flex min-h-11 items-center text-sm text-accent underline underline-offset-4">Ver producto y disponibilidad</Link>
    </div>
  )
}
