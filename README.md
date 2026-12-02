# Reconcile

**Offline-first bank reconciliation and cash-position workbench** for finance teams that receive
bank statements as e-banking exports and must reconcile several accounts and currencies, often
from branches with intermittent connectivity. Clerks import statements, record cash-book entries
and accept auto-match proposals offline; a treasurer signs off and locks the period.

## Features

* **Statement import with integrity checks** - paste CSV rows (`date,amount,reference,description`);
  `opening + movements = closing` and the opening must continue the previous statement's closing.
  Lines cannot be dated after the statement end, and statements are numbered gap-free per account.
* **Cash book** - receipts, payments and signed adjustments (bank fees, interest) with sign rules
  enforced by a database `CHECK` constraint.
* **Three-pass auto-matching engine** (`packages/shared/src/recon.ts`), run on-device:
  1. `EXACT_REF` - same amount and same normalised reference (case, punctuation and leading zeros ignored);
  2. `AMOUNT_DATE` - same amount inside a date window, only when there is exactly one candidate on *both* sides;
  3. `GROUP_SUM` - one bank line explained by up to four book entries (bounded subset-sum), e.g. a
     deposit slip that bundles several receipts.
  No item is ever used twice, and ambiguous matches are left for a human.
* **Manual many-to-many matching** - the server re-checks that both sides still exist, are unmatched,
  belong to the same account and sum to exactly the same amount.
* **Two-sided reconciliation** - balance per bank + deposits in transit + unpresented payments must
  equal balance per book + unrecorded bank items, with a zero difference.
* **Four-eyes sign-off and period lock** - a clerk prepares, a different treasurer approves. Approval
  recomputes the summary (it fails if anything moved since preparation) and locks the account up to
  the statement date: no new entries, matches or unmatches in a reconciled period.
* **Cash position** - per account: last statement balance, book balance, items in transit and
  projected cleared balance (offline), plus server reports for cash position and open-item ageing.

## Domain commands

| Command | Rules enforced server-side |
| --- | --- |
| `bookEntry.record` | sign matches type, period not locked |
| `statement.import` | continuity, arithmetic, monotonic end date, gap-free numbering |
| `match.create` | items unmatched & same account, sums equal, period not locked |
| `match.undo` | period not locked |
| `reconciliation.prepare` | statement exists for the date, difference = 0 |
| `reconciliation.approve` | treasurer ≠ preparer, summary unchanged since preparation, locks the period |

## Data model (MariaDB)

`companies` → `bank_accounts` (masked `BANK_ACCOUNT_NUMBER` placeholder, `locked_until`) →
`statements` → `statement_lines`; `book_entries`; `matches` (referenced by both line tables);
`reconciliations` (JSON summary, preparer / approver).

## Sync scope

`X-Sync-Scope` = one or more **company codes** (e.g. `CO_001`). Roles: `TREASURY_CLERK`, `TREASURER`.

## Tech stack

| Layer | Choice |
| --- | --- |
| Language | TypeScript (strict) end to end |
| Web client | React 18, React Router, Vite, `vite-plugin-pwa` (Workbox) |
| Offline store | IndexedDB via Dexie (`dexie-react-hooks` live queries) |
| API | Node.js 20+, Express, Zod validation |
| Database | MariaDB 10.6+ (InnoDB, utf8mb4) via the official `mariadb` connector |
| Tests | Vitest (pure domain logic in `packages/shared`) |
| Tooling | npm workspaces, `tsx` for dev, `tsup` for server builds. **No Docker required.** |

## Offline-first sync model

```
 ┌──────────── Browser / PWA ─────────────┐          ┌──────────── API (Express) ────────────┐
 │ React UI ──reads──▶ IndexedDB (Dexie)  │          │ POST /api/sync/push                    │
 │    │                     ▲             │  push    │   for each command (in order):         │
 │    └─ command ─▶ outbox ─┼─────────────┼────────▶ │   • idempotency check (mutationId)     │
 │       (+ optimistic row) │             │          │   • Zod validation + domain rules      │
 │                          │  pull       │          │   • write rows in ONE transaction      │
 │       change log ────────┴─────────────┼◀──────── │   • append snapshots to change log     │
 └────────────────────────────────────────┘          │ GET /api/sync/pull?since=<seq>         │
                                                     └──────────────── MariaDB ───────────────┘
```

* **Commands, not row diffs.** The client queues intent (`entity.op` + payload) in an outbox. The
  server is the source of truth and re-validates every command against current state, so
  business invariants hold even when devices were offline for days.
