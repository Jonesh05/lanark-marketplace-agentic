"use client"

import { useState, useTransition } from "react"
import { toast } from "sonner"
import { Plus } from "lucide-react"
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

  function handleOpenChange(nextOpen: boolean) {
    if (nextOpen && !open) {
      setIdempotencyKey(generateIdempotencyKey())
    }
    setOpen(nextOpen)
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogTrigger asChild>
        <Button className="h-11 gap-2">
          <Plus className="h-4 w-4" />
          Nuevo producto
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="font-serif text-2xl">Publicar un producto</DialogTitle>
          <DialogDescription>
            Revisa el precio y las unidades. Al publicar, el producto será visible para compradores.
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
                setIdempotencyKey(generateIdempotencyKey())
              }
            })
          }}
          className="flex flex-col gap-4"
        >
          <input type="hidden" name="idempotency_key" value={idempotencyKey} />
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="title" className="text-sm text-muted-foreground">Nombre del producto</Label>
            <Input id="title" name="title" required maxLength={120} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="description" className="text-sm text-muted-foreground">Descripción</Label>
            <Textarea id="description" name="description" rows={3} maxLength={800} />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="image_url" className="text-sm text-muted-foreground">Enlace a la fotografía</Label>
            <Input id="image_url" name="image_url" type="url" placeholder="https://…" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="price" className="text-sm text-muted-foreground">Precio en pesos (COP)</Label>
              <Input
                id="price"
                name="price"
                inputMode="decimal"
                placeholder="120000"
                required
                className="font-mono"
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="stock" className="text-sm text-muted-foreground">Unidades disponibles</Label>
              <Input
                id="stock"
                name="stock"
                type="number"
                min={0}
                defaultValue={1}
                required
                className="font-mono"
              />
            </div>
          </div>
          <Button type="submit" disabled={pending} className="h-11">
            {pending ? "Publicando…" : "Publicar producto"}
          </Button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
