import type { StoreMember, StoreRole } from "../domain/store.js";

// Store-scoped RBAC. Permissions are "resource:action" strings held by
// store roles. The scope check is the security core of multi-tenancy:
// being staff of store A grants NOTHING in store B.
export type StorePermission =
  | "store:read"
  | "store:update"
  | "store:member:invite"
  | "store:member:remove"
  | "product:create"
  | "product:update"
  | "product:delete"
  | "order:read"
  | "order:update"
  | "delivery:assigned:read"
  | "delivery:assigned:update"
  | "payout:read";

export const STORE_ROLE_PERMISSIONS: Record<StoreRole, readonly StorePermission[]> = {
  owner: [
    "store:read", "store:update", "store:member:invite", "store:member:remove",
    "product:create", "product:update", "product:delete",
    "order:read", "order:update", "payout:read",
  ],
  manager: [
    "store:read", "store:update",
    "product:create", "product:update", "product:delete",
    "order:read", "order:update",
  ],
  staff: ["store:read", "product:create", "product:update", "order:read"],
  // Delivery sees only deliveries assigned to them - never prices, never
  // other orders, never full customer data.
  delivery: ["delivery:assigned:read", "delivery:assigned:update"],
};

export class ForbiddenError extends Error {
  readonly code = "FORBIDDEN";
  constructor(message = "Forbidden") {
    super(message);
    this.name = "ForbiddenError";
  }
}

/**
 * Store-scope check. `memberships` are the actor's verified store
 * memberships (loaded from this service's DB, or from gateway-signed claims
 * in other services). Throws FORBIDDEN unless the actor belongs to
 * `storeId` with a role holding `permission`.
 *
 * Usage in every store-scoped handler:
 *   const member = assertStoreScope(actorMemberships, storeId, "product:update");
 */
export function assertStoreScope(
  memberships: readonly StoreMember[],
  storeId: string,
  permission: StorePermission,
): StoreMember {
  const member = memberships.find((m) => m.storeId === storeId);
  if (!member) {
    throw new ForbiddenError("Actor is not a member of this store");
  }
  if (!STORE_ROLE_PERMISSIONS[member.role].includes(permission)) {
    throw new ForbiddenError(
      `Store role '${member.role}' lacks permission '${permission}'`,
    );
  }
  return member;
}

/** Platform-level permission check (commission, approval) - platform roles. */
export type PlatformPermission = "store:approve" | "store:suspend" | "commission:update";

export function requirePlatformPermission(
  platformPermissions: readonly string[],
  permission: PlatformPermission,
): void {
  if (!platformPermissions.includes(permission)) {
    throw new ForbiddenError(`Missing platform permission: ${permission}`);
  }
}