* **Exactly-once.** Every command carries a client-generated UUID `mutationId`; replays return the
  stored result (`sync_mutations` table), so flaky networks never double-post.
* **Optimistic UI.** Screens write a provisional row flagged `_pending` in the same Dexie
  transaction as the outbox entry. The authoritative snapshot from the change log replaces it.
* **Rejections are visible.** A command that breaks a rule is marked `rejected`/`conflict` and shown
  on the **Sync** screen where the operator can retry or discard it (discard removes the
  optimistic row).
* **Partitioned pull.** Change-log rows carry an optional `scope` (see below); a device only
  pulls the partitions listed in its `X-Sync-Scope` header.
* **Resilient loop.** Sync runs on start, on `online`/`visibilitychange`, every 15 s, with
  exponential backoff (max 5 min) on failure. The service worker precaches the app shell and
  never caches `/api` traffic.

## Getting started (no Docker)

Prerequisites: **Node.js ≥ 20.11** and a local or remote **MariaDB ≥ 10.6** server.

```bash
# 1. install all workspaces
npm install

# 2. configure the API (replace every CAPITALISED placeholder)
cp apps/server/.env.example apps/server/.env

# 3. create the database (if needed) and apply migrations
npm run db:migrate

# 4. load demo reference data (placeholders only, no real data)
npm run db:seed

# 5. start API (http://localhost:4000) + web app (http://localhost:5173)
npm run dev
```

The MariaDB user configured in `.env` needs `CREATE`, `ALTER`, `INDEX`, `SELECT`, `INSERT`,
`UPDATE`, `DELETE` on the `reconcile` schema (plus `CREATE` on the server the first time, if the
migrator should create the database for you).

### Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | API with hot reload (`tsx watch`) + Vite dev server with `/api` proxy |
| `npm run build` | Bundles the API to `apps/server/dist` and the PWA to `apps/web/dist` |
| `npm run typecheck` | `tsc --noEmit` in every workspace |
| `npm test` | Vitest unit tests for the domain rules |
| `npm run db:migrate` | Applies `apps/server/migrations/*.sql` in order (checksummed) |
| `npm run db:seed` | Inserts placeholder reference data and publishes it to the change log |

Production: `npm run build`, then `node apps/server/dist/index.js` behind your reverse proxy,
and serve `apps/web/dist` as static files (with `/api` proxied to the Node process).

## Identity & security

This repository intentionally contains **no passwords, API keys, tokens or personal data**.

* The API expects to run **behind an identity-aware gateway** (OIDC proxy, mTLS, etc.) that
  verifies the user and injects `X-Actor-Id`, `X-Actor-Roles` and `X-Sync-Scope` from trusted
  claims. The web app's *Settings* screen lets you set these values for local development only.
* Records reference people and places by opaque codes (e.g. `OPERATOR_001`, `CUSTOMER_REF`).
  Any field that could hold personal data in a real deployment is represented by a
  CAPITALISED placeholder such as `ORG_NAME`, `CONTACT_PHONE` or `SITE_ADDRESS`.
* All configuration lives in `apps/server/.env` (git-ignored); `.env.example` only holds
  placeholders.
* Helmet security headers, strict CORS allow-list, 1 MB JSON body limit, parameterised SQL
  everywhere, and an append-only command log (`sync_mutations`) that doubles as an audit trail.

## Repository layout

```
.
├── apps/
│   ├── server/                 # Express API
│   │   ├── migrations/         # Versioned MariaDB DDL (001_sync_core.sql, 002_*.sql…)
│   │   └── src/
│   │       ├── db/             # pool, migrator, seed
│   │       ├── domain/         # command handlers (business rules, transactions)
│   │       ├── http/           # request context, error mapping
│   │       ├── routes/         # read-only/report endpoints
│   │       └── sync/           # push/pull engine + command registry
│   └── web/                    # React PWA
│       └── src/
│           ├── db/             # Dexie schema (local mirror + outbox)
│           ├── sync/           # sync manager, session headers
│           ├── pages/          # screens
│           └── components/
├── packages/
│   └── shared/                 # Zod schemas + pure domain logic used by both sides (unit-tested)
├── .github/workflows/ci.yml    # typecheck, test, build
└── LICENSE                     # MIT
```

## License

[MIT](./LICENSE) © 2026 benikalonga. Free to use, copy, modify, merge, publish, distribute, sublicense and sell, for any purpose, provided the copyright and licence notice are kept.

