export default function ProductLoading() {
  return (
    <main aria-busy="true" className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
      <p role="status" className="mb-6 text-sm text-muted-foreground">Cargando producto y disponibilidad…</p>
      <div aria-hidden className="grid gap-8 motion-safe:animate-pulse lg:grid-cols-2">
        <div className="aspect-[4/3] rounded-xl bg-secondary" />
        <div><div className="h-10 w-4/5 bg-secondary" /><div className="mt-6 h-9 w-1/3 bg-secondary" /><div className="mt-10 h-12 w-full rounded-lg bg-secondary" /></div>
      </div>
    </main>
  )
}
