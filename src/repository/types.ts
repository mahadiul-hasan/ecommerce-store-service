import type { Store, StoreMember, StoreStatus } from "../domain/store.js";

// Repository contract shared by Postgres and in-memory implementations.
// Postgres writes domain events to the transactional outbox in the same
// transaction; in-memory mode publishes directly from the service layer.

export interface CreateStoreInput {
  ownerUserId: string;
  slug: string;
  name: string;
  description?: string | null;
  contactEmail: string;
  contactPhone: string;
  address: string;
  commissionRateBps: number;
}

export interface StorePatch {
  name?: string;
  description?: string | null;
  logoUrl?: string | null;
  bannerUrl?: string | null;
  contactEmail?: string;
  contactPhone?: string;
  address?: string;
}

export interface StoreRepositoryInterface {
  createStore(input: CreateStoreInput): Promise<Store>;
  getStore(storeId: string): Promise<Store | null>;
  getStoreBySlug(slug: string): Promise<Store | null>;
  listStores(opts: {
    search?: string;
    status?: StoreStatus;
    ownerUserId?: string;
    limit: number;
    offset: number;
  }): Promise<{ stores: Store[]; total: number }>;
  updateStore(storeId: string, patch: StorePatch): Promise<Store | null>;
  updateStoreStatus(storeId: string, status: StoreStatus): Promise<Store | null>;
  addMember(member: StoreMember): Promise<StoreMember>;
  removeMember(storeId: string, userId: string): Promise<boolean>;
  listMembers(storeId: string): Promise<StoreMember[]>;
  getMember(storeId: string, userId: string): Promise<StoreMember | null>;
  listMembershipsForUser(userId: string): Promise<StoreMember[]>;
}
