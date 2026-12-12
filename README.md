# WealthPulse v2

Personal multi-currency net worth tracker, historical FX vs. real-savings attribution engine, and fast balance snapshot logger — built as a clean TypeScript monorepo ready for 1-click deployment on **Railway** (Node.js 22 + Railway PostgreSQL).

## Architecture & Stack

- **`shared/`**: Zod validation schemas, shared TypeScript interfaces, pure `'YYYY-MM-DD'` UTC-noon time-axis helpers, historical FX conversion & attribution math, and a recursive-descent inline math evaluator.
- **`server/`**: Node.js 22 + Express + Drizzle ORM (`drizzle-orm`, `drizzle-kit`, `pg`) + HMAC-SHA256 `HttpOnly` cookie session auth + 1h cached USD-base FX service + read-only idempotent `firebase-admin` Firestore migrator + `@google/genai` (`gemini-2.5-flash`) milestone velocity analyzer.
- **`client/`**: React 19 + Vite + TypeScript + Tailwind CSS v4 + Recharts + `react-day-picker` + `lucide-react` in a dark-first fintech aesthetic with full light/dark theme support and `tabular-nums` typography.

## Key Capabilities (Milestone 1)

1. **Zero Timezone / DST Bugs**: Snapshots are stored strictly as `'YYYY-MM-DD'` strings and plotted at UTC noon (`Date.UTC(y, m - 1, d, 12)`) on a proportional numeric time scale (`scale="time"`).
2. **Historical FX Attribution**: Every saved snapshot persists that day's USD-base FX rates (`PLN`, `EUR`, `UAH`, `USD`) and decomposes Net Worth changes between any two snapshots into **Real Savings** (`sum((bal_curr - bal_prev) * rate_prev)`) vs. **FX Impact**.
3. **Fast Snapshot Logger (`/update`)**: Carry-forward balances with staleness badges (`"Unchanged Xd"`), live `± delta` pills, inline arithmetic (`12400 - 320`, `5000 + 125.50`, relative `+450`), and a `>15%` Net Worth spike Typo Guard confirmation modal.
4. **Read-Only Idempotent Firestore Importer**: Safely imports `/users/{uid}`, `/categories`, `/snapshots`, `/debts`, and `/milestones` from a named Firestore database (`getFirestore(app, FIRESTORE_DATABASE_ID)`) inside a single PostgreSQL upsert transaction.
5. **Global Shortcuts & Command Palette**:
   - `Cmd/Ctrl + K` — Open Command Palette
   - `N` — Jump to Daily Snapshot Logger (`/update`)
   - `B` — Toggle Privacy Blur
   - `C` — Cycle Base Display Currency (`PLN` → `USD` → `EUR` → `UAH`)

## Local Development

1. Copy `.env.example` to `.env` and configure `DATABASE_URL`, `ADMIN_PASSWORD`, and `SESSION_SECRET`:
   ```bash
   cp .env.example .env
   npm install
   ```
2. Start the backend (`tsx watch`) and frontend (`vite`) concurrently:
   ```bash
   npm run dev
   ```
    Drizzle SQL migrations in `server/drizzle/` run automatically when the server starts.

## Scripts

- `npm run dev` — Run Express API and Vite dev server concurrently
- `npm run build` — Build React SPA into `client/dist` and compile Express server into `server/dist`
- `npm start` — Bind Express to `0.0.0.0:${PORT || 8080}`, run Drizzle SQL migrations, mount `/api/*`, and serve `client/dist`
- `npm run lint` — Full TypeScript typecheck (`tsc --noEmit`) across `shared`, `server`, and `client`
- `npm test` — Run `vitest run` test suite
- `npm run db:generate` — Generate Drizzle SQL migrations from `server/src/db/schema.ts`

## Deploying to Railway

1. Create a new **Railway** project with a **PostgreSQL** service and connect this GitHub repository (`railway.json` is preconfigured with `npm run build`, `npm start`, and `/api/health`).
2. Set environment variables on the web service:
   - `DATABASE_URL` = `${{Postgres.DATABASE_URL}}`
   - `ADMIN_PASSWORD` (or `ADMIN_PASSWORD_HASH` in `scrypt:<saltHex>:<keyHex>` format)
   - `SESSION_SECRET` (random 64-character hex string)
   - *(Optional)* `FIREBASE_SERVICE_ACCOUNT_JSON`, `FIRESTORE_DATABASE_ID` (e.g. `ai-studio-413a59c0-ea42-4a13-8b18-6ce1c17ffe7e`), `FIREBASE_USER_UID`
   - *(Optional)* `GEMINI_API_KEY`