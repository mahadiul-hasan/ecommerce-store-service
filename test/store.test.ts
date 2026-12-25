import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import * as grpc from "@grpc/grpc-js";
import { MemoryEventPublisher } from "../src/events/publisher.js";
import { createStoreGrpcServer } from "../src/grpc/handlers.js";
import { InMemoryStoreRepository } from "../src/repository/in-memory-store-repository.js";
import { StoreService } from "../src/service/store-service.js";
import { asUser, startTestClient, type TestClient } from "./support.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const STAFF = "22222222-2222-4222-8222-222222222222";
const OUTSIDER = "33333333-3333-4333-8333-333333333333";
const ADMIN = "99999999-9999-4999-8999-999999999999";

let client: TestClient;
let publisher: MemoryEventPublisher;
let storeId: string;

before(async () => {
  publisher = new MemoryEventPublisher();
  const service = new StoreService(new InMemoryStoreRepository(), publisher, {
    publishDirect: true,
    defaultCommissionBps: 1000,
  });
  client = await startTestClient(createStoreGrpcServer(service), "store.proto", "StoreService");
});
after(async () => client.close());

const codeOf = (err: unknown) => (err as grpc.ServiceError).code;

describe("StoreService gRPC", () => {
  test("happy path: create store (pending), owner can read it, event published", async () => {
    const store = await client.call(
      "createStore",
      {
        ownerUserId: OWNER,
        name: "Rangpur Gadgets",
        contactEmail: "shop@example.com",
        contactPhone: "01700000000",
        address: "Station Road, Rangpur",
      },
      asUser(OWNER),
    );
    storeId = store.storeId;
    assert.equal(store.slug, "rangpur-gadgets");
    assert.equal(store.status, "STORE_STATUS_PENDING");
    assert.equal(store.commissionBasisPoints, 1000);
    const fetched = await client.call("getStore", { storeId }, asUser(OWNER));
    assert.equal(fetched.name, "Rangpur Gadgets");
    const bySlug = await client.call(
      "getStoreBySlug",
      { slug: "rangpur-gadgets" },
      asUser(OWNER),
    );
    assert.equal(bySlug.storeId, storeId);
    const event = publisher.events.find((e) => e.eventType === "store.created");
    assert.ok(event);
    assert.deepEqual(event.payload, {
      storeId,
      ownerUserId: OWNER,
      name: "Rangpur Gadgets",
      slug: "rangpur-gadgets",
      status: "pending",
    });
  });

  test("conflict: duplicate slug is ALREADY_EXISTS", async () => {
    await assert.rejects(
      client.call(
        "createStore",
        { ownerUserId: OWNER, name: "Copy", slug: "rangpur-gadgets" },
        asUser(OWNER),
      ),
      (err: unknown) => codeOf(err) === grpc.status.ALREADY_EXISTS,
    );
  });

  test("permission denial: outsider cannot update, list members, or approve", async () => {
    await assert.rejects(
      client.call(
        "updateStore",
        { storeId, actorUserId: OUTSIDER, name: "Hijacked" },
        asUser(OUTSIDER),
      ),
      (err: unknown) => codeOf(err) === grpc.status.PERMISSION_DENIED,
    );
    await assert.rejects(
      client.call("listStoreMembers", { storeId }, asUser(OUTSIDER)),
      (err: unknown) => codeOf(err) === grpc.status.PERMISSION_DENIED,
    );
    await assert.rejects(
      client.call(
        "updateStoreStatus",
        { storeId, status: "STORE_STATUS_ACTIVE" },
        asUser(OWNER),
      ),
      (err: unknown) => codeOf(err) === grpc.status.PERMISSION_DENIED,
    );
    // Pending store is invisible to outsiders.
    await assert.rejects(
      client.call("getStore", { storeId }, asUser(OUTSIDER)),
      (err: unknown) => codeOf(err) === grpc.status.NOT_FOUND,
    );
  });

  test("not found: unknown store", async () => {
    await assert.rejects(
      client.call(
        "getStore",
        { storeId: "44444444-4444-4444-8444-444444444444" },
        asUser(ADMIN, { "x-roles": "admin" }),
      ),
      (err: unknown) => codeOf(err) === grpc.status.NOT_FOUND,
    );
  });

  test("members: add staff, check access, staff scope, remove member", async () => {
    const member = await client.call(
      "addStoreMember",
      {
        storeId,
        actorUserId: OWNER,
        userId: STAFF,
        permissions: ["store:read", "product:create"],
      },
      asUser(OWNER),
    );
    assert.equal(member.role, "ROLE_STORE_STAFF");
    assert.deepEqual(member.permissions, ["store:read", "product:create"]);

    const allowed = await client.call(
      "checkStoreAccess",
      { storeId, userId: STAFF, permission: "product:create" },
      asUser(OWNER),
    );
    assert.equal(allowed.allowed, true);
    assert.equal(allowed.member.userId, STAFF);
    const denied = await client.call(
      "checkStoreAccess",
      { storeId, userId: STAFF, permission: "product:delete" },
      asUser(OWNER),
    );
    assert.equal(denied.allowed, false);
    const outsider = await client.call(
      "checkStoreAccess",
      { storeId, userId: OUTSIDER, permission: "store:read" },
      asUser(OWNER),
    );
    assert.equal(outsider.allowed, false);

    const { members } = await client.call("listStoreMembers", { storeId }, asUser(STAFF));
    assert.equal(members.length, 2);

    // Staff without store:update cannot update the store.
    await assert.rejects(
      client.call(
        "updateStore",
        { storeId, actorUserId: STAFF, name: "Staff Rename" },
        asUser(STAFF),
      ),
      (err: unknown) => codeOf(err) === grpc.status.PERMISSION_DENIED,
    );
    // Owner cannot be removed.
    await assert.rejects(
      client.call(
        "removeStoreMember",
        { storeId, actorUserId: OWNER, userId: OWNER },
        asUser(OWNER),
      ),
      (err: unknown) => codeOf(err) === grpc.status.FAILED_PRECONDITION,
    );

    await client.call(
      "removeStoreMember",
      { storeId, actorUserId: OWNER, userId: STAFF },
      asUser(OWNER),
    );
    const after = await client.call("listStoreMembers", { storeId }, asUser(OWNER));
    assert.equal(after.members.length, 1);
  });

  test("admin approves store; then it is publicly listed and readable", async () => {
    const approved = await client.call(
      "updateStoreStatus",
      { storeId, status: "STORE_STATUS_ACTIVE", reason: "documents ok" },
      asUser(ADMIN, { "x-roles": "admin" }),
    );
    assert.equal(approved.status, "STORE_STATUS_ACTIVE");

    const updated = await client.call(
      "updateStore",
      { storeId, actorUserId: OWNER, description: "Gadgets and more" },
      asUser(OWNER),
    );
    assert.equal(updated.description, "Gadgets and more");

    const { stores, pagination } = await client.call(
      "listStores",
      { pagination: { page: 1, pageSize: 10 }, search: "rangpur" },
      asUser(OUTSIDER),
    );
    assert.equal(stores.length, 1);
    assert.equal(String(pagination.totalItems), "1");
    const fetched = await client.call("getStore", { storeId }, asUser(OUTSIDER));
    assert.equal(fetched.status, "STORE_STATUS_ACTIVE");
  });
});
