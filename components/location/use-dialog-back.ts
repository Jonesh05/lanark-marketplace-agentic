"use client"

import { useEffect, useId, useRef } from "react"

/** Browser Back dismisses an overlay. No query, selection or location is stored. */
export function useDialogBack(open: boolean, onClose: () => void) {
  const id = useId()
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (!open) return
    let popped = false
    window.history.pushState({ ...window.history.state, lanarkOverlay: id }, "")
    const onPop = () => {
      if (window.history.state?.lanarkOverlay !== id) {
        popped = true
        closeRef.current()
      }
    }
    window.addEventListener("popstate", onPop)
    return () => {
      window.removeEventListener("popstate", onPop)
      if (!popped && window.history.state?.lanarkOverlay === id) window.history.back()
    }
  }, [open, id])
}
