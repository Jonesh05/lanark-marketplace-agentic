/**
 * Pure Domain Value Object: LanarkRole
 *
 * Models and enforces caller identity and role-lock privileges across LANARK.
 * Valid roles:
 *  - "client": End consumer / buyer placing orders
 *  - "shopkeeper": Merchant / vendor listing products and fulfilling orders
 *  - "system_worker": Automated settlement worker executing on-chain transactions
 *  - "admin": Protocol administrator / arbiter
 */

export type CanonicalRole = "client" | "shopkeeper" | "system_worker" | "admin"

export class LanarkRole {
  readonly value: CanonicalRole

  private constructor(role: CanonicalRole) {
    this.value = role
  }

  static fromString(input: string): LanarkRole {
    const normalized = input.trim().toLowerCase().replace(/-/g, "_")
    switch (normalized) {
      case "client":
      case "buyer":
        return new LanarkRole("client")
      case "shopkeeper":
      case "seller":
      case "merchant":
        return new LanarkRole("shopkeeper")
      case "systemworker":
      case "system_worker":
      case "worker":
        return new LanarkRole("system_worker")
      case "admin":
      case "arbiter":
        return new LanarkRole("admin")
      default:
        throw new Error(`Invalid LanarkRole: "${input}". Must be client, shopkeeper, system_worker, or admin.`)
    }
  }

  static client(): LanarkRole {
    return new LanarkRole("client")
  }

  static shopkeeper(): LanarkRole {
    return new LanarkRole("shopkeeper")
  }

  static systemWorker(): LanarkRole {
    return new LanarkRole("system_worker")
  }

  static admin(): LanarkRole {
    return new LanarkRole("admin")
  }

  isClient(): boolean {
    return this.value === "client"
  }

  isShopkeeper(): boolean {
    return this.value === "shopkeeper"
  }

  isSystemWorker(): boolean {
    return this.value === "system_worker"
  }

  isAdmin(): boolean {
    return this.value === "admin"
  }

  canManageStore(): boolean {
    return this.value === "shopkeeper" || this.value === "admin"
  }

  /**
   * Enforces Zero-PII role-lock rules for decrypting buyer delivery details.
   */
  canAccessDeliveryData(params: {
    isBuyer: boolean
    isSeller: boolean
    orderStatus: string
    fulfillmentStatus?: string | null
  }): { allowed: boolean; reason?: string } {
    if (this.isAdmin() || this.isSystemWorker()) {
      return { allowed: true }
    }

    if (params.isBuyer) {
      return { allowed: true }
    }

    if (params.isSeller) {
      // Merchant may only decrypt delivery details once funds are locked in escrow (funded states)
      const fundedStates = [
        "escrowed",
        "preparing",
        "packed",
        "dispatched",
        "delivered",
        "settled",
        "confirmed",
      ]
      if (fundedStates.includes(params.orderStatus)) {
        return { allowed: true }
      }

      return {
        allowed: false,
        reason: "El pedido aún no ha sido pagado en garantía on-chain",
      }
    }

    return {
      allowed: false,
      reason: "No tienes permiso para acceder a los datos de entrega de este pedido",
    }
  }
}
