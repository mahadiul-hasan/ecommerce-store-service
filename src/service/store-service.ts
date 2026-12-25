import {
  assertValidCommissionBps,
  assertValidSlug,
  type Store,
  type StoreMember,
  type StoreRole,
  type StoreStatus,
} from "../domain/store.js";
import { makeEnvelope, type EventPublisher } from "../events/publisher.js";
import {
  hasAnyPermission,
  isPlatformAdmin,
  requireCaller,
  type CallerContext,
  type Page,
} from "../grpc/context.js";
import {
  conflict,
  failedPrecondition,
  forbidden,
  notFound,
  validation,
} from "../grpc/errors.js";
import {
  STORE_ROLE_PERMISSIONS,
  type StorePermission,
} from "../rbac/store-scope.js";
import type { StorePatch, StoreRepositoryInterface } from "../repository/types.js";

// Service layer: authorization + validation, then repository.
// Store-scope rule: being staff of store A grants nothing in store B. A
// store-scoped action passes for a platform admin, for a caller whose
// metadata claims (x-store-ids + x-permissions) cover it, or for a verified
// member of that store whose effective permissions cover it.

const KNOWN_PERMISSIONS = new Set<string>([
  ...Object.values(STORE_ROLE_PERMISSIONS).flat(),
]);

