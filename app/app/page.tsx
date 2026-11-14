import { createClient } from "@/lib/supabase/server"
import { SiteHeader } from "@/components/site-header"
import { Surface } from "@/components/surface"
import { Shield, Zap } from "lucide-react"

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

      {/* High-FOMO Agentic Commerce Ticker Bar */}
      <div className="flex items-center justify-between border-b border-border/40 bg-card/40 px-4 py-1 font-mono text-[10px] text-muted-foreground backdrop-blur-sm">
        <div className="flex items-center gap-3">
          <span className="flex items-center gap-1.5 text-accent">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
            </span>
            <span className="font-semibold uppercase tracking-wider">Celo 42220 Pulse</span>
          </span>
          <span className="hidden sm:inline">·</span>
          <span className="hidden items-center gap-1 text-foreground sm:inline-flex">
            <Shield className="h-3 w-3 text-accent" />
            LanarkEscrow + PEF Truth
          </span>
          <span className="hidden md:inline">·</span>
          <span className="hidden items-center gap-1 md:inline-flex">
            <Zap className="h-3 w-3 text-amber-400" />
            Banda 82%–100% Protegida
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span className="hidden text-muted-foreground lg:inline">
            Zero-PII Vault AES-256-GCM ✓
          </span>
          <span className="rounded bg-accent/10 px-1.5 py-0.5 text-[9px] uppercase font-bold text-accent">
            {isGuest
              ? "Modo Invitado · Exploración"
              : role === "shopkeeper"
                ? "Modo Vendedor"
                : "Modo Comprador"}
          </span>
        </div>
      </div>

      <div className="flex-1 overflow-hidden">
        <Surface role={role} isGuest={isGuest} />
      </div>
    </div>
  )
}
