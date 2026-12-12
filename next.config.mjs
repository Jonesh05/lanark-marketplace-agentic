import { withSentryConfig } from "@sentry/nextjs"
import { buildSecurityHeaders } from "./lib/security/http-hardening.mjs"

const IS_PROD = process.env.NODE_ENV === "production"

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  images: {
    // Disable built-in image optimization in development to avoid
    // server-side fetch/validation errors for third-party CDNs like
    // custom Cloudinary hostnames. In production this remains enabled.
    unoptimized: !IS_PROD,
    remotePatterns: [
      { protocol: "https", hostname: "lh3.googleusercontent.com" },
      { protocol: "https", hostname: "images.unsplash.com" },
      { protocol: "https", hostname: "blobs.vusercontent.net" },
      { protocol: "https", hostname: "*.supabase.co" },
      // Cloudinary hosts used by product images
      { protocol: "https", hostname: "res.cloudinary.com" },
      { protocol: "https", hostname: "images.cloudinary.com" },
      { protocol: "https", hostname: "collection.cloudinary.com" },
    ],
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: buildSecurityHeaders({ isProduction: IS_PROD }),
      },
    ]
  },

  serverExternalPackages: ["pino", "pino-pretty", "lokijs", "encoding"],
  experimental: {
    // Next.js 16.x Turbopack persistent dev cache can restore a partial
    // route table on warm restarts (leaving only "/" and 404ing all other
    // routes and dynamic chunks). Disable FS cache in dev.
    turbopackFileSystemCacheForDev: false,
  },
  turbopack: {
    resolveAlias: {
      // wagmi/core does an optional `import('accounts')`; stub it so the
      // bundler doesn't fail on a non-existent module. Path is project-relative.
      accounts: "./lib/shims/accounts.ts",
    },
  },
}

// withSentryConfig wraps the Next config to enable server instrumentation and
// source-map upload on `next build`. Direct ingest avoids tunneling client
// telemetry through Vercel serverless functions.
export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG ?? "greenchain",
  project: process.env.SENTRY_PROJECT ?? "lanark-marketplace",
  // Source-map upload token. Read from .env (gitignored); only used at build.
  authToken: process.env.SENTRY_AUTH_TOKEN,
  // Upload a wider set of client source files for better stack traces.
  widenClientFileUpload: true,
  // Suppress plugin output outside CI.
  silent: !process.env.CI,
})
