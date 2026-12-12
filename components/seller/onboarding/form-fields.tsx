"use client"

import * as React from "react"
import { Check } from "lucide-react"
import { cn } from "@/lib/utils"

/**
 * Tactile dark-surface field primitives for LANARK seller onboarding.
 *
 * Every control stays at 16px (`text-base`) so mobile Safari never zooms on
 * focus, keeps a 44px+ touch target (`min-h-11`), and uses soft native radii.
 */
export const FIELD_CLASS =
  "min-h-11 w-full rounded-xl border border-border/60 bg-white/[0.03] px-3.5 py-2.5 text-base text-foreground placeholder:text-muted-foreground/60 transition-colors focus-visible:outline-none focus-visible:border-white/35 disabled:cursor-not-allowed disabled:opacity-50"

export const LABEL_CLASS = "text-sm font-medium text-foreground"
export const HINT_CLASS = "text-xs leading-relaxed text-muted-foreground"
export const ERROR_CLASS = "text-xs leading-relaxed text-destructive"
export const ATTENTION_CLASS = "text-xs leading-relaxed text-foreground/80"

export interface FieldProps {
  label: string
  htmlFor: string
  error?: string | null
  hint?: string | null
  attention?: boolean
  attentionNote?: string | null
  labelAccessory?: React.ReactNode
  className?: string
  children: React.ReactNode
}

export function Field({
  label,
  htmlFor,
  error,
  hint,
  attention = false,
  attentionNote,
  labelAccessory,
  className,
  children,
}: FieldProps): React.JSX.Element {
  const hintId = `${htmlFor}-hint`
  const errorId = `${htmlFor}-error`
  const attentionId = `${htmlFor}-attention`
  const resolvedAttention = attention
    ? (attentionNote ?? "Revisa este dato para continuar con la verificación.")
    : null
  const descriptionId = error
    ? errorId
    : resolvedAttention
      ? attentionId
      : hint
        ? hintId
        : undefined
  const child = React.Children.only(children)

  const control = React.isValidElement<{
    "aria-describedby"?: string
  }>(child)
    ? React.cloneElement(child, {
        "aria-describedby":
          [child.props["aria-describedby"], descriptionId]
            .filter(Boolean)
            .join(" ") || undefined,
      })
    : child

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={htmlFor} className={LABEL_CLASS}>
          {label}
        </label>
        {labelAccessory}
      </div>
      {control}
      {error ? (
        <p id={errorId} className={ERROR_CLASS}>
          {error}
        </p>
      ) : resolvedAttention ? (
        <p id={attentionId} className={ATTENTION_CLASS}>
          {resolvedAttention}
        </p>
      ) : hint ? (
        <p id={hintId} className={HINT_CLASS}>
          {hint}
        </p>
      ) : null}
    </div>
  )
}

type TextFieldProps = Omit<React.ComponentProps<"input">, "id"> & {
  id: string
  label: string
  error?: string | null
  hint?: string | null
  attention?: boolean
  attentionNote?: string | null
  labelAccessory?: React.ReactNode
  wrapperClassName?: string
}

export function TextField({
  id,
  label,
  error,
  hint,
  attention = false,
  attentionNote,
  labelAccessory,
  wrapperClassName,
  className,
  ...props
}: TextFieldProps): React.JSX.Element {
  return (
    <Field
      label={label}
      htmlFor={id}
      error={error}
      hint={hint}
      attention={attention}
      attentionNote={attentionNote}
      labelAccessory={labelAccessory}
      className={wrapperClassName}
    >
      <input
        id={id}
        aria-invalid={Boolean(error)}
        className={cn(
          FIELD_CLASS,
          error
            ? "border-destructive/60 focus-visible:border-destructive"
            : attention
              ? "border-white/30 focus-visible:border-white/45"
              : null,
          className,
        )}
        {...props}
      />
    </Field>
  )
}

type SelectFieldProps = Omit<React.ComponentProps<"select">, "id"> & {
  id: string
  label: string
  error?: string | null
  hint?: string | null
  attention?: boolean
  attentionNote?: string | null
  labelAccessory?: React.ReactNode
  wrapperClassName?: string
}

