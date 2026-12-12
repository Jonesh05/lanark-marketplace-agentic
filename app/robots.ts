import type { MetadataRoute } from "next"

const SITE_URL = "https://www.lanarklabs.tech"

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      disallow: [
        "/api/",
        "/auth/",
        "/cart",
        "/dashboard",
        "/favorites",
        "/payments/",
        "/profile",
        "/wallet",
      ],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  }
}
