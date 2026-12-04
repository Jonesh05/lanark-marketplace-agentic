import { createClient } from "@/lib/supabase/server"
import { SiteHeader } from "@/components/site-header"
import { Surface } from "@/components/surface"

export const dynamic = "force-dynamic"

export default async function ChatAppPage() {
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

  return (
    <div className="flex h-svh flex-col overflow-hidden bg-background">
      <SiteHeader />

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border px-4 py-3 text-sm text-muted-foreground">
        <p>{role === "shopkeeper" ? "Tu inventario y tus pedidos, en una conversación." : "Encuentra productos y compara precios con tu asistente."}</p>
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
