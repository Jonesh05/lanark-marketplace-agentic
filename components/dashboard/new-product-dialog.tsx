"use client"

import { useMemo, useRef, useState, useTransition } from "react"
import { toast } from "sonner"
import { Plus, Upload } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { createProduct } from "@/app/actions/products"
import {
  computePromotionalPrice,
  MAX_SHOPKEEPER_DISCOUNT_PCT,
  MIN_DISPLAY_DISCOUNT_PCT,
} from "@/domain/value-objects/promotional-pricing"
import { formatPrice } from "@/lib/format"

function generateIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID()
  }
  return `manual-${Date.now().toString(36)}-${Math.random().toString(36).slice(2).padEnd(8, "0")}`
}

export function NewProductDialog() {
  const [open, setOpen] = useState(false)
  const [pending, startTransition] = useTransition()
  const [idempotencyKey, setIdempotencyKey] = useState<string>(generateIdempotencyKey)
  const [imageUrl, setImageUrl] = useState("")
  const [uploadingPhoto, setUploadingPhoto] = useState(false)
  const [priceText, setPriceText] = useState("")
  const [discountText, setDiscountText] = useState("")
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const promoPreview = useMemo(() => {
    const cleanPrice = Number(priceText.replace(/[.\s$,]/g, ""))
    const pct = Number(discountText.trim())
    if (!Number.isFinite(cleanPrice) || cleanPrice < 50 || !Number.isInteger(pct) || pct < MIN_DISPLAY_DISCOUNT_PCT || pct > MAX_SHOPKEEPER_DISCOUNT_PCT) {
      return null
    }
    try {
      return computePromotionalPrice({
        basePriceCents: Math.round(cleanPrice * 100),
        discountPercent: pct,
        currency: "COP",
      })
    } catch {
      return null
    }
  }, [priceText, discountText])

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen && !open) {
      setIdempotencyKey(generateIdempotencyKey())
    }
    if (!nextOpen) {
      setImageUrl("")
      setPriceText("")
      setDiscountText("")
    }
    setOpen(nextOpen)
  }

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
      toast.success("Fotografía lista.")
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
        <Button className="h-11 gap-2">
          <Plus className="h-4 w-4" />
          Nuevo producto
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="font-serif text-2xl">Publicar un producto</DialogTitle>
          <DialogDescription>
            Define precio normal, existencias y opcionalmente un porcentaje de descuento controlado por tu comercio.
          </DialogDescription>
        </DialogHeader>
        <form
          action={(fd) => {
            startTransition(async () => {
              const res = await createProduct(fd)
              if (!res.ok) toast.error(res.error)
              else {
                toast.success("Tu producto está publicado.")
                setOpen(false)
                setImageUrl("")
                setPriceText("")
                setDiscountText("")
                setIdempotencyKey(generateIdempotencyKey())
              }
            })
          }}
          className="flex flex-col gap-4"
        >
          <input type="hidden" name="idempotency_key" value={idempotencyKey} />

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="new-title" className="text-sm text-muted-foreground">Nombre del producto</Label>
            <Input id="new-title" name="title" required maxLength={120} />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="new-category" className="text-sm text-muted-foreground">Categoría</Label>
              <Input id="new-category" name="category" placeholder="Despensa, Bebidas, Tecnología…" maxLength={80} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="new-subcategory" className="text-sm text-muted-foreground">Subcategoría (opcional)</Label>
              <Input id="new-subcategory" name="subcategory" placeholder="Ej. Aceites, Café, Cables…" maxLength={80} />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="new-season" className="text-sm text-muted-foreground">Temporada (opcional)</Label>
              <Input id="new-season" name="season_tag" placeholder="Ej. Navidad, Escolar, Liquidación…" maxLength={60} />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="new-sku" className="text-sm text-muted-foreground">SKU / Código (opcional)</Label>
              <Input id="new-sku" name="sku" placeholder="Ej. ARROZ-500G" maxLength={40} className="font-mono" />
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="new-description" className="text-sm text-muted-foreground">Descripción</Label>
            <Textarea id="new-description" name="description" rows={2} maxLength={800} />
          </div>

          <div className="flex flex-col gap-2">
            <Label htmlFor="new-image_url" className="text-sm text-muted-foreground">Fotografía del producto</Label>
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
                id="new-image_url"
                name="image_url"
                type="url"
                value={imageUrl}
                onChange={(e) => setImageUrl(e.target.value)}
                placeholder="O pega un enlace https://…"
              />
            </div>
            {imageUrl && (
              <div className="flex items-center gap-3 rounded-md border border-border/70 bg-muted/20 p-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={imageUrl} alt="" className="h-12 w-12 rounded object-cover" />
                <span className="truncate text-xs text-muted-foreground">Vista previa lista</span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="new-price" className="text-sm text-muted-foreground">Precio normal (COP)</Label>
              <Input
                id="new-price"
                name="price"
                inputMode="decimal"
                placeholder="120000"
                value={priceText}
                onChange={(e) => setPriceText(e.target.value)}
                required
                className="font-mono"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="new-stock" className="text-sm text-muted-foreground">Unidades disponibles</Label>
              <Input
                id="new-stock"
                name="stock"
                type="number"
                min={0}
                defaultValue={1}
                required
                className="font-mono"
              />
            </div>
          </div>

          <div className="rounded-lg border border-border/70 bg-card/40 p-3.5">
            <p className="text-xs font-medium text-foreground">Descuento promocional (opcional)</p>
            <div className="mt-2.5 grid grid-cols-2 gap-3">
              <div className="flex flex-col gap-1">
                <Label htmlFor="new-discount" className="text-xs text-muted-foreground">Porcentaje (%)</Label>
                <Input
                  id="new-discount"
                  name="discount_percentage"
                  type="number"
                  min={0}
                  max={MAX_SHOPKEEPER_DISCOUNT_PCT}
                  step={1}
                  placeholder="0 o 5–70"
                  value={discountText}
                  onChange={(e) => setDiscountText(e.target.value)}
                  className="font-mono"
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor="new-promo-ends" className="text-xs text-muted-foreground">Válido hasta</Label>
                <Input id="new-promo-ends" name="promo_ends_at" type="date" className="font-mono" />
              </div>
            </div>
            {promoPreview?.compareAtPriceCents && promoPreview.discountPercentage && (
              <div className="mt-3 flex flex-wrap items-baseline gap-2 border-t border-border/50 pt-2.5 text-sm tabular-nums">
                <span className="font-semibold text-foreground">
                  {formatPrice(promoPreview.priceCents, "COP")}
                </span>
                <span className="text-xs text-muted-foreground line-through">
                  {formatPrice(promoPreview.compareAtPriceCents, "COP")}
                </span>
                <span className="rounded bg-foreground px-1.5 py-0.5 font-mono text-[11px] font-semibold text-background">
                  -{promoPreview.discountPercentage}%
                </span>
              </div>
            )}
          </div>

          <Button type="submit" disabled={pending || uploadingPhoto} className="h-11">
            {pending ? "Publicando…" : "Publicar producto"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
