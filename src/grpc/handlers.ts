import * as grpc from "@grpc/grpc-js";
import type { Store, StoreMember, StoreStatus } from "../domain/store.js";
import { effectivePermissions, type StoreService } from "../service/store-service.js";
import {
  callerFromMetadata,
  paginationResponse,
  parsePagination,
  unixSeconds,
} from "./context.js";
import { unary, validation } from "./errors.js";
import { loadProto } from "./proto.js";

// gRPC handlers for every rpc in contracts/store.proto.

type Req = Record<string, any>;

const STATUS_TO_PROTO: Record<StoreStatus, string> = {
  pending_review: "STORE_STATUS_PENDING",
  active: "STORE_STATUS_ACTIVE",
  suspended: "STORE_STATUS_SUSPENDED",
  closed: "STORE_STATUS_CLOSED",
};

function fromProtoStatus(status: string | undefined): StoreStatus | undefined {
  switch (status) {
    case "STORE_STATUS_PENDING":
      return "pending_review";
    case "STORE_STATUS_ACTIVE":
      return "active";
    case "STORE_STATUS_SUSPENDED":
      return "suspended";
    case "STORE_STATUS_CLOSED":
      return "closed";
    default:
      return undefined;
  }
}

function toProtoStore(s: Store) {
  return {
    storeId: s.id,
    ownerUserId: s.ownerUserId,
    name: s.name,
    slug: s.slug,
    description: s.description ?? "",
    logoUrl: s.logoUrl ?? "",
    bannerUrl: s.bannerUrl ?? "",
    status: STATUS_TO_PROTO[s.status],
    commissionBasisPoints: s.commissionRateBps,
    contactEmail: s.contactEmail,
    contactPhone: s.contactPhone,
    address: s.address,
    createdAt: unixSeconds(s.createdAt),
    updatedAt: unixSeconds(s.updatedAt),
  };
}

function toProtoMember(m: StoreMember) {
  return {
    storeId: m.storeId,
    userId: m.userId,
    // Proto Role has no owner/manager/delivery: owner is the seller.
    role: m.role === "owner" ? "ROLE_SELLER" : "ROLE_STORE_STAFF",
    permissions: effectivePermissions(m),
    joinedAt: unixSeconds(m.joinedAt),
  };
}

const patchField = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

export function createStoreGrpcServer(service: StoreService): grpc.Server {
  const definition = loadProto("store.proto").platform.v1.StoreService;
  const server = new grpc.Server();
  server.addService(definition.service, {
    createStore: unary(async (req: Req, call) =>
      toProtoStore(
        await service.createStore(callerFromMetadata(call.metadata), {
          ownerUserId: req.ownerUserId || undefined,
          name: req.name ?? "",
          slug: req.slug || undefined,
          description: req.description || undefined,
          contactEmail: req.contactEmail || undefined,
          contactPhone: req.contactPhone || undefined,
          address: req.address || undefined,
        }),
      ),
    ),
    getStore: unary(async (req: Req, call) =>
      toProtoStore(await service.getStore(callerFromMetadata(call.metadata), req.storeId)),
    ),
    getStoreBySlug: unary(async (req: Req, call) =>
      toProtoStore(
        await service.getStoreBySlug(callerFromMetadata(call.metadata), req.slug),
      ),
    ),
    updateStore: unary(async (req: Req, call) =>
      toProtoStore(
        await service.updateStore(
          callerFromMetadata(call.metadata),
          req.storeId,
          req.actorUserId || undefined,
          {
            name: patchField(req.name),
            description: patchField(req.description),
            logoUrl: patchField(req.logoUrl),
            bannerUrl: patchField(req.bannerUrl),
            contactEmail: patchField(req.contactEmail),
            contactPhone: patchField(req.contactPhone),
            address: patchField(req.address),
          },
        ),
      ),
    ),
    listStores: unary(async (req: Req, call) => {
      const page = parsePagination(req.pagination);
      const { stores, total } = await service.listStores(callerFromMetadata(call.metadata), {
        search: req.search || undefined,
        status: fromProtoStatus(req.status),
        ownerUserId: req.ownerUserId || undefined,
        page,
      });
      return { stores: stores.map(toProtoStore), pagination: paginationResponse(page, total) };
    }),
    updateStoreStatus: unary(async (req: Req, call) => {
      const status = fromProtoStatus(req.status);
      if (!status) throw validation("status is required");
      return toProtoStore(
        await service.updateStoreStatus(callerFromMetadata(call.metadata), req.storeId, status),
      );
    }),
    addStoreMember: unary(async (req: Req, call) =>
      toProtoMember(
        await service.addStoreMember(callerFromMetadata(call.metadata), {
          storeId: req.storeId,
          actorUserId: req.actorUserId || undefined,
          userId: req.userId,
          permissions: req.permissions ?? [],
        }),
      ),
    ),
    removeStoreMember: unary(async (req: Req, call) => {
      await service.removeStoreMember(callerFromMetadata(call.metadata), {
        storeId: req.storeId,
        actorUserId: req.actorUserId || undefined,
        userId: req.userId,
      });
      return {};
    }),
    listStoreMembers: unary(async (req: Req, call) => ({
      members: (
        await service.listStoreMembers(callerFromMetadata(call.metadata), req.storeId)
      ).map(toProtoMember),
    })),
    checkStoreAccess: unary(async (req: Req, call) => {
      const { allowed, member } = await service.checkStoreAccess(
        callerFromMetadata(call.metadata),
        { storeId: req.storeId, userId: req.userId, permission: req.permission || undefined },
      );
      return { allowed, member: member ? toProtoMember(member) : undefined };
    }),
  });
  return server;
}
