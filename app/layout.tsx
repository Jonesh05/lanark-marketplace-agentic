import type { Metadata, Viewport } from "next"
import { Analytics } from "@vercel/analytics/next"
import { Toaster } from "sonner"

import { ThemeProvider } from "@/components/providers/theme-provider"
import { FavoritesProvider } from "@/components/favorites/favorites-provider"
import { PwaInstallBanner } from "@/components/pwa-install-banner"
import { MobileBottomNav } from "@/components/mobile-bottom-nav"
import "./globals.css"

// Safe local/system font fallback configuration to guarantee offline sandbox build resilience
const geistSans = {
  variable: "font-sans",
}
const geistMono = {
  variable: "font-mono",
}
const instrumentSerif = {
  variable: "font-serif",
}

export const metadata: Metadata = {
  title: "LANARK — Marketplace & Comercio Directo",
  description:
    "Descubre comercios verificados, compra o negocia precios en tiempo real y recibe tu pedido con pago protegido.",
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "LANARK",
  },
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/lanark-logo.png", type: "image/png" },
    ],
    shortcut: "/lanark-logo.png",
    apple: "/lanark-logo.png",
  },
}

export const viewport: Viewport = {
  themeColor: "#09090b",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
}

export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${geistSans.variable} ${geistMono.variable} ${instrumentSerif.variable} bg-background dark`}
    >
      <body className="pb-20 font-sans antialiased md:pb-0">
        <ThemeProvider
          attribute="class"
          defaultTheme="dark"
          enableSystem={false}
          forcedTheme="dark"
          disableTransitionOnChange
        >
          <FavoritesProvider>{children}</FavoritesProvider>
          <PwaInstallBanner />
          <MobileBottomNav />
          <Toaster theme="dark" position="bottom-right" />
        </ThemeProvider>
        {process.env.NODE_ENV === "production" && <Analytics />}
      </body>
    </html>
  )
}
