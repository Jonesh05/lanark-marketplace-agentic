export default function StoreLoading() {
  return (
    <main aria-busy="true" aria-label="Cargando tienda" className="mx-auto max-w-7xl px-4 py-10 sm:px-6">
      <p role="status" className="mb-6 text-sm text-muted-foreground">Cargando la tienda y sus productos…</p>
      <div aria-hidden className="motion-safe:animate-pulse">
        <div className="mb-10 flex gap-5"><div className="h-20 w-20 rounded-xl bg-secondary" /><div className="flex-1"><div className="h-9 w-2/3 bg-secondary" /><div className="mt-4 h-4 w-1/2 bg-secondary" /></div></div>
        <div className="mx-auto grid max-w-2xl grid-cols-2 gap-3 sm:gap-6">{[0, 1].map((key) => <div key={key} className="min-w-0"><div className="aspect-[4/3] rounded-lg bg-secondary" /><div className="mt-4 h-6 w-1/3 bg-secondary" /></div>)}</div>
      </div>
    </main>
  )
}
