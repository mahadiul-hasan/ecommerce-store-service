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
