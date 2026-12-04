"use client"

import * as React from "react"
import { ChevronDownIcon, LocationIcon, CloseIcon } from "@/components/brand/icons"
import {
  Dialog, DialogClose, DialogContent, DialogDescription,
  DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog"
import { regionCountryName, type RequestRegion } from "@/lib/geo"
import { MunicipalityCombobox } from "./municipality-combobox"
import { municipalityRegion } from "./municipality-search"
import { useDialogBack } from "./use-dialog-back"

type StoreCity = { city?: string | null; country?: string | null }

export function BrowseLocationPicker({
  region, automaticRegion, stores, onChange,
}: {
  region: RequestRegion
  automaticRegion: RequestRegion
  stores: StoreCity[]
  onChange: (region: RequestRegion) => void
}) {
  const [open, setOpen] = React.useState(false)
  const [country, setCountry] = React.useState(region.country)
  const [city, setCity] = React.useState("")
  const [error, setError] = React.useState("")
  const inputRef = React.useRef<HTMLInputElement>(null)
  useDialogBack(open, () => setOpen(false))
  const countryCodes = Array.from(new Set([
    "CO", region.country, automaticRegion.country,
    ...stores.map((store) => store.country),
  ].filter((code): code is string => Boolean(code && /^[A-Z]{2}$/.test(code)))))
  const place = region.isDefaultFallback ? regionCountryName(region.country) : region.city
  const fullPlace = region.departmentName ? `${place}, ${region.departmentName}` : place

  function commit(choice: RequestRegion) {
    onChange(choice)
    setOpen(false)
  }

  function chooseCity(event: React.FormEvent) {
    event.preventDefault()
    const cleaned = city.trim().replace(/\s+/g, " ")
    if (cleaned.length < 2 || cleaned.length > 120 || /[\u0000-\u001f\u007f]/.test(cleaned)) {
      setError("Escribe el nombre de una ciudad.")
      return
    }
    commit({ city: cleaned, country, label: `${cleaned}, ${country}`, source: "manual", confidence: "chosen", isDefaultFallback: false })
  }

  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (next) {
        setCountry(region.country)
        setCity("")
        setError("")
      }
      setOpen(next)
    }}>
      <DialogTrigger asChild>
        <button type="button" aria-label={`Explorar en ${fullPlace}. Cambiar ubicación`} title={fullPlace} className="flex min-h-11 w-full min-w-0 items-center gap-3 rounded-lg pr-3 text-left focus-visible:outline-2 focus-visible:outline-accent">
          <LocationIcon className="size-[18px] shrink-0 text-accent" />
          <span className="min-w-0 flex-1 sm:flex-none">
            <span className="block text-xs leading-4 text-muted-foreground">Explorar en</span>
            <span className="block truncate text-sm font-medium leading-5 text-foreground sm:text-base">{place}</span>
          </span>
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </DialogTrigger>
      <DialogContent showCloseButton={false} onOpenAutoFocus={(event) => { event.preventDefault(); inputRef.current?.focus() }} className="top-[8svh] max-h-[84svh] translate-y-0 gap-5 overflow-y-auto rounded-2xl border-border bg-background p-5 sm:top-1/2 sm:max-h-[90svh] sm:-translate-y-1/2 sm:p-6">
        <DialogHeader className="pr-10 text-left">
          <DialogTitle className="font-serif text-[1.75rem] font-normal leading-tight">¿Dónde quieres explorar?</DialogTitle>
          <DialogDescription className="leading-relaxed">Elige tu ciudad o municipio para ordenar las tiendas.</DialogDescription>
        </DialogHeader>
        <DialogClose asChild>
          <button type="button" aria-label="Cerrar ubicación" className="absolute right-2 top-2 flex size-11 items-center justify-center rounded-full hover:bg-muted focus-visible:outline-2 focus-visible:outline-accent">
            <CloseIcon className="size-5" />
          </button>
        </DialogClose>
        {countryCodes.length === 1 ? (
          <p className="text-sm font-medium text-muted-foreground">{regionCountryName(countryCodes[0])}</p>
        ) : (
          <div className="relative">
            <label htmlFor="browse-country" className="sr-only">País</label>
            <select id="browse-country" value={country} onChange={(event) => { setCountry(event.target.value); setError(""); setCity("") }} className="min-h-11 w-full appearance-none rounded-lg border border-border bg-card py-2 pl-3 pr-12 text-sm focus:outline-2 focus:outline-accent">
              {countryCodes.map((code) => <option key={code} value={code}>{regionCountryName(code)}</option>)}
            </select>
            <ChevronDownIcon className="pointer-events-none absolute right-3 top-3.5 size-4 text-muted-foreground" />
          </div>
        )}
        {country === "CO" ? (
          <MunicipalityCombobox inputRef={inputRef} selectedCode={region.municipalityCode} onSelect={(municipality) => commit(municipalityRegion(municipality))} />
        ) : (
          <form onSubmit={chooseCity} className="space-y-3">
            <label htmlFor="browse-city" className="block text-sm font-medium">Ciudad</label>
            <input ref={inputRef} id="browse-city" value={city} onChange={(event) => setCity(event.target.value)} maxLength={120} autoComplete="off" placeholder="Escribe una ciudad" aria-invalid={Boolean(error)} className="min-h-12 w-full rounded-xl border border-border bg-card px-3 text-base focus:outline-2 focus:outline-accent" />
            {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
            <button type="submit" className="min-h-11 w-full rounded-lg bg-accent px-4 text-sm font-medium text-accent-foreground">Explorar esta ciudad</button>
          </form>
        )}
        {region.source === "manual" && <button type="button" onClick={() => commit(automaticRegion)} className="min-h-11 border-t border-border pt-3 text-left text-sm text-muted-foreground underline underline-offset-4">Restablecer ubicación</button>}
      </DialogContent>
    </Dialog>
  )
}
