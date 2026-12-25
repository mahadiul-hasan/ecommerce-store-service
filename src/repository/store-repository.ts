import type pg from "pg";
import type { Store, StoreMember, StoreStatus } from "../domain/store.js";
import { publishEvent } from "../events/outbox.js";
import type {
  CreateStoreInput,
  StorePatch,
  StoreRepositoryInterface,
} from "./types.js";

// Repository layer: parameterized SQL only ($1, $2, ...), never interpolation.
// Events go to the transactional outbox in the same transaction as the write.

type Row = Record<string, unknown>;

function toStore(r: Row): Store {
  return {
    id: r.id as string,
    ownerUserId: (r.owner_user_id as string | null) ?? "",
    slug: r.slug as string,
    name: r.name as string,
    description: (r.description as string | null) ?? null,
    logoMediaId: (r.logo_media_id as string | null) ?? null,
    logoUrl: (r.logo_url as string | null) ?? null,
    bannerUrl: (r.banner_url as string | null) ?? null,
    contactEmail: (r.contact_email as string | null) ?? "",
    contactPhone: (r.contact_phone as string | null) ?? "",
    address: (r.address as string | null) ?? "",
    status: r.status as Store["status"],
    commissionRateBps: r.commission_rate_bps as number,
    createdAt: r.created_at as Date,
    updatedAt: r.updated_at as Date,
  };
}

function toMember(r: Row): StoreMember {
  return {
    storeId: r.store_id as string,
    userId: r.user_id as string,
    role: r.role as StoreMember["role"],
    permissions: Array.isArray(r.permissions) ? (r.permissions as string[]) : [],
    invitedBy: (r.invited_by as string | null) ?? null,
    joinedAt: r.joined_at as Date,
  };
}

const STORE_COLUMNS =
  "id, owner_user_id, slug, name, description, logo_media_id, logo_url, banner_url, " +
  "contact_email, contact_phone, address, status, commission_rate_bps, created_at, updated_at";
const MEMBER_COLUMNS = "store_id, user_id, role, permissions, invited_by, joined_at";

export class StoreRepository implements StoreRepositoryInterface {
  constructor(private readonly pool: pg.Pool) {}

  async getStore(storeId: string): Promise<Store | null> {
    const { rows } = await this.pool.query(
      `SELECT ${STORE_COLUMNS} FROM stores WHERE id = $1`,
      [storeId],
    );
    return rows[0] ? toStore(rows[0]) : null;
  }

  async getStoreBySlug(slug: string): Promise<Store | null> {
    const { rows } = await this.pool.query(
      `SELECT ${STORE_COLUMNS} FROM stores WHERE slug = $1`,
      [slug],
    );
    return rows[0] ? toStore(rows[0]) : null;
  }

  async listStores(opts: {
    search?: string;
    status?: StoreStatus;
    ownerUserId?: string;
    limit: number;
    offset: number;
  }): Promise<{ stores: Store[]; total: number }> {
    const search = opts.search ? `%${opts.search}%` : null;
    const { rows } = await this.pool.query(
      `SELECT ${STORE_COLUMNS}, count(*) OVER () AS total_count
         FROM stores
        WHERE ($1::text IS NULL OR name ILIKE $1 OR slug ILIKE $1)
          AND ($2::text IS NULL OR status = $2)
          AND ($3::uuid IS NULL OR owner_user_id = $3)
        ORDER BY created_at DESC
        LIMIT $4 OFFSET $5`,
      [search, opts.status ?? null, opts.ownerUserId ?? null, opts.limit, opts.offset],
    );
    return {
      stores: rows.map(toStore),
      total: rows[0] ? Number(rows[0].total_count) : 0,
    };
  }

  async listActiveStores(limit: number, offset: number): Promise<Store[]> {
    const { stores } = await this.listStores({ status: "active", limit, offset });
    return stores;
  }

