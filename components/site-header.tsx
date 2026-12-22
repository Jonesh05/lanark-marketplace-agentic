import Link from "next/link"
import { createClient } from "@/lib/supabase/server"
import { Button } from "@/components/ui/button"
import { signOut } from "@/app/actions/auth"
import { SiteHeaderAccountMenu } from "@/components/site-header-account-menu"
import { WalletPill } from "@/components/wallet-pill"
import { AgentPulse } from "@/components/agent-pulse"
import { HeaderCartLink } from "@/components/mobile-bottom-nav"
import copy from "@/lib/copy/en"
import type { User } from "@supabase/supabase-js"
import { LanarkLogo } from "@/components/lanark-logo"

export async function SiteHeader() {
  let displayName: string | null = null
  let role: string | null = null
  let primaryAddress: string | null = null
  let cartCount = 0
  let user: User | null = null

  try {
    const supabase = await createClient()
    const {
      data: { user: authUser },
    } = await supabase.auth.getUser()
    user = authUser

    if (user) {
      const { data: profile } = await supabase
        .from("profiles")
        .select("display_name, role, is_guest, primary_address")
        .eq("id", user.id)
        .maybeSingle()
      displayName = profile?.display_name ?? user.email ?? "User"
      role = profile?.role ?? "client"
      primaryAddress = profile?.primary_address ?? null

      if (role !== "shopkeeper") {
        const { data: openCart } = await supabase
          .from("carts")
          .select("id")
          .eq("user_id", user.id)
          .eq("status", "open")
          .maybeSingle()
        if (openCart?.id) {
          const { data: qtyRows } = await supabase
            .from("cart_items")
            .select("quantity")
            .eq("cart_id", openCart.id)
          cartCount = (qtyRows ?? []).reduce(
            (s, r) => s + (Number((r as { quantity?: number }).quantity) || 0),
            0,
          )
        }
      }
    }
  } catch {
    // If Supabase is unreachable (paused project, DNS failure), degrade gracefully to guest.
    user = null
  }

  return (
    <header className="sticky top-0 z-40 border-b border-border/60 bg-background/95 pt-[env(safe-area-inset-top)] backdrop-blur-md supports-[backdrop-filter]:bg-background/85">
      <div className="mx-auto flex h-14 max-w-[1440px] items-center gap-3 px-4 sm:h-15 sm:gap-6 sm:px-6 lg:px-8">
        {/* Official LANARK Monogram & Wordmark */}
        <Link
          href={role === "shopkeeper" ? "/dashboard" : "/"}
          className="group flex min-h-11 shrink-0 items-center gap-2.5"
        >
          <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-border/80 bg-card p-1 text-[#F5F5F5] transition-transform duration-300 group-hover:scale-105">
            <LanarkLogo size={20} className="text-[#F5F5F5]" />
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="font-serif text-lg font-medium tracking-tight text-foreground">
              LANARK
            </span>
          </div>
        </Link>

        <nav aria-label="Navegación principal" className="hidden items-center gap-5 text-sm text-muted-foreground sm:flex [&_a]:inline-flex [&_a]:min-h-11 [&_a]:items-center">
          {role === "shopkeeper" ? (
            <>
              <Link
                href="/dashboard"
                className="transition-colors hover:text-foreground"
              >
                Mi tienda
              </Link>
              <Link
                href="/profile/seller"
                className="transition-colors hover:text-foreground"
              >
                Configuración de Tienda
              </Link>
              <Link
                href="/app"
                className="transition-colors hover:text-foreground"
              >
                Chat
              </Link>
            </>
          ) : (
            <>
              <Link href="/" className="transition-colors hover:text-foreground">
                Explorar
              </Link>
              <Link href="/app" className="transition-colors hover:text-foreground">
                Agente
              </Link>
              {user && (
                <>
                  <Link
                    href="/dashboard"
                    className="transition-colors hover:text-foreground"
                  >
                    Mis pedidos
                  </Link>
                </>
              )}
            </>
          )}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          {!user ? (
            <div className="flex items-center gap-2">
              <HeaderCartLink initialCount={0} label={copy.cart.navLabel} />
              <Button asChild size="sm" className="min-h-10 px-4">
                <Link href="/auth/login">Ingresar</Link>
              </Button>
            </div>
          ) : (
            <>
              {role !== "shopkeeper" && (
                <>
                  <Link
                    href="/favorites"
                    className="hidden min-h-10 items-center rounded-full px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-secondary/60 hover:text-foreground sm:inline-flex"
                  >
                    {copy.favorites.navLabel}
                  </Link>
                  <HeaderCartLink
                    initialCount={cartCount}
                    label={copy.cart.navLabel}
                  />
                </>
              )}
              {role === "shopkeeper" && (
                <>
                  <AgentPulse />
                  <WalletPill address={primaryAddress} />
                </>
              )}
              <SiteHeaderAccountMenu
                displayName={displayName ?? "User"}
                role={role ?? "client"}
                primaryAddress={primaryAddress}
                cartLabel={copy.cart.navLabel}
                favoritesLabel={copy.favorites.navLabel}
                signOutAction={signOut}
              />
            </>
          )}
        </div>
      </div>
    </header>
  )
}
