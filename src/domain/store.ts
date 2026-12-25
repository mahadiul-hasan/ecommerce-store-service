// Domain models for store-service.

export type StoreStatus = "pending_review" | "active" | "suspended" | "closed";

/** Store-scoped roles. Distinct from platform roles (user-service). */
export type StoreRole = "owner" | "manager" | "staff" | "delivery";

export interface Store {
  id: string;
  ownerUserId: string;
  slug: string;
  name: string;
  description: string | null;
  logoMediaId: string | null;
  logoUrl: string | null;
  bannerUrl: string | null;
  contactEmail: string;
  contactPhone: string;
  address: string;
  status: StoreStatus;
  /**
   * Platform commission in basis points (1000 = 10.00%). Integer math only;
   * money is never a float anywhere in the platform.
   */
  commissionRateBps: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface StoreMember {
  storeId: string;
  userId: string;
  role: StoreRole;
  /**
   * Explicit store-scoped permissions granted via AddStoreMember. Empty
   * means "derive from role" (see STORE_ROLE_PERMISSIONS).
   */
  permissions: string[];
  invitedBy: string | null;
  joinedAt: Date;
}

/** Seller onboarding application, reviewed by platform_admin. */
export interface SellerApplication {
  id: string;
  applicantUserId: string;
  proposedStoreName: string;
  tradeLicenseRef: string | null;
  status: "pending" | "approved" | "rejected";
  reviewedBy: string | null;
  createdAt: Date;
}

export function assertValidCommissionBps(bps: number): void {
  if (!Number.isInteger(bps) || bps < 0 || bps > 5000) {
    throw new Error("commissionRateBps must be an integer between 0 and 5000");
  }
}

export function assertValidSlug(slug: string): void {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) || slug.length > 60) {
    throw new Error("slug must be lowercase kebab-case, max 60 chars");
  }
}
