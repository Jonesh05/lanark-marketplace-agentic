import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"

const root = process.cwd()
const read = (path) => readFileSync(join(root, path), "utf8")

describe("Seller onboarding modal", () => {
  const wizardPath = "components/seller/seller-onboarding-wizard.tsx"
  const pagePath = "app/profile/seller/page.tsx"
  const authPath = "components/auth/wallet-sign-in.tsx"

  it("uses one onboarding action and no alternate KYC flow", () => {
    const source = read(wizardPath)
    assert.match(source, /export function SellerOnboardingWizard\(/)
    assert.doesNotMatch(source, /export function PendingStoreSimpleKycCard\(/)
    assert.match(source, /completeSellerOnboardingAction\(/)
    assert.doesNotMatch(source, /completeExistingStoreSimpleKycAction\(/)
    assert.match(source, /SellerCanonicalOnboardingPayloadSchema\.safeParse\(payload\)/)
    assert.match(source, /listing:\s*hasExistingProducts/)
  })

  it("uses a single responsive dialog with streamlined 2-step input and completion flow", () => {
    const source = read(wizardPath)
    const fields = read("components/seller/onboarding/form-fields.tsx")

    assert.match(source, /<Dialog open=\{open\} onOpenChange=\{handleOpenChange\}>/)
    assert.match(source, /100dvh/)
    assert.match(source, /safe-area-inset-top/)
    assert.match(source, /safe-area-inset-bottom/)
    assert.match(source, /STEP_META\[1\]\.title/)
    assert.match(source, /STEP_META\[2\]\.title/)
    assert.match(source, /mode:\s*"defer"/)
    assert.doesNotMatch(source, /Paso \{step\} de 6|step === 5|step === 6/)
    assert.doesNotMatch(source, /CreationWave|font-mono|uppercase|ArrowRight|ArrowLeft/)
    assert.doesNotMatch(fields, /rounded-md border|focus-visible:ring-2|rounded-none|peer sr-only/)
    assert.match(fields, /rounded-xl border border-border\/60/)
    assert.match(fields, /role="checkbox"/)
  })

  it("wires canonical Simple KYC, DIAN DV, private RUT upload, Split payout, readable Mandate/Ley 1581, and optional Celo without jargon", () => {
    const kycFields = read("components/seller/onboarding/kyc-fields.tsx")

    assert.match(kycFields, /personType/)
    assert.match(kycFields, /Persona natural/)
    assert.match(kycFields, /Persona jurídica/)
    assert.match(kycFields, /computeDianVerificationDigit/)
    assert.match(kycFields, /\/api\/merchant\/kyc\/documents/)
    assert.match(kycFields, /RUT cargado/)
    assert.match(kycFields, /Nequi/)
    assert.match(kycFields, /Daviplata/)
    assert.match(kycFields, /Otro banco/)
    assert.match(kycFields, /doesSplitHolderMatchKyc/)
    assert.match(kycFields, /acceptMandateContract/)
    assert.match(kycFields, /Leer contrato/)
    assert.match(kycFields, /Leer política/)
    assert.match(kycFields, /Pagos digitales en Celo/)
    assert.match(kycFields, /aria-expanded=\{celoOpen\}/)
    assert.match(kycFields, /aria-describedby=\{rutDescribedBy\}/)
    assert.match(kycFields, /aria-describedby=\{payoutEntityDescribedBy\}/)
    assert.match(kycFields, /className="font-mono text-base"/)
    assert.doesNotMatch(kycFields, /bg-emerald-500\/10|bg-amber-500\/10|bg-destructive\/10|bg-accent\/10/)
  })

  it("omits the verbose transparent economics wall of text on step 2", () => {
    const source = read(wizardPath)

    assert.doesNotMatch(source, /TRANSPARENT_ECONOMICS_ROWS/)
    assert.doesNotMatch(source, /LANARK_TRANSPARENT_ECONOMICS/)
    assert.doesNotMatch(source, /Modelo económico transparente/)
  })

  it("supports directional slides, touch swipe, and completion action plan without tinted clutter", () => {
    const source = read(wizardPath)

    assert.match(source, /onboarding-slide-forward/)
    assert.match(source, /onboarding-slide-backward/)
    assert.match(source, /onTouchStart=\{handleTouchStart\}/)
    assert.match(source, /onTouchEnd=\{handleTouchEnd\}/)
    assert.match(source, /result\.agentActionPlan/)
    assert.doesNotMatch(source, /bg-emerald-500\/10|bg-amber-500\/10|bg-destructive\/10|bg-accent\/10/)
  })

  it("gives Bitzee a visible mechanical companion and result assembly", () => {
    const source = read(wizardPath)
    const hint = read("components/seller/onboarding/bitzee-hint.tsx")
    const css = read("app/globals.css")

    assert.match(source, /<BitzeeHint/)
    assert.match(source, /<BitzeeResult/)
    assert.doesNotMatch(source, /LanarkBitzeeGuide/)
    assert.match(hint, /aria-live="polite"/)
    assert.match(hint, /showTip/)
    assert.match(hint, /bitzee-core__orbit/)
    assert.match(hint, /bitzee-core__layer--reticle/)
    assert.match(hint, /bitzee-core__progress-head/)
    assert.match(hint, /bitzee-core__echo/)
    assert.match(hint, /size=\{50\}/)
    assert.match(hint, /size=\{92\}/)
    assert.match(css, /cubic-bezier\(0\.22, 1, 0\.36, 1\)/)
    assert.match(css, /@keyframes bitzee-echo-ring/)
    assert.match(css, /@keyframes bitzee-orbit-arrive/)
    assert.match(css, /@keyframes bitzee-check-draw/)
    assert.match(css, /prefers-reduced-motion: reduce/)
    assert.doesNotMatch(hint, /aria-expanded|Consejos|animate-pulse|setInterval/)
  })

  it("auto-opens after shopkeeper login and keeps explicit next paths safe", () => {
    const source = read(authPath)
    assert.match(source, /"\/profile\/seller\?onboarding=1"/)
    assert.match(source, /function resolvePostLoginDestination\(/)
    assert.match(source, /!nextPath\.startsWith\("\/\/"\)/)
    assert.match(source, /withSellerOnboarding\(safeNext\)/)
  })

  it("uses the same shell for new and existing stores", () => {
    const source = read(pagePath)
    const wizardMatches = source.match(/<SellerOnboardingWizard/g) ?? []

    assert.equal(wizardMatches.length, 1)
    assert.doesNotMatch(source, /<PendingStoreSimpleKycCard/)
    assert.match(source, /existingProducts=\{catalogProducts\}/)
    assert.match(source, /currentKycStatus=\{kycStatus\}/)
    assert.match(source, /storeId=\{store\?\.id \?\? undefined\}/)
    assert.match(source, /const flowComplete = Boolean\(\s*store &&\s*\(kycVerified \|\|/)
  })

  it("keeps KYC PII out of browser storage while preserving session idempotency key", () => {
    const wizard = read(wizardPath)
    const sellerFiles = [
      wizard,
      read("components/seller/onboarding/form-fields.tsx"),
      read("components/seller/onboarding/kyc-fields.tsx"),
    ].join("\n")

    assert.match(wizard, /sessionStorage\.setItem\(IDEMPOTENCY_STORAGE_KEY/)
    assert.doesNotMatch(sellerFiles, /localStorage|JSON\.stringify\(kyc\)/)
  })
})
