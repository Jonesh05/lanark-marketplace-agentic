import Link from "next/link"
import { createClient } from "@/lib/supabase/server"
import { Button } from "@/components/ui/button"
import { signOut } from "@/app/actions/auth"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { shortAddress } from "@/lib/format"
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
    <header className="sticky top-0 z-40 border-b border-border/60 bg-background/80 backdrop-blur-md supports-[backdrop-filter]:bg-background/60">
      <div className="mx-auto flex h-14 max-w-6xl items-center gap-6 px-4">
        {/* Official LANARK Monogram & Wordmark */}
        <Link
          href={role === "shopkeeper" ? "/dashboard" : "/"}
          className="group flex items-center gap-2.5"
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

        <nav className="hidden items-center gap-5 text-xs text-muted-foreground sm:flex">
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
                Marketplace
              </Link>
              {user && (
                <>
                  <Link
                    href="/app"
                    className="transition-colors hover:text-foreground"
                  >
                    Chat
                  </Link>
                  <Link
                    href="/dashboard"
                    className="transition-colors hover:text-foreground"
                  >
                    Dashboard
                  </Link>
                </>
              )}
            </>
          )}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          {!user ? (
            <div className="flex items-center gap-2">
              <Button asChild size="sm" className="h-8">
                <Link href="/auth/login">Ingresar</Link>
              </Button>
            </div>
          ) : (
            <>
              {role !== "shopkeeper" && (
                <HeaderCartLink
                  initialCount={cartCount}
                  label={copy.cart.navLabel}
                />
              )}
              <AgentPulse />
              <WalletPill address={primaryAddress} />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button className="flex items-center gap-2 rounded-full border border-border/60 px-2 py-1 text-[11px] hover:bg-accent/10">
                    <Avatar className="h-6 w-6">
                      <AvatarFallback className="bg-accent text-[10px] text-accent-foreground">
                        {(displayName ?? "U").slice(0, 2).toUpperCase()}
                      </AvatarFallback>
                    </Avatar>
                    <span className="hidden font-mono sm:inline">
                      {primaryAddress
                        ? shortAddress(primaryAddress)
                        : (displayName ?? "")}
                    </span>
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[9px] uppercase tracking-wide text-muted-foreground">
                      {role}
                    </span>
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuLabel className="font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
                    {primaryAddress ? shortAddress(primaryAddress) : "Sesión Activa"}
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem asChild>
                    <Link href="/app">Chat</Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/dashboard">
                      {role === "shopkeeper" ? "Mi tienda" : "Dashboard"}
                    </Link>
                  </DropdownMenuItem>
                  {role !== "shopkeeper" ? (
                    <>
                      <DropdownMenuItem asChild>
                        <Link href="/cart">{copy.cart.navLabel}</Link>
                      </DropdownMenuItem>
                      <DropdownMenuItem asChild>
                        <Link href="/favorites">{copy.favorites.navLabel}</Link>
                      </DropdownMenuItem>
                    </>
                  ) : (
                    <DropdownMenuItem asChild>
                      <Link href="/profile/seller">Configuración de Tienda</Link>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem asChild>
                    <Link href="/wallet">Wallet</Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href="/profile">Profile</Link>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <form action={signOut}>
                    <DropdownMenuItem asChild>
                      <button type="submit" className="w-full text-left">
                        Cerrar sesión
                      </button>
                    </DropdownMenuItem>
                  </form>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )}
        </div>
      </div>
    </header>
  )
}
