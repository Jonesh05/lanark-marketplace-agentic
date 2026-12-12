"use client"

import { type ReactNode, useState, useEffect, useRef } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { createAppKit } from "@reown/appkit/react"
import { cookieToInitialState, WagmiProvider, type Config } from "wagmi"

import { wagmiAdapter, projectId, networks } from "@/lib/reown/config"
import { MiniPayAutoConnect } from "./minipay-autoconnect"

const queryClient = new QueryClient()

const metadata = {
  name: "LANARK",
  description: "Compra y vende con pagos seguros en Colombia",
  url: typeof window !== "undefined" ? window.location.origin : "https://www.lanarklabs.tech",
  icons: [],
}

// Track if AppKit has been initialized (module-level singleton)
let appKitInitialized = false

function initializeAppKit() {
  if (appKitInitialized || !projectId) return
  
  try {
    createAppKit({
      adapters: [wagmiAdapter],
      projectId,
      networks,
      defaultNetwork: networks[0],
      metadata,
      features: {
        analytics: false,
        email: true,
        socials: ["google"],
        emailShowWallets: false,
      },
      themeMode: "dark",
    })
    appKitInitialized = true
    // expose a window flag so client components can detect initialization
    if (typeof window !== "undefined") {
      ;(window as unknown as { __reownAppKitInitialized?: boolean }).__reownAppKitInitialized = true
    }
  } catch (e) {
    // AppKit may throw if already initialized
    if (!(e instanceof Error && e.message.includes("already"))) {
      console.error("[ReownProvider] AppKit init error:", e)
    }
    appKitInitialized = true
    if (typeof window !== "undefined") {
      ;(window as unknown as { __reownAppKitInitialized?: boolean }).__reownAppKitInitialized = true
    }
  }
}

export function ReownProvider({
  children,
  cookies,
}: {
  children: ReactNode
  cookies: string | null
}) {
  const [ready, setReady] = useState(false)
  const initRef = useRef(false)

  // Initialize AppKit once on mount (client-side only)
  useEffect(() => {
    if (initRef.current) return
    initRef.current = true
    initializeAppKit()
    setReady(true)
  }, [])

  // Hydrate wagmi store from cookies so the connection survives navigation
  const initialState = cookieToInitialState(
    wagmiAdapter.wagmiConfig as Config,
    cookies,
  )

  // Render children only once AppKit is initialized to ensure useAppKit
  // can be used safely in descendants. The WalletShell wrapper ensures
  // this provider is present only for routes that need wagmi/AppKit.
  return (
    <WagmiProvider
      config={wagmiAdapter.wagmiConfig as Config}
      initialState={initialState}
    >
      <QueryClientProvider client={queryClient}>
        {!ready ? (
          <div className="flex min-h-svh items-center justify-center">
            <span className="font-mono text-[11px] uppercase tracking-widest text-muted-foreground animate-pulse">
              Cargando acceso…
            </span>
          </div>
        ) : (
          <>
            <MiniPayAutoConnect />
            {children}
          </>
        )}
      </QueryClientProvider>
    </WagmiProvider>
  )
}
