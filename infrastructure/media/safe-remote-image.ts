import { lookup } from "node:dns/promises"
import { isIP } from "node:net"

const MAX_IMAGE_BYTES = 5 * 1024 * 1024 // 5 MB
const FETCH_TIMEOUT_MS = 6_000
const MAX_REDIRECTS = 2
const LOW_RESOLUTION_THRESHOLD_PX = 300

export type SafeImageFormat = "png" | "jpeg" | "webp"

export interface OptimizedRemoteImage {
  readonly cardWebp: Buffer
  readonly thumbWebp: Buffer
  readonly width: number
  readonly height: number
  readonly lowResolution: boolean
  readonly sourceFormat: SafeImageFormat
}

/**
 * Pure SSRF guard blocking private, loopback, link-local, CGNAT, multicast,
 * unspecified, and IPv4-mapped IPv6 addresses.
 */
export function isBlockedIpAddress(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase()
  if (!ip) return true

  // Unwrap IPv4-mapped IPv6 (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice("::ffff:".length)
    if (isIP(mapped) === 4) {
      return isBlockedIpAddress(mapped)
    }
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped)
    if (hexMatch) {
      const hi = Number.parseInt(hexMatch[1], 16)
      const lo = Number.parseInt(hexMatch[2], 16)
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
      return isBlockedIpAddress(ipv4)
    }
    return true
  }

  const version = isIP(ip)
  if (version === 4) {
    const parts = ip.split(".").map((segment) => Number(segment))
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return true
    }
    const [a, b] = parts
    if (a === 0) return true // 0.0.0.0/8
    if (a === 10) return true // 10.0.0.0/8
    if (a === 127) return true // 127.0.0.0/8
    if (a === 169 && b === 254) return true // 169.254.0.0/16 (AWS/GCP metadata)
    if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12
    if (a === 192 && b === 168) return true // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 CGNAT
    if (a === 198 && (b === 18 || b === 19)) return true // benchmark
    if (a >= 224) return true // multicast / reserved
    return false
  }

  if (version === 6) {
    if (ip === "::" || ip === "::1") return true
    if (ip.startsWith("fc") || ip.startsWith("fd")) return true // fc00::/7 ULA
    if (ip.startsWith("fe8") || ip.startsWith("fe9") || ip.startsWith("fea") || ip.startsWith("feb")) {
      return true // fe80::/10 link-local
    }
    if (ip.startsWith("ff")) return true // multicast
    return false
  }

  return true
}

/**
 * Pure URL validator for Zero-Trust remote image fetches.
 */
export function validateRemoteImageUrl(
  raw: string,
): { ok: true; url: URL } | { ok: false; reason: string } {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 1000) {
    return { ok: false, reason: "invalid_url_length" }
  }
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return { ok: false, reason: "malformed_url" }
  }
  if (url.protocol !== "https:") {
    return { ok: false, reason: "https_required" }
  }
  if (url.username || url.password) {
    return { ok: false, reason: "credentials_forbidden" }
  }
  if (url.port && url.port !== "443") {
    return { ok: false, reason: "non_standard_port_forbidden" }
  }
  const host = url.hostname.toLowerCase()
  if (!host || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) {
    return { ok: false, reason: "internal_host_forbidden" }
  }
  const unbracketed = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host
  if (isIP(unbracketed) !== 0 && isBlockedIpAddress(unbracketed)) {
    return { ok: false, reason: "blocked_ip_literal" }
  }
  return { ok: true, url }
}

/**
 * Strict binary magic-byte inspection: PNG (full 8 bytes), JPEG, WebP.
 * Blocks SVG, HTML, XML, GIF, and disguised payloads.
 */
export function detectSafeImageMagicBytes(bytes: Uint8Array): SafeImageFormat | null {
  if (bytes.length < 12) return null

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "png"
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "jpeg"
  }

  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "webp"
  }

  return null
}

async function assertHostResolvesPublic(hostname: string): Promise<void> {
  const unbracketed =
    hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname
  if (isIP(unbracketed) !== 0) {
    if (isBlockedIpAddress(unbracketed)) {
      throw new Error("blocked_ip_address")
    }
    return
  }

  const records = await lookup(unbracketed, { all: true })
  if (!records || records.length === 0) {
    throw new Error("dns_unresolved")
  }
  for (const record of records) {
    if (isBlockedIpAddress(record.address)) {
      throw new Error("ssrf_blocked_ip")
    }
  }
}

async function readStreamWithCap(res: Response, maxBytes: number): Promise<Uint8Array> {
  const contentLength = Number(res.headers.get("content-length") ?? "0")
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    throw new Error("image_too_large")
  }
  if (!res.body) {
    const ab = await res.arrayBuffer()
    if (ab.byteLength > maxBytes) throw new Error("image_too_large")
    return new Uint8Array(ab)
  }

  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new Error("image_too_large")
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const merged = new Uint8Array(total)
  let offset = 0
  for (const part of chunks) {
    merged.set(part, offset)
    offset += part.byteLength
  }
  return merged
}

/**
 * Fetches an external HTTPS product image under strict Zero-Trust controls,
 * strips EXIF metadata, and produces WebP card (800px) and thumb (240px) assets.
 */
export async function fetchAndOptimizeRemoteImage(rawUrl: string): Promise<OptimizedRemoteImage> {
  let currentRaw = rawUrl
  let response: Response | null = null

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const validated = validateRemoteImageUrl(currentRaw)
    if (!validated.ok) {
      throw new Error(validated.reason)
    }
    await assertHostResolvesPublic(validated.url.hostname)

    const res = await fetch(validated.url.toString(), {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        Accept: "image/webp,image/png,image/jpeg,*/*;q=0.5",
        "User-Agent": "LANARK-CatalogMediaBot/1.0 (+https://lanarklabs.tech)",
      },
    })

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location")
      if (!location || hop === MAX_REDIRECTS) {
        throw new Error("too_many_redirects")
      }
      currentRaw = new URL(location, validated.url).toString()
      continue
    }

    response = res
    break
  }

  if (!response || !response.ok) {
    throw new Error(`remote_http_${response?.status ?? 0}`)
  }

  const bytes = await readStreamWithCap(response, MAX_IMAGE_BYTES)
  const sourceFormat = detectSafeImageMagicBytes(bytes)
  if (!sourceFormat) {
    throw new Error("unsupported_image_magic_bytes")
  }

  const sharpMod = await import("sharp")
  const sharp = sharpMod.default
  const inputBuffer = Buffer.from(bytes)
  const meta = await sharp(inputBuffer).metadata()
  const width = meta.width ?? 0
  const height = meta.height ?? 0
  if (width <= 0 || height <= 0) {
    throw new Error("invalid_image_dimensions")
  }

  const [cardWebp, thumbWebp] = await Promise.all([
    sharp(inputBuffer)
      .rotate()
      .resize({ width: 800, height: 800, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer(),
    sharp(inputBuffer)
      .rotate()
      .resize({ width: 240, height: 240, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 76 })
      .toBuffer(),
  ])

  return {
    cardWebp,
    thumbWebp,
    width,
    height,
    lowResolution: width < LOW_RESOLUTION_THRESHOLD_PX || height < LOW_RESOLUTION_THRESHOLD_PX,
    sourceFormat,
  }
}
