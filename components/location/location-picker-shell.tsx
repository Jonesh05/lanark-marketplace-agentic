"use client"

import * as React from "react"
import { useIsMobile } from "@/hooks/use-mobile"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet"

/**
 * Container for the location picker: a bottom sheet on phones (works at
 * 360px wide) and a popover anchored to the trigger on larger screens.
 */

export interface LocationPickerShellProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** One element (a button) that opens the picker. */
  trigger: React.ReactElement
  title: string
  description: string
  children: React.ReactNode
}

export function LocationPickerShell({
  open,
  onOpenChange,
  trigger,
  title,
  description,
  children,
}: LocationPickerShellProps): React.JSX.Element {
  const isMobile = useIsMobile()

  if (isMobile) {
    return (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetTrigger asChild>{trigger}</SheetTrigger>
        <SheetContent
          side="bottom"
          // Do not focus the search box on open: on a phone that would raise
          // the keyboard over the list before the person asked for it.
          onOpenAutoFocus={(event) => event.preventDefault()}
          className="max-h-[88svh] gap-0 overflow-y-auto rounded-t-xl border-border/60 bg-card p-0 shadow-xl"
        >
          <SheetHeader className="gap-1 border-b border-border/60 px-3 py-3 pr-12">
            <SheetTitle className="text-sm font-medium text-foreground">
              {title}
            </SheetTitle>
            <SheetDescription className="text-xs">{description}</SheetDescription>
          </SheetHeader>
          {children}
        </SheetContent>
      </Sheet>
    )
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={8}
        aria-label={title}
        className="max-h-[80svh] w-[22rem] max-w-[calc(100vw-2rem)] overflow-y-auto rounded-lg border-border/60 bg-popover p-0 shadow-xl"
      >
        <div className="flex flex-col gap-1 border-b border-border/60 px-3 py-2.5">
          <span className="text-sm font-medium text-foreground">
            {title}
          </span>
          <span className="text-xs text-muted-foreground">{description}</span>
        </div>
        {children}
      </PopoverContent>
    </Popover>
  )
}
