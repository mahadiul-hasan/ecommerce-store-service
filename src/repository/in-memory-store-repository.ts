import { randomUUID } from "node:crypto";
import type { Store, StoreMember, StoreStatus } from "../domain/store.js";
import type {
  CreateStoreInput,
  StorePatch,
  StoreRepositoryInterface,
} from "./types.js";

// In-memory repository for standalone dev/test mode (no DATABASE_URL).

export class InMemoryStoreRepository implements StoreRepositoryInterface {
  private stores = new Map<string, Store>();
  private members = new Map<string, StoreMember>(); // key: storeId:userId

  private key(storeId: string, userId: string) {
    return `${storeId}:${userId}`;
  }

  async createStore(input: CreateStoreInput): Promise<Store> {
    const now = new Date();
    const store: Store = {
      id: randomUUID(),
      ownerUserId: input.ownerUserId,
      slug: input.slug,
      name: input.name,
      description: input.description ?? null,
      logoMediaId: null,
      logoUrl: null,
      bannerUrl: null,
      contactEmail: input.contactEmail,
      contactPhone: input.contactPhone,
      address: input.address,
      status: "pending_review",
      commissionRateBps: input.commissionRateBps,
      createdAt: now,
      updatedAt: now,
    };
    this.stores.set(store.id, store);
    const owner: StoreMember = {
      storeId: store.id,
      userId: input.ownerUserId,
      role: "owner",
      permissions: [],
      invitedBy: null,
      joinedAt: now,
    };
    this.members.set(this.key(store.id, input.ownerUserId), owner);
    return { ...store };
  }

  async getStore(storeId: string): Promise<Store | null> {
    const store = this.stores.get(storeId);
    return store ? { ...store } : null;
  }

  async getStoreBySlug(slug: string): Promise<Store | null> {
    const store = [...this.stores.values()].find((s) => s.slug === slug);
    return store ? { ...store } : null;
  }

  async listStores(opts: {
    search?: string;
    status?: StoreStatus;
    ownerUserId?: string;
    limit: number;
    offset: number;
  }): Promise<{ stores: Store[]; total: number }> {
    let stores = [...this.stores.values()];
    if (opts.status) stores = stores.filter((s) => s.status === opts.status);
    if (opts.ownerUserId) stores = stores.filter((s) => s.ownerUserId === opts.ownerUserId);
    if (opts.search) {
      const needle = opts.search.toLowerCase();
      stores = stores.filter(
        (s) => s.name.toLowerCase().includes(needle) || s.slug.includes(needle),
      );
    }
    stores.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return {
      stores: stores.slice(opts.offset, opts.offset + opts.limit).map((s) => ({ ...s })),
      total: stores.length,
    };
  }

  async updateStore(storeId: string, patch: StorePatch): Promise<Store | null> {
    const store = this.stores.get(storeId);
    if (!store) return null;
    for (const [key, value] of Object.entries(patch)) {
      if (value !== undefined) (store as unknown as Record<string, unknown>)[key] = value;
    }
    store.updatedAt = new Date();
    return { ...store };
  }

  async updateStoreStatus(storeId: string, status: StoreStatus): Promise<Store | null> {
    const store = this.stores.get(storeId);
    if (!store) return null;
    store.status = status;
    store.updatedAt = new Date();
    return { ...store };
  }

  async addMember(member: StoreMember): Promise<StoreMember> {
    const existing = this.members.get(this.key(member.storeId, member.userId));
    const stored: StoreMember = existing
      ? { ...existing, role: member.role, permissions: [...member.permissions] }
      : { ...member, permissions: [...member.permissions] };
    this.members.set(this.key(member.storeId, member.userId), stored);
    return { ...stored, permissions: [...stored.permissions] };
  }

  async removeMember(storeId: string, userId: string): Promise<boolean> {
    return this.members.delete(this.key(storeId, userId));
  }

  async listMembers(storeId: string): Promise<StoreMember[]> {
    return [...this.members.values()]
      .filter((m) => m.storeId === storeId)
      .map((m) => ({ ...m, permissions: [...m.permissions] }));
  }

  async getMember(storeId: string, userId: string): Promise<StoreMember | null> {
    const member = this.members.get(this.key(storeId, userId));
    return member ? { ...member, permissions: [...member.permissions] } : null;
  }

  async listMembershipsForUser(userId: string): Promise<StoreMember[]> {
    return [...this.members.values()]
      .filter((m) => m.userId === userId)
      .map((m) => ({ ...m, permissions: [...m.permissions] }));
  }
}
