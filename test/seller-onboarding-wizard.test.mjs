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

  it("uses a single responsive dialog with four linear steps", () => {
    const source = read(wizardPath)
    const fields = read("components/seller/onboarding/form-fields.tsx")

    assert.match(source, /<Dialog open=\{open\} onOpenChange=\{handleOpenChange\}>/)
    assert.match(source, /100dvh/)
    assert.match(source, /safe-area-inset-top/)
    assert.match(source, /safe-area-inset-bottom/)
    assert.match(source, /STEP_META\[1\]\.title/)
    assert.match(source, /STEP_META\[2\]\.title/)
    assert.match(source, /STEP_META\[3\]\.title/)
    assert.match(source, /STEP_META\[4\]\.title/)
    assert.doesNotMatch(source, /Paso \{step\} de 6|step === 5|step === 6/)
    assert.doesNotMatch(source, /CreationWave|font-mono|uppercase/)
    assert.doesNotMatch(fields, /rounded-md border|focus-visible:ring-2|rounded-none/)
    assert.match(fields, /rounded-xl border border-border\/60/)
  })

  it("wires canonical Simple KYC, DIAN DV, private RUT upload, Split payout, Mandate, and optional Celo", () => {
    const kycFields = read("components/seller/onboarding/kyc-fields.tsx")

    assert.match(kycFields, /personType/)
    assert.match(kycFields, /Persona natural/)
    assert.match(kycFields, /Persona jurídica/)
    assert.match(kycFields, /computeDianVerificationDigit/)
    assert.match(kycFields, /\/api\/merchant\/kyc\/documents/)
    assert.match(kycFields, /Nequi/)
    assert.match(kycFields, /Daviplata/)
    assert.match(kycFields, /Otro banco/)
    assert.match(kycFields, /doesSplitHolderMatchKyc/)
    assert.match(kycFields, /acceptMandateContract/)
    assert.match(kycFields, /Agregar billetera Celo USDm/)
    assert.match(kycFields, /aria-expanded=\{celoOpen\}/)
  })

  it("supports directional slides, touch swipe, store-scoped categories, $50 COP rounding, and Step 4 action plan", () => {
    const source = read(wizardPath)

    assert.match(source, /onboarding-slide-forward/)
    assert.match(source, /onboarding-slide-backward/)
    assert.match(source, /onTouchStart=\{handleTouchStart\}/)
    assert.match(source, /onTouchEnd=\{handleTouchEnd\}/)
    assert.match(source, /getStoreCategoriesForRubro/)
    assert.match(source, /roundUpCopToStep/)
    assert.match(source, /result\.agentActionPlan/)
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
    assert.match(hint, /size=\{50\}/)
    assert.match(hint, /size=\{92\}/)
    assert.match(css, /@keyframes bitzee-orbit-arrive/)
    assert.match(css, /@keyframes bitzee-check-draw/)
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

  it("keeps price input in whole COP pesos and KYC PII out of storage", () => {
    const wizard = read(wizardPath)
    const sellerFiles = [
      wizard,
      read("components/seller/onboarding/form-fields.tsx"),
      read("components/seller/onboarding/kyc-fields.tsx"),
    ].join("\n")

    assert.match(wizard, /priceCop: event\.target\.value\.replace\(\/\\D\/g, ""\)/)
    assert.match(wizard, /sessionStorage\.setItem\(IDEMPOTENCY_STORAGE_KEY/)
    assert.doesNotMatch(sellerFiles, /localStorage|JSON\.stringify\(kyc\)/)
  })
})