  /** Create store + owner membership + store.created event, atomically. */
  async createStore(input: CreateStoreInput): Promise<Store> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `INSERT INTO stores
           (owner_user_id, slug, name, description, contact_email,
            contact_phone, address, commission_rate_bps)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING ${STORE_COLUMNS}`,
        [
          input.ownerUserId,
          input.slug,
          input.name,
          input.description ?? null,
          input.contactEmail,
          input.contactPhone,
          input.address,
          input.commissionRateBps,
        ],
      );
      const store = toStore(rows[0]);
      await client.query(
        `INSERT INTO store_members (store_id, user_id, role)
         VALUES ($1, $2, 'owner')`,
        [store.id, input.ownerUserId],
      );
      // Payload matches master/contracts/events/store.created.json.
      await publishEvent(client, {
        type: "store.created",
        aggregateId: store.id,
        payload: {
          storeId: store.id,
          ownerUserId: input.ownerUserId,
          name: store.name,
          slug: store.slug,
          status: "pending",
        },
      });
      await client.query("COMMIT");
      return store;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async updateStore(storeId: string, patch: StorePatch): Promise<Store | null> {
    const { rows } = await this.pool.query(
      `UPDATE stores SET
         name = COALESCE($2, name),
         description = COALESCE($3, description),
         logo_url = COALESCE($4, logo_url),
         banner_url = COALESCE($5, banner_url),
         contact_email = COALESCE($6, contact_email),
         contact_phone = COALESCE($7, contact_phone),
         address = COALESCE($8, address),
         updated_at = now()
       WHERE id = $1
       RETURNING ${STORE_COLUMNS}`,
      [
        storeId,
        patch.name ?? null,
        patch.description ?? null,
        patch.logoUrl ?? null,
        patch.bannerUrl ?? null,
        patch.contactEmail ?? null,
        patch.contactPhone ?? null,
        patch.address ?? null,
      ],
    );
    return rows[0] ? toStore(rows[0]) : null;
  }

  async updateStoreStatus(storeId: string, status: StoreStatus): Promise<Store | null> {
    const { rows } = await this.pool.query(
      `UPDATE stores SET status = $2, updated_at = now() WHERE id = $1
       RETURNING ${STORE_COLUMNS}`,
      [storeId, status],
    );
    return rows[0] ? toStore(rows[0]) : null;
  }

  async listMembershipsForUser(userId: string): Promise<StoreMember[]> {
    const { rows } = await this.pool.query(
      `SELECT ${MEMBER_COLUMNS} FROM store_members WHERE user_id = $1`,
      [userId],
    );
    return rows.map(toMember);
  }

  async getMember(storeId: string, userId: string): Promise<StoreMember | null> {
    const { rows } = await this.pool.query(
      `SELECT ${MEMBER_COLUMNS} FROM store_members
        WHERE store_id = $1 AND user_id = $2`,
      [storeId, userId],
    );
    return rows[0] ? toMember(rows[0]) : null;
  }

  async listMembers(storeId: string): Promise<StoreMember[]> {
    const { rows } = await this.pool.query(
      `SELECT ${MEMBER_COLUMNS} FROM store_members
        WHERE store_id = $1 ORDER BY joined_at ASC`,
      [storeId],
    );
    return rows.map(toMember);
  }

  async addMember(member: StoreMember): Promise<StoreMember> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `INSERT INTO store_members (store_id, user_id, role, permissions, invited_by)
         VALUES ($1, $2, $3, $4::jsonb, $5)
         ON CONFLICT (store_id, user_id) DO UPDATE
           SET role = EXCLUDED.role, permissions = EXCLUDED.permissions
         RETURNING ${MEMBER_COLUMNS}`,
        [
          member.storeId,
          member.userId,
          member.role,
          JSON.stringify(member.permissions),
          member.invitedBy,
        ],
      );
      await publishEvent(client, {
        type: "store.member.added",
        aggregateId: member.storeId,
        payload: { storeId: member.storeId, userId: member.userId, role: member.role },
      });
      await client.query("COMMIT");
      return toMember(rows[0]);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async removeMember(storeId: string, userId: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `DELETE FROM store_members WHERE store_id = $1 AND user_id = $2`,
      [storeId, userId],
    );
    return (rowCount ?? 0) > 0;
  }

  /** Commission changes are platform-admin only (checked by caller). */
  async setCommissionRateBps(storeId: string, bps: number): Promise<void> {
    await this.pool.query(
      `UPDATE stores SET commission_rate_bps = $2, updated_at = now() WHERE id = $1`,
      [storeId, bps],
    );
  }
}
