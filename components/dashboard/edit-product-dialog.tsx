"use client"

import { useMemo, useRef, useState, useTransition } from "react"
import { toast } from "sonner"
import { Pencil, Upload } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Switch } from "@/components/ui/switch"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { updateProduct } from "@/app/actions/products"
import {
  computePromotionalPrice,
  MAX_SHOPKEEPER_DISCOUNT_PCT,
  MIN_DISPLAY_DISCOUNT_PCT,
  resolveProductDiscountDisplay,
} from "@/domain/value-objects/promotional-pricing"
import { formatPrice } from "@/lib/format"
import type { Product } from "@/lib/types"

function formatEditablePrice(cents: number, currency: string): string {
  if (currency.toUpperCase() === "COP") {
    return String(Math.round(cents / 100))
  }
  return (cents / 100).toFixed(2)
}

function toDateInputValue(iso: string | null | undefined): string {
  if (!iso) return ""
  const match = /^(\d{4}-\d{2}-\d{2})/.exec(iso)
  return match ? match[1] : ""
}

export function EditProductDialog({ product }: { product: Product }) {
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const currentCurrency = product.currency ?? "COP"
  const activeDiscount = resolveProductDiscountDisplay({
    priceCents: product.price_cents,
    compareAtPriceCents: product.compare_at_price_cents,
    promoEndsAt: product.promo_ends_at,
  })
  const hasAnchorPrice =
    typeof product.compare_at_price_cents === "number" &&
    product.compare_at_price_cents > product.price_cents
  // Preserve the anchor regular price even if a promotion already expired, so
  // editing the product never turns an expired promo price into the base price.
  const initialNormalCents = hasAnchorPrice
    ? (product.compare_at_price_cents as number)
    : product.price_cents

  const [imageUrl, setImageUrl] = useState(product.image_url ?? "")
  const [currency, setCurrency] = useState(currentCurrency)
  const [priceText, setPriceText] = useState(formatEditablePrice(initialNormalCents, currentCurrency))
  const [discountText, setDiscountText] = useState(
    activeDiscount.hasDiscount ? String(activeDiscount.discountPct) : "",
  )

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen && !open) {
      const nextCurrency = product.currency ?? "COP"
      const nextActive = resolveProductDiscountDisplay({
        priceCents: product.price_cents,
        compareAtPriceCents: product.compare_at_price_cents,
        promoEndsAt: product.promo_ends_at,
      })
      const nextAnchor =
        typeof product.compare_at_price_cents === "number" &&
        product.compare_at_price_cents > product.price_cents
          ? product.compare_at_price_cents
          : product.price_cents
      setImageUrl(product.image_url ?? "")
      setCurrency(nextCurrency)
      setPriceText(formatEditablePrice(nextAnchor, nextCurrency))
      setDiscountText(nextActive.hasDiscount ? String(nextActive.discountPct) : "")
    }
    setOpen(nextOpen)
  }

  const promoPreview = useMemo(() => {
    const cleanPrice = currency === "COP"
      ? Number(priceText.replace(/[.\s$,]/g, ""))
      : Number(priceText.replace(/[,\s$]/g, ""))
    const pct = Number(discountText.trim())
    if (!Number.isFinite(cleanPrice) || cleanPrice <= 0 || !Number.isInteger(pct) || pct < MIN_DISPLAY_DISCOUNT_PCT || pct > MAX_SHOPKEEPER_DISCOUNT_PCT) {
      return null
    }
    try {
      return computePromotionalPrice({
        basePriceCents: Math.round(cleanPrice * 100),
        discountPercent: pct,
        currency,
      })
    } catch {
      return null
    }
  }, [priceText, discountText, currency])

  async function handlePhotoUpload(file: File | undefined) {
    if (!file) return
    setUploadingPhoto(true)
    try {
      const fd = new FormData()
      fd.append("kind", "product")
      fd.append("file", file)
      const res = await fetch("/api/store/upload", { method: "POST", body: fd })
      const body = (await res.json().catch(() => null)) as { ok?: boolean; url?: string; error?: string } | null
      if (!res.ok || !body?.ok || !body.url) {
        toast.error(body?.error ?? "No pudimos subir la fotografía.")
        return
      }
      setImageUrl(body.url)
      toast.success("Fotografía actualizada.")
    } catch {
      toast.error("Error de red al subir la fotografía.")
    } finally {
      setUploadingPhoto(false)
      if (fileInputRef.current) fileInputRef.current.value = ""
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <button
          className="flex h-11 w-11 items-center justify-center rounded border border-border/60 bg-card/40 text-muted-foreground transition hover:bg-accent/10 hover:text-accent"
          title="Editar producto"
          aria-label={`Editar ${product.title}`}
        >
          <Pencil className="h-3.5 w-3.5" />
        </button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-serif text-2xl">Editar producto</DialogTitle>
          <DialogDescription>
            Actualiza precio normal, descuento promocional, unidades o fotografía del producto.
          </DialogDescription>
        </DialogHeader>
        <form
          action={(fd) => {
            startTransition(async () => {
              const res = await updateProduct(fd)
              if (!res.ok) toast.error(res.error)
              else {
                toast.success("Producto actualizado.")
                setOpen(false)
              }
            })
          }}
          className="flex flex-col gap-4"
        >
          <input type="hidden" name="id" value={product.id} />
          <input type="hidden" name="active_present" value="1" />

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`edit-title-${product.id}`} className="text-xs text-muted-foreground">
              Nombre del producto
            </Label>
            <Input id={`edit-title-${product.id}`} name="title" defaultValue={product.title} maxLength={120} />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`edit-cat-${product.id}`} className="text-xs text-muted-foreground">
                Categoría
              </Label>
              <Input
                id={`edit-cat-${product.id}`}
                name="category"
                defaultValue={product.category ?? ""}
                maxLength={80}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`edit-sub-${product.id}`} className="text-xs text-muted-foreground">
                Subcategoría
              </Label>
              <Input
                id={`edit-sub-${product.id}`}
                name="subcategory"
                defaultValue={product.subcategory ?? ""}
                maxLength={80}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`edit-season-${product.id}`} className="text-xs text-muted-foreground">
                Temporada
              </Label>
              <Input
                id={`edit-season-${product.id}`}
                name="season_tag"
                defaultValue={product.season_tag ?? ""}
                maxLength={60}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`edit-desc-${product.id}`} className="text-xs text-muted-foreground">
              Descripción
            </Label>
            <Textarea
              id={`edit-desc-${product.id}`}
              name="description"
              rows={2}
              defaultValue={product.description ?? ""}
              maxLength={800}
            />
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor={`edit-img-${product.id}`} className="text-xs text-muted-foreground">
              Fotografía del producto
            </Label>
            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                onChange={(e) => void handlePhotoUpload(e.target.files?.[0])}
              />
              <Button
                type="button"
                variant="outline"
                disabled={uploadingPhoto}
                onClick={() => fileInputRef.current?.click()}
                className="h-10 shrink-0 gap-2 text-xs"
              >
                <Upload className="h-3.5 w-3.5" />
                {uploadingPhoto ? "Subiendo…" : "Subir foto"}
              </Button>
              <Input
                id={`edit-img-${product.id}`}
                name="image_url"
                type="url"
                value={imageUrl}
                onChange={(e) => setImageUrl(e.target.value)}
                placeholder="https://…"
              />
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`edit-price-${product.id}`} className="text-xs text-muted-foreground">
                Precio normal
              </Label>
              <Input
                id={`edit-price-${product.id}`}
                name="price"
                inputMode="decimal"
                value={priceText}
                onChange={(e) => setPriceText(e.target.value)}
                className="font-mono"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`edit-currency-${product.id}`} className="text-xs text-muted-foreground">
                Moneda
              </Label>
              <Select name="currency" value={currency} onValueChange={setCurrency}>
                <SelectTrigger id={`edit-currency-${product.id}`} className="font-mono">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="COP">COP</SelectItem>
                  <SelectItem value="USD">USD</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`edit-stock-${product.id}`} className="text-xs text-muted-foreground">
                Unidades
              </Label>
              <Input
                id={`edit-stock-${product.id}`}
                name="stock"
                type="number"
                min={0}
                defaultValue={product.stock}
                className="font-mono"
              />
            </div>
          </div>

          <div className="rounded-lg border border-border/70 bg-card/40 p-3.5">
            <p className="text-xs font-medium text-foreground">Descuento promocional</p>
            <div className="mt-2.5 grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <Label htmlFor={`edit-discount-${product.id}`} className="text-xs text-muted-foreground">
                  Porcentaje (%)
                </Label>
                <Input
                  id={`edit-discount-${product.id}`}
                  name="discount_percentage"
                  type="number"
                  min={0}
                  max={MAX_SHOPKEEPER_DISCOUNT_PCT}
                  step={1}
                  placeholder="0 para quitar"
                  value={discountText}
                  onChange={(e) => setDiscountText(e.target.value)}
                  className="font-mono"
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor={`edit-promo-ends-${product.id}`} className="text-xs text-muted-foreground">
                  Válido hasta
                </Label>
                <Input
                  id={`edit-promo-ends-${product.id}`}
                  name="promo_ends_at"
                  type="date"
                  defaultValue={toDateInputValue(product.promo_ends_at)}
                  className="font-mono"
                />
              </div>
            </div>
            {promoPreview?.compareAtPriceCents && promoPreview.discountPercentage && (
              <div className="mt-3 flex flex-wrap items-baseline gap-2 border-t border-border/50 pt-2.5 text-sm tabular-nums">
                <span className="font-semibold text-foreground">
                  {formatPrice(promoPreview.priceCents, currency)}
                </span>
                <span className="text-xs text-muted-foreground line-through">
                  {formatPrice(promoPreview.compareAtPriceCents, currency)}
                </span>
                <span className="rounded bg-foreground px-1.5 py-0.5 font-mono text-[11px] font-semibold text-background">
                  -{promoPreview.discountPercentage}%
                </span>
              </div>
            )}
          </div>

          <div className="flex items-center justify-between rounded-lg border border-border/60 bg-card/40 px-4 py-3">
            <div className="flex flex-col gap-0.5">
              <span className="text-sm">Producto publicado</span>
              <span className="text-xs text-muted-foreground">
                Visible para compradores al activar esta opción.
              </span>
            </div>
            <Switch name="active" aria-label="Publicar producto" defaultChecked={product.active} />
          </div>

          <Button type="submit" disabled={pending || uploadingPhoto} className="h-11">
            {pending ? "Guardando…" : "Guardar cambios"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
