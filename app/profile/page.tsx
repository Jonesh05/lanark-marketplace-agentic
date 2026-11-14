import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { SiteHeader } from "@/components/site-header"
import { ProfileSettings } from "@/components/profile/profile-settings"
import type { Profile, Store } from "@/lib/types"

import Link from "next/link"
import { Button } from "@/components/ui/button"

export const dynamic = "force-dynamic"

export default async function ProfilePage() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/auth/login?next=/profile")

  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", user.id)
    .single()

  if (!profile) redirect("/auth/login")

  const profileData = profile as Profile

  // Fetch audit log + the shopkeeper's storefront (renameable brand identity).
  const [{ data: auditLog }, { data: store }] = await Promise.all([
    supabase
      .from("audit_log")
      .select("*")
      .eq("actor_id", user.id)
      .order("created_at", { ascending: false })
      .limit(20),
    profileData.role === "shopkeeper"
      ? supabase.from("stores").select("*").eq("owner_id", user.id).maybeSingle()
      : Promise.resolve({ data: null }),
  ])

  return (
    <div className="min-h-svh">
      <SiteHeader />
      {profileData.role !== "shopkeeper" && (
        <div className="mx-auto max-w-3xl px-4 pt-8">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/60 bg-card/40 p-4">
            <div className="flex items-center gap-2.5">
              <span className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">Acciones de Cliente:</span>
              <span className="font-mono text-xs text-foreground font-semibold">Compras & Pedidos</span>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button asChild size="sm" variant="outline">
                <Link href="/dashboard">Historial de Pedidos</Link>
              </Button>
              <Button asChild size="sm" variant="outline">
                <Link href="/cart">Carrito</Link>
              </Button>
              <Button asChild size="sm" variant="outline">
                <Link href="/favorites">Favoritos</Link>
              </Button>
              <Button asChild size="sm" variant="outline">
                <Link href="/wallet">Billetera</Link>
              </Button>
            </div>
          </div>
        </div>
      )}
      <ProfileSettings
        profile={profileData}
        store={(store ?? null) as Store | null}
        auditLog={auditLog ?? []}
      />
    </div>
  )
}
