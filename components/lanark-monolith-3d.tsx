"use client"

import React, { useState } from "react"
import { LanarkLogo } from "@/components/lanark-logo"

export interface LanarkMonolith3DProps {
  className?: string
  size?: number
  showBadge?: boolean
  showPulse?: boolean
}

/**
 * LanarkMonolith3D
 * Hardware-accelerated CSS 3D perspective monolith.
 * Employs isometric layered depth, specular light sweeps, and
 * translate3d/rotate3d hover micro-interactions with ZERO Three.js or WebGL bloat.
 */
export function LanarkMonolith3D({
  className = "",
  size = 140,
  showBadge = true,
  showPulse = true,
}: LanarkMonolith3DProps) {
  const [rotate, setRotate] = useState({ x: 12, y: -16 })
  const [isHovered, setIsHovered] = useState(false)

  function handleMouseMove(e: React.MouseEvent<HTMLDivElement>) {
    const rect = e.currentTarget.getBoundingClientRect()
    const x = e.clientX - rect.left - rect.width / 2
    const y = e.clientY - rect.top - rect.height / 2
    // Constrain tilt to +/- 18 degrees
    const rotY = (x / (rect.width / 2)) * 18
    const rotX = -(y / (rect.height / 2)) * 18
    setRotate({ x: rotX, y: rotY })
  }

  function handleMouseLeave() {
    setIsHovered(false)
    setRotate({ x: 12, y: -16 }) // Return to default isometric poise
  }

  return (
    <div
      className={`relative inline-flex items-center justify-center select-none [perspective:1000px] ${className}`}
      onMouseMove={handleMouseMove}
      onMouseEnter={() => setIsHovered(true)}
      onMouseLeave={handleMouseLeave}
    >
      {/* Specular Ambient Glow */}
      <div
        aria-hidden
        className="pointer-events-none absolute -inset-8 rounded-full bg-gradient-to-tr from-accent/20 via-white/5 to-accent/10 blur-2xl opacity-40 transition-opacity duration-700 group-hover:opacity-80"
      />

      {/* 3D Extruded Container */}
      <div
        style={{
          transform: `rotateX(${rotate.x}deg) rotateY(${rotate.y}deg) translateZ(0px)`,
          transformStyle: "preserve-3d",
          transition: isHovered ? "transform 0.1s ease-out" : "transform 0.6s cubic-bezier(0.16, 1, 0.3, 1)",
          width: size,
          height: size,
        }}
        className="relative flex items-center justify-center rounded-3xl border border-white/10 bg-[#0A0A0C]/90 p-6 shadow-2xl backdrop-blur-xl"
      >
        {/* Layer -2: Deep Floor Shadow */}
        <div
          aria-hidden
          style={{ transform: "translateZ(-30px)" }}
          className="pointer-events-none absolute inset-2 rounded-2xl bg-black/70 blur-xl"
        />

        {/* Layer -1: Substrate Plate with Chiseled Border */}
        <div
          aria-hidden
          style={{ transform: "translateZ(-10px)" }}
          className="pointer-events-none absolute inset-0 rounded-3xl border border-border/80 bg-gradient-to-b from-card via-[#0F0F13] to-[#0A0A0C]"
        />

        {/* Layer 0: Specular Light Sweep Shimmer */}
        <div
          aria-hidden
          style={{ transform: "translateZ(5px)" }}
          className={`pointer-events-none absolute inset-0 rounded-3xl bg-gradient-to-tr from-transparent via-white/10 to-transparent transition-opacity duration-500 ${
            isHovered ? "opacity-100" : "opacity-0"
          }`}
        />

        {/* Layer 1: Elevated Monogram Symbol */}
        <div
          style={{ transform: "translateZ(26px)" }}
          className="relative text-[#F5F5F5] drop-shadow-[0_10px_20px_rgba(0,0,0,0.85)] filter"
        >
          <LanarkLogo size={Math.round(size * 0.62)} className="text-[#F5F5F5]" />
        </div>

        {/* Layer 2: On-chain Pulse Beacon */}
        {showPulse && (
          <div
            style={{ transform: "translateZ(36px)" }}
            className="absolute top-2.5 right-2.5 flex items-center gap-1"
          >
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-accent opacity-75" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-accent" />
            </span>
          </div>
        )}

        {/* Layer 3: Architectural Footing Pill */}
        {showBadge && (
          <div
            style={{ transform: "translateZ(32px)" }}
            className="absolute -bottom-3 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full border border-border/80 bg-[#0A0A0C]/95 px-2.5 py-0.5 font-mono text-[9px] uppercase tracking-[0.2em] text-accent shadow-lg"
          >
            Celo 42220
          </div>
        )}
      </div>
    </div>
  )
}

export default LanarkMonolith3D
