# WealthPulse v2

Personal multi-currency net worth tracker, historical FX vs. real-savings attribution engine, fast balance snapshot logger, and automated **PKO Bank Polski PSD2** expense ledger — built as a clean TypeScript monorepo ready for 1-click deployment on **Railway** (Node.js 22 + Railway PostgreSQL).

## Architecture & Stack

- **`shared/`**: Zod validation schemas, shared TypeScript interfaces, pure `'YYYY-MM-DD'` UTC-noon time-axis helpers, historical FX conversion & attribution math, recursive-descent inline math evaluator, Polish PKO remittance cleaner, and BLIK offset-netting cashflow math.
- **`server/`**: Node.js 22 + Express + Drizzle ORM (`drizzle-orm`, `drizzle-kit`, `pg`) + HMAC-SHA256 `HttpOnly` cookie session auth + 1h cached USD-base FX service + Enable Banking RS256 PSD2 PKO sync + `node-cron` + `@google/genai` (`gemini-2.5-flash`) Polish merchant categorizer & milestone analyzer + read-only idempotent `firebase-admin` Firestore migrator.
- **`client/`**: React 19 + Vite + TypeScript + Tailwind CSS v4 + Recharts + `react-day-picker` + `lucide-react` in a dark-first fintech aesthetic with full light/dark theme support and `tabular-nums` typography.

## Key Capabilities

1. **Zero Timezone / DST Bugs**: Snapshots are stored strictly as `'YYYY-MM-DD'` strings and plotted at UTC noon (`Date.UTC(y, m - 1, d, 12)`) on a proportional numeric time scale (`scale="time"`).
2. **Historical FX Attribution**: Every saved snapshot persists that day's USD-base FX rates (`PLN`, `EUR`, `UAH`, `USD`) and decomposes Net Worth changes between any two snapshots into **Real Savings** (`sum((bal_curr - bal_prev) * rate_prev)`) vs. **FX Impact**.
3. **Fast Snapshot Logger (`/update`)**: Carry-forward balances with staleness badges (`"Unchanged Xd"`), live `± delta` pills, opt-in **`PKO Live: X PLN [Apply]`** balance chip on your PKO-linked account, inline arithmetic (`12400 - 320`, `5000 + 125.50`, relative `+450`), and a `>15%` Net Worth spike Typo Guard confirmation modal.
4. **PKO Bank Polski PSD2 Sync & BLIK Offset Netting (`/expenses`)**:
   - Strict non-interference: PKO sync never creates or mutates rows in `snapshots` or `snapshot_balances`.
   - RS256 JWT Enable Banking client (`179d` → `89d` consent fallback, active `PLN` account selection, paginated booked-only transaction sync, optional daily `30 5 * * *` UTC cron).
   - User substring rules + 30-row batched `gemini-2.5-flash` Polish merchant categorizer (with deterministic Polish keyword fallback), never re-billing existing rows or overwriting manual overrides.
   - **BLIK Offset Netting**: Refunds and friend-splits (`direction: 'offset'`) net directly against spending and category totals without inflating income.
5. **Read-Only Idempotent Firestore Importer**: Safely imports `/users/{uid}`, `/categories`, `/snapshots`, `/debts`, and `/milestones` from a named Firestore database (`getFirestore(app, FIRESTORE_DATABASE_ID)`) inside a single PostgreSQL upsert transaction.
6. **Spending Intelligence & Cross-Wealth Bridges**: Monthly Pace ("Burn Curve") with 3-month historical baseline & EOM projection, Daily Spend Calendar Heatmap with zero-spend day tracking, Cashflow vs. Category Stacked Monthly Trend, Recurring & Subscriptions Detector, Liquid Runway KPI, Wealth ↔ Spending Reconciliation Bridge, and global `Cmd/Ctrl + K` merchant & snapshot search.

## Scripts

- `npm run dev` — Run Express API and Vite dev server concurrently
- `npm run build` — Build React SPA into `client/dist` and compile Express server into `server/dist`
- `npm start` — Bind Express to `0.0.0.0:${PORT || 8080}`, run Drizzle SQL migrations, mount `/api/*` and `/auth/callback`, and serve `client/dist`
- `npm run lint` — Full TypeScript typecheck (`tsc --noEmit`) across `shared`, `server`, `client`, and `tests`
- `npm test` — Run `vitest run` test suite
- `npm run db:generate` — Generate Drizzle SQL migrations from `server/src/db/schema.ts`

## Deploying to Railway

1. Create a **Railway** project with a **PostgreSQL** service and connect this GitHub repository (`railway.json` is preconfigured with `npm run build`, `npm start`, and `/api/health`).
2. Configure environment variables on the web service:
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`
   - `ADMIN_PASSWORD` (or `ADMIN_PASSWORD_HASH` in `scrypt:<saltHex>:<keyHex>` format)
   - `SESSION_SECRET` (random 64-character hex string)
   - *(Optional — PKO Bank Polski PSD2 via Enable Banking)*:
     - `ENABLE_BANKING_APP_ID`
     - `ENABLE_BANKING_PRIVATE_KEY` (PEM with literal newlines, escaped `\n`, or base64)
     - `ENABLE_BANKING_REDIRECT_URL` = `https://<your-railway-domain>/auth/callback`
     - `ENABLE_INTERNAL_CRON` = `true`
   - *(Optional — Gemini AI)* `GEMINI_API_KEY`
   - *(Optional — Firestore Migration)* `FIREBASE_SERVICE_ACCOUNT_JSON`, `FIRESTORE_DATABASE_ID`, `FIREBASE_USER_UID`