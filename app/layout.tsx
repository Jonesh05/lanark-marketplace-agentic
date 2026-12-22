import type { Metadata, Viewport } from "next"
import { Analytics } from "@vercel/analytics/next"
import { GeistMono } from "geist/font/mono"
import { GeistSans } from "geist/font/sans"
import { Toaster } from "sonner"

import { ThemeProvider } from "@/components/providers/theme-provider"
import { FavoritesProvider } from "@/components/favorites/favorites-provider"
import { CartProvider } from "@/components/cart/cart-provider"
import { PwaInstallBanner } from "@/components/pwa-install-banner"
import { MobileBottomNav } from "@/components/mobile-bottom-nav"
// Brand typefaces, all bundled from local package files (no network at build or runtime).
// - Geist Sans / Geist Mono: `geist` (next/font/local). Their `.variable` classes on <html>
//   define --font-geist-sans / --font-geist-mono.
// - Instrument Serif 400 normal + italic (latin + latin-ext, split by unicode-range):
//   @fontsource CSS, which declares @font-face for the family "Instrument Serif".
// app/globals.css maps these onto the font-sans / font-mono / font-serif tokens.
import "@fontsource/instrument-serif/400.css"
import "@fontsource/instrument-serif/400-italic.css"
import "./globals.css"

export const metadata: Metadata = {
  metadataBase: new URL("https://www.lanarklabs.tech"),
  title: "LANARK — Marketplace & Comercio Directo",
  description:
    "Explora productos de comercios independientes, compara precios publicados y organiza tus compras con el asistente de LANARK.",
  alternates: {
    canonical: "/",
  },
  openGraph: {
    type: "website",
    locale: "es_CO",
    url: "https://www.lanarklabs.tech",
    siteName: "LANARK",
    title: "LANARK — Marketplace & Comercio Directo",
    description:
      "Explora productos de comercios independientes, compara precios publicados y organiza tus compras con el asistente de LANARK.",
  },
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
      lang="es-CO"
      suppressHydrationWarning
      className={`${GeistSans.variable} ${GeistMono.variable} bg-background dark`}
    >
      <body suppressHydrationWarning className="pb-20 font-sans antialiased md:pb-0">
        <ThemeProvider
          attribute="class"
          defaultTheme="dark"
          enableSystem={false}
          forcedTheme="dark"
          disableTransitionOnChange
        >
          <FavoritesProvider>
            <CartProvider>
              {children}
              <PwaInstallBanner />
              <MobileBottomNav />
            </CartProvider>
          </FavoritesProvider>
          <Toaster theme="dark" position="bottom-right" />
        </ThemeProvider>
        {process.env.NODE_ENV === "production" && <Analytics />}
      </body>
    </html>
  )
}