export function SelectField({
  id,
  label,
  error,
  hint,
  attention = false,
  attentionNote,
  labelAccessory,
  wrapperClassName,
  className,
  children,
  ...props
}: SelectFieldProps): React.JSX.Element {
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const attentionId = `${id}-attention`
  const resolvedAttention = attention
    ? (attentionNote ?? "Revisa este dato para continuar con la verificación.")
    : null
  const describedBy = error
    ? errorId
    : resolvedAttention
      ? attentionId
      : hint
        ? hintId
        : undefined

  return (
    <div className={cn("flex flex-col gap-1.5", wrapperClassName)}>
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className={LABEL_CLASS}>
          {label}
        </label>
        {labelAccessory}
      </div>
      <div className="relative">
        <select
          id={id}
          aria-invalid={Boolean(error)}
          aria-describedby={describedBy}
          className={cn(
            FIELD_CLASS,
            "cursor-pointer appearance-none pr-10",
            error
              ? "border-destructive/60 focus-visible:border-destructive"
              : attention
                ? "border-white/30 focus-visible:border-white/45"
                : null,
            className,
          )}
          {...props}
        >
          {children}
        </select>
        <svg
          aria-hidden="true"
          viewBox="0 0 20 20"
          fill="none"
          className="pointer-events-none absolute right-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
        >
          <path
            d="M5.5 7.75 10 12.25l4.5-4.5"
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </div>
      {error ? (
        <p id={errorId} className={ERROR_CLASS}>
          {error}
        </p>
      ) : resolvedAttention ? (
        <p id={attentionId} className={ATTENTION_CLASS}>
          {resolvedAttention}
        </p>
      ) : hint ? (
        <p id={hintId} className={HINT_CLASS}>
          {hint}
        </p>
      ) : null}
    </div>
  )
}

type TextareaFieldProps = Omit<React.ComponentProps<"textarea">, "id"> & {
  id: string
  label: string
  error?: string | null
  hint?: string | null
  attention?: boolean
  attentionNote?: string | null
  labelAccessory?: React.ReactNode
  wrapperClassName?: string
}

export function TextareaField({
  id,
  label,
  error,
  hint,
  attention = false,
  attentionNote,
  labelAccessory,
  wrapperClassName,
  className,
  ...props
}: TextareaFieldProps): React.JSX.Element {
  return (
    <Field
      label={label}
      htmlFor={id}
      error={error}
      hint={hint}
      attention={attention}
      attentionNote={attentionNote}
      labelAccessory={labelAccessory}
      className={wrapperClassName}
    >
      <textarea
        id={id}
        aria-invalid={Boolean(error)}
        className={cn(
          FIELD_CLASS,
          "min-h-24 resize-y py-2.5",
          error
            ? "border-destructive/60 focus-visible:border-destructive"
            : attention
              ? "border-white/30 focus-visible:border-white/45"
              : null,
          className,
        )}
        {...props}
      />
    </Field>
  )
}

export interface SegmentedPillOption<T extends string> {
  readonly value: T
  readonly label: string
  readonly disabled?: boolean
}

export interface SegmentedPillsProps<T extends string> {
  id: string
  label?: string
  options: ReadonlyArray<SegmentedPillOption<T>>
  value: T
  onChange: (value: T) => void
  error?: string | null
  hint?: string | null
  attention?: boolean
  attentionNote?: string | null
  disabled?: boolean
  allowDeselect?: boolean
  onDeselect?: () => void
  layout?: "wrap" | "grid-2" | "grid-3" | "grid-4"
  className?: string
  wrapperClassName?: string
}

