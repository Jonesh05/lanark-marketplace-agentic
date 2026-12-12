"use client"

import * as React from "react"
import { cn } from "@/lib/utils"

export type BitzeeHintStep = 1 | 2 | 3

export interface BitzeeHintProps {
  step: BitzeeHintStep
  /** Whether the merchant already has any catalog rows to show. */
  hasCatalog?: boolean
  /** Optional 0–100 completion progress for the current step (drives orbital arc sweep). */
  progress?: number
  /** Changes whenever a key milestone validates (DIAN DV ok, RUT uploaded, product added). */
  pulseKey?: string | number
  /** True when the shopkeeper is fixing a flagged KYC field (`action_required`). */
  actionRequired?: boolean
  /** Number of drafted products on Step 3 (1–3) to light up prism facets. */
  productCount?: number
}

export type BitzeeResultStatus =
  | "verified"
  | "pending_review"
  | "under_review"
  | "action_required"
  | "pending"

export interface BitzeeResultProps {
  status: BitzeeResultStatus
  /** True when store reached live visibility (verified or pending_review precheck approved). */
  isLive?: boolean
}

type BitzeeStage = "seed" | "shield" | "prism" | "beacon"

interface HintCopy {
  phrase: string
  tip: string
}

const PROGRESS_RADIUS = 26
const PROGRESS_CIRCUMFERENCE = 2 * Math.PI * PROGRESS_RADIUS

const HINT_TEXT_MOTION_CLASS =
  "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-[2px] motion-safe:duration-200"

function clampProgress(value: number | undefined, fallback: number): number {
  const numeric = typeof value === "number" && Number.isFinite(value) ? value : fallback
  return Math.max(0, Math.min(100, numeric))
}

function clampProductCount(value: number | undefined, hasCatalog: boolean): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.max(0, Math.min(3, Math.floor(value)))
  }
  return hasCatalog ? 1 : 0
}

function stageForStep(step: BitzeeHintStep): BitzeeStage {
  if (step === 1) return "seed"
  if (step === 2) return "shield"
  return "prism"
}

function hintFor({
  step,
  hasCatalog = false,
  actionRequired = false,
  productCount,
}: BitzeeHintProps): HintCopy {
  if (step === 1) {
    return {
      phrase: "Puedes actualizar estos datos más adelante desde tu panel.",
      tip: "Usa el nombre con el que tus clientes reconocen el negocio.",
    }
  }

  if (step === 2) {
    if (actionRequired) {
      return {
        phrase: "Revisa el campo señalado para completar tu verificación.",
        tip: "Al corregirlo, tu registro vuelve a evaluación automáticamente.",
      }
    }
    return {
      phrase: "Tus datos validan tu identidad y protegen cada cobro.",
      tip: "El documento viaja cifrado y no se guarda en este navegador.",
    }
  }

  if (hasCatalog) {
    return {
      phrase: "Piensa en lo que tus clientes buscan primero.",
      tip: "Un título claro y un inventario al día venden más que una lista larga.",
    }
  }

  const draftedCount = clampProductCount(productCount, false)
  if (draftedCount >= 3) {
    return {
      phrase: "Ya tienes tres productos listos para estrenar tu vitrina.",
      tip: "Puedes sumar más referencias o ajustar precios desde tu panel.",
    }
  }

  if (draftedCount >= 2) {
    return {
      phrase: "Buen ritmo: con tus primeros productos la vitrina ya toma forma.",
      tip: "Usa precios en pesos enteros y el inventario que tienes disponible.",
    }
  }

  return {
    phrase: "Agrega un producto claro y con inventario real para empezar.",
    tip: "Usa un título que una persona reconocería al buscarlo.",
  }
}

interface BitzeeCoreProps {
  size?: number
  stage: BitzeeStage
  progress?: number
  productCount?: number
  actionRequired?: boolean
  className?: string
  burst?: boolean
  alignPulse?: boolean
  success?: boolean
  pending?: boolean
}

