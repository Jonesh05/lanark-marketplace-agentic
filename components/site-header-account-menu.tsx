"use client"

import Link from "next/link"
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

export interface SiteHeaderAccountMenuProps {
  displayName: string
  role: string
  primaryAddress: string | null
  cartLabel: string
  favoritesLabel: string
  signOutAction: () => Promise<void>
}

export function SiteHeaderAccountMenu({
  displayName,
  role,
  primaryAddress,
  cartLabel,
  favoritesLabel,
  signOutAction,
}: SiteHeaderAccountMenuProps) {
  const initials = (displayName || "U").slice(0, 2).toUpperCase()
  const triggerLabel = primaryAddress
    ? shortAddress(primaryAddress)
    : displayName

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        id="site-header-account-menu-trigger"
        type="button"
        aria-label="Abrir menú de cuenta"
        className="flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-full border border-border/60 px-2 py-1 text-sm hover:bg-accent/10"
      >
        <Avatar className="h-6 w-6">
          <AvatarFallback className="bg-accent text-[10px] text-accent-foreground">
            {initials}
          </AvatarFallback>
        </Avatar>
        <span className="hidden max-w-32 truncate text-xs font-medium sm:inline">
          {triggerLabel}
        </span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel className="text-xs font-medium text-muted-foreground">
          {primaryAddress ? shortAddress(primaryAddress) : displayName}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild>
          <Link href="/app">Asistente</Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/dashboard">
            {role === "shopkeeper" ? "Mi tienda" : "Mis pedidos"}
          </Link>
        </DropdownMenuItem>
        {role !== "shopkeeper" ? (
          <>
            <DropdownMenuItem asChild>
              <Link href="/cart">{cartLabel}</Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link href="/favorites">{favoritesLabel}</Link>
            </DropdownMenuItem>
          </>
        ) : (
          <DropdownMenuItem asChild>
            <Link href="/profile/seller">Configuración de tienda</Link>
          </DropdownMenuItem>
        )}
        <DropdownMenuItem asChild>
          <Link href="/wallet">Billetera</Link>
        </DropdownMenuItem>
        <DropdownMenuItem asChild>
          <Link href="/profile">Perfil</Link>
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <form action={signOutAction}>
          <DropdownMenuItem asChild>
            <button type="submit" className="w-full text-left">
              Cerrar sesión
            </button>
          </DropdownMenuItem>
        </form>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
