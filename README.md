# store-service

Phase 1 service of the multi-vendor microservice e-commerce platform.
Independent repo / independent database / independent deploy.

## Responsibilities
- Store creation and seller onboarding (application -> platform approval).
- Store members with store-scoped roles: `owner`, `manager`, `staff`,
  `delivery`. A user can be owner of one store and staff of another.
- Commission rate per store (basis points), set by platform admin only.
- The **store-scope check** (`src/rbac/store-scope.ts`): every store-scoped
  action must prove the actor is a member of *that* store with a role that
  holds the required `resource:action` permission. Other services receive
  the verified memberships via gateway-issued claims and re-check scope.

## Run locally
```bash
cp .env.example .env
npm install
psql "$DATABASE_URL" -f migrations/001_init.sql
npm run dev            # health: GET http://localhost:8083/healthz
```

## Rules
- Parameterized SQL only (`$1` placeholders).
- Events (`store.created`, `store.approved`, `store.member.added`, ...)
  through the transactional outbox.
- No secrets in code; configuration via environment only.

## gRPC + events
- gRPC server: StoreService (contracts/store.proto) on `0.0.0.0:GRPC_PORT` (default 50053); vendored
  contracts in `contracts/` (master repo is source of truth, re-sync copies).
- Caller identity via metadata: `x-user-id`, `x-permissions`, `x-store-ids`,
  `x-roles` (comma-separated). RBAC/ownership/store-scope enforced in the
  service layer; errors map to NOT_FOUND / INVALID_ARGUMENT /
  PERMISSION_DENIED / ALREADY_EXISTS / FAILED_PRECONDITION / INTERNAL.
- Events: transactional outbox relay polls every `OUTBOX_POLL_MS` (default
  2000) and publishes to RabbitMQ topic exchange `platform.events`
  (routing key = event type) when `RABBITMQ_URL` is set; unset means a
  no-op logger publisher. `EVENT_TRANSPORT=memory` selects the in-memory
  transport used by tests.
- Without `DATABASE_URL` the service boots standalone with in-memory
  repositories (dev/test only). With Postgres, apply both migrations:
  `psql "$DATABASE_URL" -f migrations/001_init.sql -f migrations/002_grpc_fields.sql`
- Tests: `npm test` (in-process gRPC server on an ephemeral port + real
  client, plus publisher/outbox-relay tests with a fake transport).
