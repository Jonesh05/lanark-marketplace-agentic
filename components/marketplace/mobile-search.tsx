"use client"

import * as React from "react"
import { BackIcon, SearchIcon } from "@/components/brand/icons"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { useDialogBack } from "@/components/location/use-dialog-back"
import type { DiscoveryFilter } from "./discovery"

export function MobileSearch({ filter }: { filter: DiscoveryFilter }) {
  const [open, setOpen] = React.useState(false)
  const inputRef = React.useRef<HTMLInputElement>(null)
  useDialogBack(open, () => setOpen(false))
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button type="button" aria-label="Abrir búsqueda" className="flex size-11 shrink-0 items-center justify-center rounded-full border border-border text-foreground hover:border-accent focus-visible:outline-2 focus-visible:outline-accent sm:hidden">
          <SearchIcon className="size-5" />
        </button>
      </DialogTrigger>
      <DialogContent showCloseButton={false} onOpenAutoFocus={(event) => { event.preventDefault(); inputRef.current?.focus() }} className="top-[8svh] translate-y-0 gap-5 rounded-2xl border-border bg-background p-5">
        <div className="flex items-center gap-3">
          <DialogClose asChild><button type="button" aria-label="Volver al catálogo" className="flex size-11 shrink-0 items-center justify-center rounded-full border border-border hover:border-accent focus-visible:outline-2 focus-visible:outline-accent"><BackIcon className="size-5" /></button></DialogClose>
          <DialogHeader className="text-left">
            <DialogTitle className="font-serif text-3xl font-normal">¿Qué buscas?</DialogTitle>
            <DialogDescription>Busca un producto en el catálogo.</DialogDescription>
          </DialogHeader>
        </div>
        <form action="/" method="GET" role="search" className="space-y-4">
          {filter.category && <input type="hidden" name="category" value={filter.category} />}
          {filter.store && <input type="hidden" name="store" value={filter.store} />}
          <label className="sr-only" htmlFor="mobile-product-search">Buscar productos</label>
          <input ref={inputRef} id="mobile-product-search" type="search" name="q" defaultValue={filter.q ?? ""} maxLength={160} placeholder="Nombre del producto" className="min-h-12 w-full min-w-0 rounded-xl border border-border bg-card px-3 text-base placeholder:text-muted-foreground focus:outline-2 focus:outline-accent" />
          <button type="submit" className="min-h-12 w-full rounded-xl bg-accent px-4 text-sm font-medium text-accent-foreground">Buscar</button>
        </form>
      </DialogContent>
    </Dialog>
  )
}