/** Explicit AddStoreMember permissions win; empty means derive from role. */
export function effectivePermissions(member: StoreMember): string[] {
  if (member.role === "owner") return [...STORE_ROLE_PERMISSIONS.owner];
  return member.permissions.length > 0
    ? [...member.permissions]
    : [...STORE_ROLE_PERMISSIONS[member.role]];
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export class StoreService {
  constructor(
    private readonly repo: StoreRepositoryInterface,
    private readonly publisher: EventPublisher,
    private readonly opts: {
      producer?: string;
      publishDirect?: boolean;
      defaultCommissionBps?: number;
    } = {},
  ) {}

  private async emit(eventType: string, payload: Record<string, unknown>): Promise<void> {
    if (!this.opts.publishDirect) return; // Postgres: outbox + relay instead
    await this.publisher.publish(
      makeEnvelope(this.opts.producer ?? "store-service", eventType, payload),
    );
  }

  private async assertStorePermission(
    caller: CallerContext,
    storeId: string,
    permission: StorePermission,
  ): Promise<void> {
    requireCaller(caller);
    if (isPlatformAdmin(caller)) return;
    if (caller.storeIds.has(storeId) && hasAnyPermission(caller, permission)) return;
    const member = await this.repo.getMember(storeId, caller.userId);
    if (member && effectivePermissions(member).includes(permission)) return;
    throw forbidden(`Missing store permission: ${permission}`);
  }

  private async requireStore(storeId: string): Promise<Store> {
    if (!storeId) throw validation("store_id is required");
    const store = await this.repo.getStore(storeId);
    if (!store) throw notFound("Store");
    return store;
  }

  /** Non-active stores are visible only to their members and admins. */
  private async assertStoreVisible(caller: CallerContext, store: Store): Promise<void> {
    if (store.status === "active" || isPlatformAdmin(caller)) return;
    if (caller.userId && (await this.repo.getMember(store.id, caller.userId))) return;
    if (caller.storeIds.has(store.id)) return;
    throw notFound("Store");
  }

  async createStore(
    caller: CallerContext,
    input: {
      ownerUserId?: string;
      name: string;
      slug?: string;
      description?: string;
      contactEmail?: string;
      contactPhone?: string;
      address?: string;
    },
  ): Promise<Store> {
    requireCaller(caller);
    const ownerUserId = input.ownerUserId || caller.userId;
    if (ownerUserId !== caller.userId && !isPlatformAdmin(caller)) {
      throw forbidden("Cannot create a store for another user");
    }
    const name = input.name?.trim();
    if (!name || name.length > 120) throw validation("name must be 1-120 characters");
    const slug = input.slug?.trim() || slugify(name);
    try {
      assertValidSlug(slug);
      assertValidCommissionBps(this.opts.defaultCommissionBps ?? 1000);
    } catch (err) {
      throw validation(err instanceof Error ? err.message : "Invalid store");
    }
    if (input.contactEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input.contactEmail)) {
      throw validation("contact_email must be a valid email address");
    }
    if (await this.repo.getStoreBySlug(slug)) {
      throw conflict(`Store slug already exists: ${slug}`);
    }
    const store = await this.repo.createStore({
      ownerUserId,
      slug,
      name,
      description: input.description || null,
      contactEmail: input.contactEmail ?? "",
      contactPhone: input.contactPhone ?? "",
      address: input.address ?? "",
      commissionRateBps: this.opts.defaultCommissionBps ?? 1000,
    });
    // Payload matches master/contracts/events/store.created.json.
    await this.emit("store.created", {
      storeId: store.id,
      ownerUserId,
      name: store.name,
      slug: store.slug,
      status: "pending",
    });
    return store;
  }

  async getStore(caller: CallerContext, storeId: string): Promise<Store> {
    const store = await this.requireStore(storeId);
    await this.assertStoreVisible(caller, store);
    return store;
  }

  async getStoreBySlug(caller: CallerContext, slug: string): Promise<Store> {
    if (!slug) throw validation("slug is required");
    const store = await this.repo.getStoreBySlug(slug);
    if (!store) throw notFound("Store");
    await this.assertStoreVisible(caller, store);
    return store;
  }

  async listStores(
    caller: CallerContext,
    opts: { search?: string; status?: StoreStatus; ownerUserId?: string; page: Page },
  ): Promise<{ stores: Store[]; total: number }> {
    let status = opts.status;
    // Public listing shows active stores only; owners may list their own
    // stores in any status, admins may list everything.
    const ownListing = !!opts.ownerUserId && opts.ownerUserId === caller.userId;
    if (!isPlatformAdmin(caller) && !ownListing) status = "active";
    return this.repo.listStores({
      search: opts.search || undefined,
      status,
      ownerUserId: opts.ownerUserId || undefined,
      limit: opts.page.limit,
      offset: opts.page.offset,
    });
  }

  async updateStore(
    caller: CallerContext,
    storeId: string,
    actorUserId: string | undefined,
    patch: StorePatch,
  ): Promise<Store> {
    await this.requireStore(storeId);
    if (actorUserId && actorUserId !== caller.userId && !isPlatformAdmin(caller)) {
      throw forbidden("actor_user_id does not match caller identity");
    }
    await this.assertStorePermission(caller, storeId, "store:update");
    if (patch.name !== undefined && (!patch.name.trim() || patch.name.length > 120)) {
      throw validation("name must be 1-120 characters");
    }
    const updated = await this.repo.updateStore(storeId, patch);
    if (!updated) throw notFound("Store");
    return updated;
  }

  async updateStoreStatus(
    caller: CallerContext,
    storeId: string,
    status: StoreStatus,
  ): Promise<Store> {
    await this.requireStore(storeId);
    requireCaller(caller);
    if (
      !isPlatformAdmin(caller) &&
      !hasAnyPermission(caller, "store:approve", "store:suspend")
    ) {
      throw forbidden("Missing platform permission: store:approve (admin only)");
    }
    const updated = await this.repo.updateStoreStatus(storeId, status);
    if (!updated) throw notFound("Store");
    return updated;
  }

  async addStoreMember(
    caller: CallerContext,
    input: {
      storeId: string;
      actorUserId?: string;
      userId: string;
      permissions: string[];
    },
  ): Promise<StoreMember> {
    await this.requireStore(input.storeId);
    if (!input.userId) throw validation("user_id is required");
    if (input.actorUserId && input.actorUserId !== caller.userId && !isPlatformAdmin(caller)) {
      throw forbidden("actor_user_id does not match caller identity");
    }
    await this.assertStorePermission(caller, input.storeId, "store:member:invite");
    for (const permission of input.permissions) {
      if (!KNOWN_PERMISSIONS.has(permission)) {
        throw validation(`Unknown store permission: ${permission}`);
      }
    }
    const existing = await this.repo.getMember(input.storeId, input.userId);
    if (existing?.role === "owner") {
      throw failedPrecondition("The store owner cannot be re-added or demoted");
    }
    // AddStoreMember carries permissions but no role: member-management or
    // payout permissions imply manager, anything else is staff.
    const role: StoreRole = input.permissions.some((p) =>
      ["store:member:invite", "store:member:remove", "payout:read"].includes(p),
    )
      ? "manager"
      : "staff";
    const member = await this.repo.addMember({
      storeId: input.storeId,
      userId: input.userId,
      role,
      permissions: input.permissions,
      invitedBy: caller.userId,
      joinedAt: existing?.joinedAt ?? new Date(),
    });
    await this.emit("store.member.added", {
      storeId: input.storeId,
      userId: input.userId,
      role,
    });
    return member;
  }

  async removeStoreMember(
    caller: CallerContext,
    input: { storeId: string; actorUserId?: string; userId: string },
  ): Promise<void> {
    await this.requireStore(input.storeId);
    if (!input.userId) throw validation("user_id is required");
    if (input.actorUserId && input.actorUserId !== caller.userId && !isPlatformAdmin(caller)) {
      throw forbidden("actor_user_id does not match caller identity");
    }
    await this.assertStorePermission(caller, input.storeId, "store:member:remove");
    const existing = await this.repo.getMember(input.storeId, input.userId);
    if (!existing) throw notFound("Store member");
    if (existing.role === "owner") {
      throw failedPrecondition("The store owner cannot be removed");
    }
    await this.repo.removeMember(input.storeId, input.userId);
  }

  async listStoreMembers(caller: CallerContext, storeId: string): Promise<StoreMember[]> {
    await this.requireStore(storeId);
    requireCaller(caller);
    if (!isPlatformAdmin(caller) && !caller.storeIds.has(storeId)) {
      const member = await this.repo.getMember(storeId, caller.userId);
      if (!member) throw forbidden("Actor is not a member of this store");
    }
    return this.repo.listMembers(storeId);
  }

  async checkStoreAccess(
    caller: CallerContext,
    input: { storeId: string; userId: string; permission?: string },
  ): Promise<{ allowed: boolean; member: StoreMember | null }> {
    await this.requireStore(input.storeId);
    if (!input.userId) throw validation("user_id is required");
    const member = await this.repo.getMember(input.storeId, input.userId);
    if (!member) {
      // Metadata claims count only when checking the caller's own access.
      const claimed =
        input.userId === caller.userId &&
        caller.storeIds.has(input.storeId) &&
        (!input.permission || hasAnyPermission(caller, input.permission));
      return { allowed: claimed, member: null };
    }
    const allowed =
      !input.permission || effectivePermissions(member).includes(input.permission);
    return { allowed, member };
  }
}
