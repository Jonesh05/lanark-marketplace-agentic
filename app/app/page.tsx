import Link from "next/link"
import { createClient } from "@/lib/supabase/server"
import { SiteHeader } from "@/components/site-header"
import { Surface } from "@/components/surface"

export const dynamic = "force-dynamic"

export default async function ChatAppPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const params = await searchParams
  const storeSlug = typeof params.store === "string" ? params.store.trim() : ""
  const storeName = typeof params.storeName === "string" ? params.storeName.trim() : ""
  const initialQuery = typeof params.q === "string" ? params.q.trim() : ""

  let role: "client" | "shopkeeper" = "client"
  let isGuest = true

  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()

    if (user) {
      isGuest = false
      const { data: profile } = await supabase
        .from("profiles")
        .select("role")
        .eq("id", user.id)
        .maybeSingle()
      role = (profile?.role ?? "client") as "client" | "shopkeeper"
    }
  } catch (err) {
    void err
    isGuest = true
  }

  const contextLabel = storeName || storeSlug || initialQuery

  return (
    <div className="flex h-svh flex-col overflow-hidden bg-background">
      <SiteHeader />

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border/60 px-4 py-2.5 text-xs text-muted-foreground">
        <div className="flex flex-wrap items-center gap-2">
          <p>
            {role === "shopkeeper"
              ? "Tu inventario y tus pedidos, en una conversación."
              : "Encuentra productos y compara precios con tu asistente."}
          </p>
          {contextLabel && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary px-2.5 py-0.5 text-foreground">
              <span>Contexto: {contextLabel}</span>
              {storeSlug && (
                <Link
                  href={`/store/${encodeURIComponent(storeSlug)}`}
                  className="text-accent underline underline-offset-2"
                >
                  Volver a tienda
                </Link>
              )}
            </span>
          )}
        </div>
        <span className="text-accent">
          {isGuest ? "Explorando como visitante" : role === "shopkeeper" ? "Mi comercio" : "Mis compras"}
        </span>
      </div>

      <div className="flex-1 overflow-hidden">
        <Surface role={role} isGuest={isGuest} />
      </div>
    </div>
  )
}
