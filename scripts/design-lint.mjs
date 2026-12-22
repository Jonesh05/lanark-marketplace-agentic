#!/usr/bin/env node
/**
 * LANARK Anti-AI-Slop & Hexagonal Architecture Quality Gate (`npm run lint:design`).
 * Zero external dependencies — runs in CI and pre-deploy verification.
 */
import { readdirSync, readFileSync, statSync } from "node:fs"
import { join, relative } from "node:path"

const ROOT = process.cwd()
const VIOLATIONS = []

function walk(dir, results = []) {
  let entries
  try {
    entries = readdirSync(dir)
  } catch {
    return results
  }
  for (const name of entries) {
    if (name === "node_modules" || name === ".next" || name === "ui") continue
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) {
      walk(full, results)
    } else if (/\.(ts|tsx|css)$/.test(name)) {
      results.push(full)
    }
  }
  return results
}

function addViolation(file, rule, detail) {
  VIOLATIONS.push(`${relative(ROOT, file)} [${rule}]: ${detail}`)
}

// 1. Storefront & Merchant UI Anti-AI-Slop rules
const uiFiles = [
  ...walk(join(ROOT, "app")),
  ...walk(join(ROOT, "components")),
]

const BANNED_UI_PATTERNS = [
  { id: "no-zero-skus", regex: /\b0 SKUs\b/, desc: 'Never render "0 SKUs" in UI' },
  { id: "no-vitrina", regex: /\bTu vitrina\b/i, desc: 'Banned jargon "Tu vitrina" (use "Tu catálogo")' },
  { id: "no-anti-idor-copy", regex: /Anti-IDOR/, desc: "Never expose internal security jargon in UI copy" },
  { id: "no-bps-copy", regex: /\b100 bps\b|\bfeeBps\} bps\b/, desc: "Never expose bps finance jargon in merchant UI" },
  { id: "no-service-role-leak", regex: /SUPABASE_SERVICE_ROLE_KEY/, desc: "Never mention service-role env var in UI" },
  { id: "no-english-product-actions", regex: /Pause listing|Make live|Delete listing/, desc: "Untranslated English string in merchant controls" },
  { id: "no-neon-glow", regex: /shadow-\[0_0_/, desc: "Forbidden neon glow box-shadow (AI Slop)" },
  { id: "no-bracket-glyphs", regex: /\[⎋\]|\[➕\]/, desc: "Forbidden decorative bracket glyphs" },
]

function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "")
}

for (const file of uiFiles) {
  const rel = relative(ROOT, file)
  if (rel.startsWith("app/api/")) continue
  const content = stripComments(readFileSync(file, "utf8"))
  for (const rule of BANNED_UI_PATTERNS) {
    if (rule.regex.test(content)) {
      addViolation(file, rule.id, rule.desc)
    }
  }
  if (rel === "components/product-tile.tsx" && /bg-accent!/.test(content)) {
    addViolation(file, "no-accent-card-override", "ProductTile must not force bg-accent! overrides")
  }
  if (rel === "components/marketplace/marketplace-home.tsx" && /from ["']lucide-react["']/.test(content)) {
    addViolation(file, "home-icon-budget", "marketplace-home.tsx must use @/components/brand/icons, not lucide-react")
  }
}

// 2. Onboarding service-role leak check
const onboardingFile = join(ROOT, "application/seller/complete-onboarding.ts")
try {
  const onboardingSrc = readFileSync(onboardingFile, "utf8")
  if (/SUPABASE_SERVICE_ROLE_KEY/.test(onboardingSrc)) {
    addViolation(onboardingFile, "no-service-role-leak", "Do not leak SUPABASE_SERVICE_ROLE_KEY in merchant warning copy")
  }
} catch {
  // ignore if missing
}

// 3. Hexagonal Architecture Boundary Rules
const domainFiles = walk(join(ROOT, "domain"))
for (const file of domainFiles) {
  const content = readFileSync(file, "utf8")
  if (/from\s+["'](?:@\/app|@\/components|@\/infrastructure|next\/|@supabase\/)/.test(content)) {
    addViolation(file, "hexagonal-domain-purity", "domain/ cannot depend on app/, components/, infrastructure/, next/*, or @supabase/*")
  }
}

const applicationFiles = walk(join(ROOT, "application"))
for (const file of applicationFiles) {
  const content = readFileSync(file, "utf8")
  if (/from\s+["']@\/components\//.test(content)) {
    addViolation(file, "hexagonal-application-purity", "application/ cannot depend on components/")
  }
}

if (VIOLATIONS.length > 0) {
  console.error(`\n[design-lint] FAILED with ${VIOLATIONS.length} violation(s):\n`)
  for (const v of VIOLATIONS) console.error(`  - ${v}`)
  process.exit(1)
}

console.log(`[design-lint] OK — checked ${uiFiles.length} UI files, ${domainFiles.length} domain files, ${applicationFiles.length} application files.`)
