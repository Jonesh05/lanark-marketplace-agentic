import type { Metadata, Viewport } from "next"
import { Geist, Geist_Mono, Instrument_Serif } from "next/font/google"
import { Analytics } from "@vercel/analytics/next"
import { Toaster } from "sonner"

import { ThemeProvider } from "@/components/providers/theme-provider"
import { FavoritesProvider } from "@/components/favorites/favorites-provider"
import "./globals.css"

const geistSans = Geist({
  subsets: ["latin"],
  variable: "--font-geist-sans",
})
const geistMono = Geist_Mono({
  subsets: ["latin"],
  variable: "--font-geist-mono",
})
const instrumentSerif = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  variable: "--font-instrument-serif",
})

export const metadata: Metadata = {
  title: "LANARK — Agentic Commerce on Celo",
  description:
    "The trustless execution layer for agentic commerce. Autonomous AI agents coordinate negotiation, payment authorization, and verifiable on-chain settlement on Celo.",
  other: {
    "talentapp:project_verification":
      "72c706244496b25b512415e71abdc1b898ce593a41fc7b548c647b37127f242ae655d270ee26dbb84cd6dca43e9be965280070b46677150b91ab389d7e8aaa69",
  },
  applicationName: "LANARK",
  metadataBase: new URL("https://lanark-marketplace-agentic.vercel.app"),
  authors: [
    {
      name: "Jhonny Pimiento",
    },
  ],
  creator: "Jhonny Pimiento",
    publisher: "LANARK",
  openGraph: {
    title: "LANARK — Agentic Commerce on Celo",
    description:
      "The execution layer for agentic commerce powered by autonomous AI agents and verifiable on-chain settlement.",
    url: "https://lanark-marketplace-agentic.vercel.app",
    siteName: "LANARK",
    locale: "en_US",
    type: "website",
    images: [
      {
        url: "/opengraph-image.png",
        width: 1200,
        height: 630,
        alt: "LANARK",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    images: ["/opengraph-image.png"],
    title: "LANARK",
    description:
      "The execution layer for agentic commerce.",
  },
  keywords: [
  "Agentic Commerce",
  "Marketplace",
  "Celo",
  "AI Agents",
  "On-chain Settlement",
  "Web3",
  "x402",
  "Autonomous Commerce",
  ]
}

export const viewport: Viewport = {
  themeColor: "#111418",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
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
      <body className="font-sans antialiased">
        <ThemeProvider
          attribute="class"
          defaultTheme="dark"
          enableSystem={false}
          forcedTheme="dark"
          disableTransitionOnChange
        >
          <FavoritesProvider>{children}</FavoritesProvider>
          <Toaster theme="dark" position="bottom-right" />
        </ThemeProvider>
        {process.env.NODE_ENV === "production" && <Analytics />}
      </body>
    </html>
  )
}
