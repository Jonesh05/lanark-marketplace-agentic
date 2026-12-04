"use client"

import * as React from "react"
import { SearchIcon } from "@/components/brand/icons"
import type { MunicipalitySummary } from "@/lib/location/types"
import { parseMunicipalityResults } from "./municipality-search"

export function MunicipalityCombobox({
  onSelect, inputRef, selectedCode,
}: {
  onSelect: (municipality: MunicipalitySummary) => void
  inputRef?: React.Ref<HTMLInputElement>
  selectedCode?: string
}) {
  const id = React.useId()
  const [query, setQuery] = React.useState("")
  const [results, setResults] = React.useState<MunicipalitySummary[]>([])
  const [status, setStatus] = React.useState<"idle" | "loading" | "ready" | "error">("idle")
  const [active, setActive] = React.useState(-1)
  const [retry, setRetry] = React.useState(0)
  const listRef = React.useRef<HTMLUListElement>(null)
  const trimmed = query.trim()

  React.useEffect(() => {
    setResults([])
    setActive(-1)
    if (trimmed.length < 2) {
      setStatus("idle")
      return
    }
    setStatus("loading")
    const controller = new AbortController()
    let cancelled = false
    let timeout: ReturnType<typeof setTimeout> | undefined
    const debounce = setTimeout(async () => {
      timeout = setTimeout(() => controller.abort(), 8000)
      try {
        const response = await fetch(`/api/geo/municipalities?q=${encodeURIComponent(trimmed)}&limit=50`, {
          signal: controller.signal, cache: "no-store",
        })
        if (!response.ok) throw new Error("municipality_search_failed")
        const rows = parseMunicipalityResults(await response.json())
        if (!cancelled) {
          setResults(rows)
          setActive(rows.length ? 0 : -1)
          setStatus("ready")
        }
      } catch {
        if (!cancelled) setStatus("error")
      } finally {
        clearTimeout(timeout)
      }
    }, 200)
    return () => {
      cancelled = true
      clearTimeout(debounce)
      clearTimeout(timeout)
      controller.abort()
    }
  }, [trimmed, retry])

  React.useEffect(() => {
    listRef.current?.children[active]?.scrollIntoView({ block: "nearest" })
  }, [active])

  function handleKeyDown(event: React.KeyboardEvent<HTMLInputElement>) {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault()
      if (!results.length) return
      setActive((index) => event.key === "ArrowDown"
        ? (index + 1) % results.length
        : (index - 1 + results.length) % results.length)
    } else if (event.key === "Enter") {
      event.preventDefault()
      if (status === "ready" && results[active]) onSelect(results[active])
    }
  }

  return (
    <div className="min-w-0">
      <label htmlFor={`${id}-input`} className="mb-2 block text-sm font-medium">Ciudad o municipio</label>
      <div className="flex min-h-12 items-center gap-3 rounded-xl border border-border bg-card px-3 focus-within:border-accent focus-within:ring-1 focus-within:ring-accent">
        <SearchIcon className="size-5 shrink-0 text-muted-foreground" />
        <input ref={inputRef} id={`${id}-input`} role="combobox" aria-autocomplete="list" aria-expanded={trimmed.length >= 2} aria-controls={`${id}-list`} aria-activedescendant={status === "ready" && results[active] ? `${id}-${results[active].code}` : undefined} aria-describedby={`${id}-status`} autoComplete="off" spellCheck={false} maxLength={60} value={query} onChange={(event) => {
          const next = event.target.value
          setQuery(next)
          if (next.trim() !== trimmed) {
            setActive(-1)
            setResults([])
          }
        }} onKeyDown={handleKeyDown} placeholder="Busca por nombre" className="min-h-12 w-0 min-w-0 flex-1 bg-transparent text-base placeholder:text-muted-foreground focus:outline-none" />
      </div>
      <p id={`${id}-status`} role="status" className="py-3 text-sm text-muted-foreground">
        {status === "idle" ? "Escribe al menos dos letras para buscar en Colombia."
          : status === "loading" ? "Buscando municipios…"
            : status === "error" ? "No pudimos cargar los municipios."
              : results.length === 0 ? "No encontramos ese nombre. Prueba otra forma de escribirlo."
                : results.length === 50 ? "Sigue escribiendo para afinar la búsqueda."
                  : `${results.length} ${results.length === 1 ? "municipio encontrado" : "municipios encontrados"}`}
      </p>
      {status === "error" && <button type="button" onClick={() => setRetry((value) => value + 1)} className="min-h-11 rounded-lg border border-border px-4 text-sm hover:border-accent">Volver a intentar</button>}
      <ul ref={listRef} id={`${id}-list`} role="listbox" aria-label="Municipios de Colombia" aria-busy={status === "loading"} className="max-h-[min(40svh,20rem)] overflow-y-auto overscroll-contain">
        {results.map((municipality, index) => (
          <li key={municipality.code} id={`${id}-${municipality.code}`} role="option" aria-selected={active === index} onPointerMove={() => setActive(index)} onMouseDown={(event) => event.preventDefault()} onClick={() => onSelect(municipality)} className={`flex min-h-16 cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 ${active === index ? "bg-accent/10 text-foreground" : "text-foreground hover:bg-muted"}`}>
            <span className="min-w-0"><span className="block text-sm font-medium">{municipality.name}</span><span className="mt-0.5 block text-sm text-muted-foreground">{municipality.departmentName}</span></span>
            {municipality.code === selectedCode && <span className="shrink-0 text-xs text-accent">Elegido</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}