function renderStageGeometry(
  stage: BitzeeStage,
  options: {
    progress: number
    productCount: number
    actionRequired: boolean
    success: boolean
  },
): React.JSX.Element {
  if (stage === "beacon" || options.success) {
    return (
      <>
        <circle cx="32" cy="32" r="13.5" strokeWidth="1.25" opacity="0.55" />
        <path
          className="bitzee-core__check"
          d="m23.5 32.5 5.75 5.75 11.75-13.5"
          strokeWidth="2.4"
        />
      </>
    )
  }

  if (stage === "shield") {
    const locked = !options.actionRequired && options.progress >= 65
    return (
      <>
        <polygon
          points="32,20 42.4,26 42.4,38 32,44 21.6,38 21.6,26"
          strokeWidth="1.4"
          opacity={options.actionRequired ? "0.95" : "0.85"}
        />
        <g
          className={cn(
            "bitzee-core__aperture",
            locked && "bitzee-core__aperture--locked",
          )}
        >
          <circle cx="32" cy="32" r="6.2" strokeWidth="1.25" opacity="0.6" />
          {options.actionRequired ? (
            <>
              <line x1="32" y1="28.2" x2="32" y2="32.8" strokeWidth="1.75" />
              <circle cx="32" cy="35.6" r="1" fill="currentColor" stroke="none" />
            </>
          ) : (
            <circle
              cx="32"
              cy="32"
              r={locked ? "2.4" : "1.8"}
              fill="currentColor"
              stroke="none"
            />
          )}
        </g>
      </>
    )
  }

  if (stage === "prism") {
    const count = options.productCount
    return (
      <>
        {/* Top facet (lights on product 1+) */}
        <polygon
          className="bitzee-core__facet"
          points="32,20.5 42,26.2 32,32 22,26.2"
          fill="currentColor"
          stroke="none"
          opacity={count >= 1 ? 0.85 : 0.14}
        />
        {/* Left facet (lights on product 2+) */}
        <polygon
          className="bitzee-core__facet"
          points="22,26.2 32,32 32,43.5 22,37.8"
          fill="currentColor"
          stroke="none"
          opacity={count >= 2 ? 0.52 : 0.08}
        />
        {/* Right facet (lights on product 3) */}
        <polygon
          className="bitzee-core__facet"
          points="42,26.2 32,32 32,43.5 42,37.8"
          fill="currentColor"
          stroke="none"
          opacity={count >= 3 ? 0.34 : 0.06}
        />
        {/* Crisp isometric wireframe */}
        <polygon
          points="32,20.5 42,26.2 42,37.8 32,43.5 22,37.8 22,26.2"
          strokeWidth="1.25"
          opacity="0.88"
        />
        <path
          d="M22 26.2 32 32l10-5.8M32 32v11.5"
          strokeWidth="1.15"
          opacity="0.72"
        />
      </>
    )
  }

  // Stage 1: seed — precision origin node + radial alignment ticks
  return (
    <>
      <polygon
        points="32,21.5 42.5,32 32,42.5 21.5,32"
        strokeWidth="1.2"
        opacity="0.48"
      />
      <circle cx="32" cy="32" r="5.5" strokeWidth="1.45" opacity="0.92" />
      <path
        d="M32 21.5v3.2M32 39.3v3.2M21.5 32h3.2M39.3 32h3.2"
        strokeWidth="1.3"
        opacity="0.85"
      />
      <circle cx="32" cy="32" r="2.1" fill="currentColor" stroke="none" />
    </>
  )
}

/**
 * Bitzee's precision vector HUD core: concentric mechanical orbits around a
 * stage-reactive instrument core. Motion is GPU-only (transform, opacity,
 * stroke-dashoffset) and collapses cleanly under prefers-reduced-motion.
 */
function BitzeeCore({
  size = 50,
  stage,
  progress = 0,
  productCount = 0,
  actionRequired = false,
  className,
  burst = false,
  alignPulse = false,
  success = false,
  pending = false,
}: BitzeeCoreProps): React.JSX.Element {
  const clamped = clampProgress(progress, success ? 100 : 0)
  const progressOffset = PROGRESS_CIRCUMFERENCE * (1 - clamped / 100)

  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 64 64"
      width={size}
      height={size}
      className={cn(
        "bitzee-core shrink-0",
        burst && "bitzee-core--burst",
        alignPulse && "bitzee-core--pulse",
        success && "bitzee-core--success",
        pending && "bitzee-core--pending",
        className,
      )}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {/* Hairline calibration reticle */}
      <g className="bitzee-core__reticle" opacity="0.4">
        <path
          d="M32 1.5v3M32 59.5v3M1.5 32h3M59.5 32h3"
          strokeWidth="1.15"
        />
        <path
          d="M10.8 10.8l1.6 1.6M53.2 10.8l-1.6 1.6M10.8 53.2l1.6-1.6M53.2 53.2l-1.6-1.6"
          strokeWidth="0.9"
          opacity="0.65"
        />
      </g>

      {/* Progress orbital sweep */}
      <circle
        cx="32"
        cy="32"
        r={PROGRESS_RADIUS}
        strokeWidth="1.1"
        opacity="0.16"
      />
      {clamped > 0 && (
        <circle
          className="bitzee-core__progress"
          cx="32"
          cy="32"
          r={PROGRESS_RADIUS}
          strokeWidth="1.6"
          strokeDasharray={PROGRESS_CIRCUMFERENCE}
          strokeDashoffset={progressOffset}
          transform="rotate(-90 32 32)"
          opacity="0.9"
        />
      )}

      {/* Outer mechanical orbit */}
      <g className="bitzee-core__orbit bitzee-core__orbit--outer">
        <circle
          cx="32"
          cy="32"
          r="23.5"
          strokeWidth="0.95"
          strokeDasharray="1.5 5.5"
          opacity="0.52"
        />
        <circle cx="32" cy="8.5" r="1.75" fill="currentColor" stroke="none" />
        <circle
          cx="32"
          cy="55.5"
          r="1.1"
          fill="currentColor"
          stroke="none"
          opacity="0.55"
        />
      </g>

      {/* Inner counter-rotating machined arcs */}
      <g className="bitzee-core__orbit bitzee-core__orbit--inner">
        <path d="M32 13a19 19 0 0 1 19 19" strokeWidth="1.45" />
        <path d="M32 51a19 19 0 0 1-19-19" strokeWidth="1.45" opacity="0.6" />
        <circle cx="51" cy="32" r="1.45" fill="currentColor" stroke="none" />
      </g>

      {/* Stage-reactive instrument core */}
      <g className="bitzee-core__seed">
        {renderStageGeometry(stage, {
          progress: clamped,
          productCount,
          actionRequired,
          success,
        })}
      </g>

      {/* Calibrated center spark (omitted on beacon check, prism vertex, and action-required exclamation) */}
      {!success && stage !== "beacon" && stage !== "prism" && !actionRequired && (
        <circle
          className="bitzee-core__spark"
          cx="32"
          cy="32"
          r="1.4"
          fill="currentColor"
          stroke="none"
        />
      )}
    </svg>
  )
}

