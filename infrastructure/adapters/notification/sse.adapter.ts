/**
 * SseNotificationAdapter — Hexagonal NotificationPort Adapter for Server-Sent Events (SSE).
 *
 * Provides real-time event streaming for buyer/shopkeeper order lifecycle attestations
 * without external paid dependencies.
 *
 * Strict TypeScript: 0 any, 0 @ts-ignore.
 */

import crypto from "node:crypto"
import type {
  OrderLifecycleEvent,
  NotificationDispatchResult,
  NotificationPort,
} from "@/lib/notify/types"
import { isSupportedLifecycleEvent } from "./arc-webhook.adapter"

export type SseEventListener = (event: OrderLifecycleEvent) => void

export class SseNotificationAdapter implements NotificationPort {
  private static instance: SseNotificationAdapter | null = null
  private listeners: Map<string, Set<SseEventListener>> = new Map()
  private globalListeners: Set<SseEventListener> = new Set()

  /**
   * Singleton accessor for shared event bus across serverless/worker invocations.
   */
  static getInstance(): SseNotificationAdapter {
    if (!SseNotificationAdapter.instance) {
      SseNotificationAdapter.instance = new SseNotificationAdapter()
    }
    return SseNotificationAdapter.instance
  }

  /**
   * Subscribe to lifecycle events for a specific order or all orders ("*").
   * Returns an unsubscribe function.
   */
  subscribe(orderId: string, listener: SseEventListener): () => void {
    if (orderId === "*") {
      this.globalListeners.add(listener)
      return () => {
        this.globalListeners.delete(listener)
      }
    }

    let set = this.listeners.get(orderId)
    if (!set) {
      set = new Set()
      this.listeners.set(orderId, set)
    }
    set.add(listener)

    return () => {
      const current = this.listeners.get(orderId)
      if (current) {
        current.delete(listener)
        if (current.size === 0) {
          this.listeners.delete(orderId)
        }
      }
    }
  }

  /**
   * Format an order lifecycle event as an RFC-compliant SSE text frame.
   */
  formatSseMessage(event: OrderLifecycleEvent): string {
    const data = JSON.stringify(event)
    return `id: ${event.orderId}-${event.timestamp || Date.now()}\nevent: ${event.eventType}\ndata: ${data}\n\n`
  }

  /**
   * Create a ReadableStream suitable for a Next.js App Router route handler (e.g. GET /api/events/sse).
   */
  createEventStream(filterOrderId?: string): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder()
    let cleanup: (() => void) | null = null

    return new ReadableStream<Uint8Array>({
      start: (controller) => {
        // Send initial connection comment
        controller.enqueue(encoder.encode(`: connected at ${new Date().toISOString()}\n\n`))

        const listener: SseEventListener = (event) => {
          try {
            const chunk = this.formatSseMessage(event)
            controller.enqueue(encoder.encode(chunk))
          } catch {
            // Stream closed or error
          }
        }

        cleanup = this.subscribe(filterOrderId || "*", listener)
      },
      cancel: () => {
        if (cleanup) {
          cleanup()
          cleanup = null
        }
      },
    })
  }

  /**
   * Dispatch an order lifecycle event to all subscribed listeners.
   */
  async dispatch(event: OrderLifecycleEvent): Promise<NotificationDispatchResult> {
    if (!event || typeof event !== "object") {
      return {
        ok: false,
        status: "failed",
        channel: "sse_webpush",
        error: "invalid_event: event payload must be an object",
      }
    }
    if (!event.orderId) {
      return {
        ok: false,
        status: "failed",
        channel: "sse_webpush",
        error: "invalid_event: missing orderId",
      }
    }
    if (!event.eventType || !isSupportedLifecycleEvent(event.eventType)) {
      return {
        ok: false,
        status: "failed",
        channel: "sse_webpush",
        error: `invalid_event: unsupported eventType ${event.eventType}`,
      }
    }

    const eventWithTimestamp: OrderLifecycleEvent = {
      ...event,
      timestamp: event.timestamp || new Date().toISOString(),
    }

    const eventId = crypto.randomUUID()

    // 1. Notify order-specific listeners
    const orderSet = this.listeners.get(event.orderId)
    if (orderSet) {
      for (const listener of orderSet) {
        try {
          listener(eventWithTimestamp)
        } catch {
          // Individual listener failures must not halt the dispatch loop
        }
      }
    }

    // 2. Notify global listeners
    for (const listener of this.globalListeners) {
      try {
        listener(eventWithTimestamp)
      } catch {
        // Safe containment
      }
    }

    return {
      ok: true,
      status: "dispatched",
      channel: "sse_webpush",
      eventId,
      timestamp: eventWithTimestamp.timestamp,
    }
  }

  /**
   * Active subscriber count (useful for diagnostics and testing).
   */
  get subscriberCount(): number {
    let count = this.globalListeners.size
    for (const set of this.listeners.values()) {
      count += set.size
    }
    return count
  }
}

export const SseAdapter = SseNotificationAdapter