export function SegmentedPills<T extends string>({
  id,
  label,
  options,
  value,
  onChange,
  error,
  hint,
  attention = false,
  attentionNote,
  disabled = false,
  allowDeselect = false,
  onDeselect,
  layout = "wrap",
  className,
  wrapperClassName,
}: SegmentedPillsProps<T>): React.JSX.Element {
  const labelId = `${id}-label`
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const attentionId = `${id}-attention`
  const resolvedAttention = attention
    ? (attentionNote ?? "Revisa esta selección para continuar.")
    : null
  const describedBy = error
    ? errorId
    : resolvedAttention
      ? attentionId
      : hint
        ? hintId
        : undefined

  const layoutClass =
    layout === "grid-2"
      ? "grid grid-cols-2 gap-1"
      : layout === "grid-3"
        ? "grid grid-cols-3 gap-1"
        : layout === "grid-4"
          ? "grid grid-cols-4 gap-1"
          : "flex flex-wrap gap-1"

  return (
    <div className={cn("flex flex-col gap-1.5", wrapperClassName)}>
      {label ? (
        <span id={labelId} className={LABEL_CLASS}>
          {label}
        </span>
      ) : null}
      <div
        role="radiogroup"
        aria-labelledby={label ? labelId : undefined}
        aria-invalid={Boolean(error)}
        aria-describedby={describedBy}
        className={cn(
          "rounded-xl border bg-white/[0.04] p-1 transition-colors",
          error
            ? "border-destructive/60"
            : attention
              ? "border-white/30"
              : "border-white/[0.07]",
          layoutClass,
          className,
        )}
      >
        {options.map((option) => {
          const isSelected = option.value === value
          const isDisabled = disabled || Boolean(option.disabled)
          return (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={isSelected}
              disabled={isDisabled}
              onClick={() => {
                if (isSelected && allowDeselect && onDeselect) {
                  onDeselect()
                  return
                }
                if (!isSelected) {
                  onChange(option.value)
                }
              }}
              className={cn(
                "inline-flex min-h-11 items-center justify-center rounded-lg px-3 py-2 text-sm font-medium transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-white/40",
                isSelected
                  ? "bg-white/[0.12] text-foreground shadow-sm"
                  : "bg-transparent text-muted-foreground hover:text-foreground",
                isDisabled && "cursor-not-allowed opacity-40 hover:text-muted-foreground",
              )}
            >
              <span className="truncate">{option.label}</span>
            </button>
          )
        })}
      </div>
      {error ? (
        <p id={errorId} className={ERROR_CLASS}>
          {error}
        </p>
      ) : resolvedAttention ? (
        <p id={attentionId} className={ATTENTION_CLASS}>
          {resolvedAttention}
        </p>
      ) : hint ? (
        <p id={hintId} className={HINT_CLASS}>
          {hint}
        </p>
      ) : null}
    </div>
  )
}

export interface ToggleConsentProps {
  id: string
  checked: boolean
  onChange: (checked: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  actionLabel?: string
  onAction?: () => void
  error?: string | null
  hint?: string | null
  attention?: boolean
  attentionNote?: string | null
  disabled?: boolean
  className?: string
}

export function ToggleConsent({
  id,
  checked,
  onChange,
  title,
  description,
  actionLabel,
  onAction,
  error,
  hint,
  attention = false,
  attentionNote,
  disabled = false,
  className,
}: ToggleConsentProps): React.JSX.Element {
  const hintId = `${id}-hint`
  const errorId = `${id}-error`
  const attentionId = `${id}-attention`
  const resolvedAttention = attention
    ? (attentionNote ?? "Debes confirmar esta autorización para continuar.")
    : null
  const describedBy = error
    ? errorId
    : resolvedAttention
      ? attentionId
      : hint
        ? hintId
        : undefined

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <div
        className={cn(
          "rounded-xl border bg-white/[0.025] transition-colors",
          error
            ? "border-destructive/60 hover:border-destructive/80"
            : attention
              ? "border-white/30 hover:border-white/45"
              : "border-white/[0.08] hover:border-white/25",
          disabled && "opacity-55 hover:border-white/[0.08]",
        )}
      >
        <button
          id={id}
          type="button"
          role="checkbox"
          aria-checked={checked}
          aria-invalid={Boolean(error)}
          aria-describedby={describedBy}
          disabled={disabled}
          onClick={() => {
            if (!disabled) {
              onChange(!checked)
            }
          }}
          className={cn(
            "flex min-h-11 w-full cursor-pointer items-start gap-3 rounded-xl px-3.5 py-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-white/40",
            disabled && "cursor-not-allowed",
          )}
        >
          <span
            aria-hidden="true"
            className={cn(
              "mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors",
              checked
                ? "border-accent bg-accent text-accent-foreground"
                : "border-white/25 bg-transparent text-transparent",
            )}
          >
            <Check className="h-3 w-3 stroke-[2.75]" />
          </span>
          <span className="min-w-0 flex-1 text-sm leading-relaxed text-foreground">
            <span className="block font-medium text-foreground">{title}</span>
            {description ? (
              <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                {description}
              </span>
            ) : null}
          </span>
        </button>
        {actionLabel && onAction ? (
          <div className="-mt-1 pb-3 pl-[46px] pr-3.5">
            <button
              type="button"
              onClick={onAction}
              className="inline-flex items-center text-xs font-medium text-muted-foreground underline decoration-white/25 underline-offset-4 transition-colors hover:text-foreground hover:decoration-white/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/40"
            >
              {actionLabel}
            </button>
          </div>
        ) : null}
      </div>
      {error ? (
        <p id={errorId} className={ERROR_CLASS}>
          {error}
        </p>
      ) : resolvedAttention ? (
        <p id={attentionId} className={ATTENTION_CLASS}>
          {resolvedAttention}
        </p>
      ) : hint ? (
        <p id={hintId} className={HINT_CLASS}>
          {hint}
        </p>
      ) : null}
    </div>
  )
}