export function BitzeeHint(props: BitzeeHintProps): React.JSX.Element {
  const {
    step,
    hasCatalog = false,
    progress,
    pulseKey,
    actionRequired = false,
    productCount,
  } = props

  const [showTip, setShowTip] = React.useState(false)
  const [burst, setBurst] = React.useState(false)
  const [alignPulse, setAlignPulse] = React.useState(false)

  const burstTimer = React.useRef<number | null>(null)
  const pulseTimer = React.useRef<number | null>(null)
  const signal = `${step}:${pulseKey ?? ""}`
  const prevSignal = React.useRef<string>(signal)
  const prevStep = React.useRef<BitzeeHintStep>(step)

  React.useEffect(() => {
    if (prevStep.current !== step) {
      prevStep.current = step
      setShowTip(false)
    }
  }, [step])

  React.useEffect(() => {
    if (prevSignal.current === signal) return
    prevSignal.current = signal
    setAlignPulse(true)
    if (pulseTimer.current !== null) window.clearTimeout(pulseTimer.current)
    pulseTimer.current = window.setTimeout(() => setAlignPulse(false), 460)
  }, [signal])

  React.useEffect(() => {
    return () => {
      if (burstTimer.current !== null) window.clearTimeout(burstTimer.current)
      if (pulseTimer.current !== null) window.clearTimeout(pulseTimer.current)
    }
  }, [])

  const { phrase, tip } = hintFor(props)
  const text = showTip ? tip : phrase
  const stage = stageForStep(step)
  const draftedCount = clampProductCount(productCount, hasCatalog)
  const defaultProgress = step === 1 ? 28 : step === 2 ? 56 : Math.max(30, draftedCount * 33)
  const resolvedProgress = clampProgress(progress, defaultProgress)
  const toneClass =
    step === 2 && actionRequired ? "text-amber-300" : "text-accent"

  function handleTap(): void {
    setShowTip((current) => !current)
    setBurst(true)
    if (burstTimer.current !== null) window.clearTimeout(burstTimer.current)
    burstTimer.current = window.setTimeout(() => setBurst(false), 520)
  }

  return (
    <div className="mt-6">
      <button
        type="button"
        onClick={handleTap}
        aria-label={showTip ? "Bitzee: volver al mensaje" : "Bitzee: ver otro consejo"}
        className="group flex min-h-11 w-full items-center gap-3.5 rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
      >
        <BitzeeCore
          size={50}
          stage={stage}
          progress={resolvedProgress}
          productCount={draftedCount}
          actionRequired={step === 2 && actionRequired}
          burst={burst}
          alignPulse={alignPulse}
          className={toneClass}
        />
        <span
          aria-live="polite"
          aria-atomic="true"
          className="min-w-0 flex-1 text-sm leading-relaxed text-muted-foreground transition-colors group-hover:text-foreground/90"
        >
          <span
            key={`${step}-${showTip ? "tip" : "phrase"}`}
            className={`block ${HINT_TEXT_MOTION_CLASS}`}
          >
            {text}
          </span>
        </span>
      </button>
    </div>
  )
}

export function BitzeeResult({
  status,
  isLive = false,
}: BitzeeResultProps): React.JSX.Element {
  const assembled = status === "verified" || (status === "pending_review" && isLive)
  const isActionRequired = status === "action_required"
  const isReview =
    status === "under_review" || (status === "pending_review" && !isLive)

  const toneClass = assembled
    ? "text-accent"
    : isActionRequired
      ? "text-destructive"
      : isReview
        ? "text-amber-300"
        : "text-muted-foreground"

  const stage: BitzeeStage = assembled
    ? "beacon"
    : isActionRequired || isReview
      ? "shield"
      : "seed"

  const progress = assembled ? 100 : isReview ? 75 : isActionRequired ? 50 : 25

  return (
    <div className={cn("bitzee-result shrink-0", toneClass)}>
      <BitzeeCore
        size={92}
        stage={stage}
        progress={progress}
        actionRequired={isActionRequired}
        success={assembled}
        pending={!assembled}
      />
    </div>
  )
}
