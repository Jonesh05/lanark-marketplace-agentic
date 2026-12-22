"use client"

import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import {
  Bot,
  Home,
  ShoppingCart,
  Store,
  User,
} from "lucide-react"

interface CartUpdatedDetail {
  delta?: number
  totalCount?: number
}

interface ShoppingListItemPayload {
  quantity?: number
}

interface ShoppingListResponsePayload {
  ok?: boolean
  items?: ShoppingListItemPayload[]
}

function isCartCustomEvent(
  event: Event,
): event is CustomEvent<CartUpdatedDetail> {
  return "detail" in event
}

function useLiveCartCount(initialCount = 0, fetchOnMount = false): number {
  const [count, setCount] = useState<number>(initialCount)

  useEffect(() => {
    setCount(initialCount)
  }, [initialCount])

  const fetchCartCount = useCallback(async () => {
    try {
      const res = await fetch("/api/shopping-list", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      })
      if (!res.ok) return
      const data = (await res.json()) as ShoppingListResponsePayload
      if (data.ok && Array.isArray(data.items)) {
        const total = data.items.reduce(
          (sum, item) =>
            sum + (typeof item.quantity === "number" ? item.quantity : 0),
          0,
        )
        setCount(Math.max(0, total))
      }
    } catch (err) {
      if (err instanceof Error) {
        // Unauthenticated or offline; keep current count
      }
    }
  }, [])

  useEffect(() => {
    if (fetchOnMount) {
      void fetchCartCount()
    }
  }, [fetchOnMount, fetchCartCount])

  useEffect(() => {
    const handleCartUpdated = (event: Event) => {
      if (isCartCustomEvent(event) && event.detail) {
        const { delta, totalCount } = event.detail
        if (typeof totalCount === "number") {
          setCount(Math.max(0, totalCount))
          return
        }
        if (typeof delta === "number") {
          setCount((prev) => Math.max(0, prev + delta))
          return
        }
      }
      void fetchCartCount()
    }

    window.addEventListener("lanark:cart-updated", handleCartUpdated)
    return () => {
      window.removeEventListener("lanark:cart-updated", handleCartUpdated)
    }
  }, [fetchCartCount])

  return count
}

export interface HeaderCartLinkProps {
  initialCount: number
  label: string
}

export function HeaderCartLink({ initialCount, label }: HeaderCartLinkProps) {
  const cartCount = useLiveCartCount(initialCount, false)

  return (
    <Link
      href="/cart"
      aria-label={cartCount > 0 ? `${label} (${cartCount})` : label}
      className="relative inline-flex min-h-10 items-center gap-1.5 rounded-full bg-secondary/60 px-3 text-xs font-medium text-foreground transition-colors hover:bg-secondary"
    >
      <ShoppingCart className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">{label}</span>
      {cartCount > 0 && (
        <span className="absolute -right-1.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[9px] font-semibold tabular-nums text-accent-foreground">
          {cartCount}
        </span>
      )}
    </Link>
  )
}

export function MobileBottomNav() {
  const pathname = usePathname()
  const [isMobileViewport, setIsMobileViewport] = useState(false)

  useEffect(() => {
    const mediaQuery = window.matchMedia("(max-width: 767px)")
    const syncViewport = () => {
      setIsMobileViewport(mediaQuery.matches)
    }
    syncViewport()
    mediaQuery.addEventListener("change", syncViewport)
    return () => {
      mediaQuery.removeEventListener("change", syncViewport)
    }
  }, [])

  const shouldFetchCart = isMobileViewport && !pathname.startsWith("/auth")
  const cartCount = useLiveCartCount(0, shouldFetchCart)

  const navItems = [
    {
      label: "Inicio",
      href: "/",
      icon: Home,
      isActive: pathname === "/",
      badge: 0,
    },
    {
      label: "Tiendas",
      href: "/#stores",
      icon: Store,
      isActive: pathname.startsWith("/store"),
      badge: 0,
    },
    {
      label: "Asistente",
      href: "/app",
      icon: Bot,
      isActive: pathname === "/app" || pathname.startsWith("/app/"),
      badge: 0,
    },
    {
      label: "Carrito",
      href: "/cart",
      icon: ShoppingCart,
      isActive: pathname === "/cart" || pathname.startsWith("/cart/"),
      badge: cartCount,
    },
    {
      label: "Mi Cuenta",
      href: "/dashboard",
      icon: User,
      isActive:
        pathname.startsWith("/dashboard") ||
        pathname.startsWith("/profile") ||
        pathname.startsWith("/wallet"),
      badge: 0,
    },
  ]

  return (
    <nav
      aria-label="Navegación móvil principal"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border/70 bg-zinc-950/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md md:hidden"
    >
      <div className="mx-auto grid h-16 max-w-md grid-cols-5 items-center px-1">
        {navItems.map((item) => {
          const Icon = item.icon
          return (
            <Link
              key={item.label}
              href={item.href}
              aria-current={item.isActive ? "page" : undefined}
              className={`relative flex flex-col items-center justify-center gap-1 py-1.5 text-[10px] font-medium transition-colors ${
                item.isActive
                  ? "text-accent"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              <span className="relative inline-flex items-center justify-center">
                <Icon className="h-4 w-4" />
                {item.badge > 0 && (
                  <span className="absolute -right-2.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-accent px-1 text-[9px] font-semibold tabular-nums text-accent-foreground">
                    {item.badge}
                  </span>
                )}
              </span>
              <span className="truncate">{item.label}</span>
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
