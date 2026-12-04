"use client"

import Link from "next/link"

export default function StoreError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <main className="mx-auto max-w-3xl px-5 py-16">
      <p className="text-sm text-accent">Tienda no disponible</p>
      <h1 className="mt-3 font-serif text-4xl">No pudimos cargar esta tienda.</h1>
      <p className="mt-4 text-base leading-relaxed text-muted-foreground">No pudimos consultar su catálogo. Esto no significa que no tenga productos. Intenta de nuevo o vuelve al mercado.</p>
      <div className="mt-6 flex flex-wrap gap-4">
        <button type="button" onClick={reset} className="min-h-12 rounded-lg bg-accent px-5 text-base font-medium text-accent-foreground">Intentar de nuevo</button>
        <Link href="/" className="inline-flex min-h-12 items-center px-3 text-sm underline underline-offset-4">Volver al mercado</Link>
      </div>
    </main>
  )
}
