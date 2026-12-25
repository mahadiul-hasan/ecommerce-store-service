import type pg from "pg";
import type { Store, StoreMember } from "../domain/store.js";
import { publishEvent } from "../events/outbox.js";

// Repository layer: parameterized SQL only ($1, $2, ...), never interpolation.

type Row = Record<string, unknown>;

function toStore(r: Row): Store {
  return {
    id: r.id as string,
    slug: r.slug as string,
    name: r.name as string,
    description: (r.description as string | null) ?? null,
    logoMediaId: (r.logo_media_id as string | null) ?? null,
    status: r.status as Store["status"],
    commissionRateBps: r.commission_rate_bps as number,
    createdAt: r.created_at as Date,
    updatedAt: r.updated_at as Date,
  };
}

const STORE_COLUMNS =
  "id, slug, name, description, logo_media_id, status, commission_rate_bps, created_at, updated_at";

export class StoreRepository {
  constructor(private readonly pool: pg.Pool) {}

  async getStore(storeId: string): Promise<Store | null> {
    const { rows } = await this.pool.query(
      `SELECT ${STORE_COLUMNS} FROM stores WHERE id = $1`,
      [storeId],
    );
    return rows[0] ? toStore(rows[0]) : null;
  }

  async listActiveStores(limit: number, offset: number): Promise<Store[]> {
    const { rows } = await this.pool.query(
      `SELECT ${STORE_COLUMNS} FROM stores
        WHERE status = 'active' ORDER BY created_at DESC
        LIMIT $1 OFFSET $2`,
      [Math.min(limit, 50), Math.max(offset, 0)],
    );
    return rows.map(toStore);
  }

  /** Create store + owner membership + store.created event, atomically. */
  async createStore(input: {
    slug: string;
    name: string;
    description?: string | null;
    ownerUserId: string;
    commissionRateBps: number;
  }): Promise<Store> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `INSERT INTO stores (slug, name, description, commission_rate_bps)
         VALUES ($1, $2, $3, $4)
         RETURNING ${STORE_COLUMNS}`,
        [input.slug, input.name, input.description ?? null, input.commissionRateBps],
      );
      const store = toStore(rows[0]);
      await client.query(
        `INSERT INTO store_members (store_id, user_id, role)
         VALUES ($1, $2, 'owner')`,
        [store.id, input.ownerUserId],
      );
      await publishEvent(client, {
        type: "store.created",
        aggregateId: store.id,
        payload: { storeId: store.id, slug: store.slug, ownerUserId: input.ownerUserId },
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

  async listMembershipsForUser(userId: string): Promise<StoreMember[]> {
    const { rows } = await this.pool.query(
      `SELECT store_id, user_id, role, invited_by, joined_at
         FROM store_members WHERE user_id = $1`,
      [userId],
    );
    return rows.map((r) => ({
      storeId: r.store_id as string,
      userId: r.user_id as string,
      role: r.role as StoreMember["role"],
      invitedBy: (r.invited_by as string | null) ?? null,
      joinedAt: r.joined_at as Date,
    }));
  }

  async addMember(member: StoreMember): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        `INSERT INTO store_members (store_id, user_id, role, invited_by)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (store_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
        [member.storeId, member.userId, member.role, member.invitedBy],
      );
      await publishEvent(client, {
        type: "store.member.added",
        aggregateId: member.storeId,
        payload: { storeId: member.storeId, userId: member.userId, role: member.role },
      });
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  /** Commission changes are platform-admin only (checked by caller). */
  async setCommissionRateBps(storeId: string, bps: number): Promise<void> {
    await this.pool.query(
      `UPDATE stores SET commission_rate_bps = $2, updated_at = now() WHERE id = $1`,
      [storeId, bps],
    );
  }
}
