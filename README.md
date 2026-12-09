# NBHL Member Savings & Financial Management Portal

Official member passbook, deposit ledger, and board administration portal for **Nijo Bhumi Housing Ltd (NBHL)**.

## Architecture
- **Frontend**: React 19, Vite, Tailwind CSS (`src/App.tsx`, `src/lib/api.ts`)
- **Backend API**: Self-contained Express REST API & Vercel Serverless Function (`api/index.ts`)
- **Shared Database**: Centralized PostgreSQL (`schema.sql`, connection pool inside `api/index.ts`) — works with Supabase PostgreSQL, Neon, or Vercel Postgres
- **Real-Time Sync**: Zero `localStorage` data storage, `Cache-Control: no-store` on all `/api/*` responses, and automatic refresh on screen resume/focus/reconnect for web and mobile wrappers.

---

## Step-by-Step Setup (Supabase / Neon + Vercel + Mobile Wrapper)

### 1. Create a Shared PostgreSQL Database (Supabase or Neon)
1. Create a project in [Supabase](https://supabase.com) (or [Neon](https://neon.tech)).
2. Open the **SQL Editor** and run the contents of `schema.sql` (the API also runs `CREATE TABLE IF NOT EXISTS` safely on first request).
3. Copy your PostgreSQL connection string:
   - **Supabase**: Project Settings → Database → **Connection pooling (Transaction or Session pooler URI)** (`postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:6543/postgres` or port `5432`).
   - **Neon**: Connection Details → Pooled connection string (`postgresql://...sslmode=require`).

### 2. Configure Vercel Environment Variables
In your Vercel Project → **Settings → Environment Variables**, add:

| Variable | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | **Yes** | Your Supabase / Neon PostgreSQL pooled connection URI |
| `INITIAL_SUPERADMIN_USERNAME` | Optional | Initial Super Admin username (only used if DB has no Super Admin yet) |
| `INITIAL_SUPERADMIN_PASSWORD` | Optional | Initial Super Admin password (if omitted, the Super Admin tab shows a one-time setup form on first launch) |
| `INITIAL_ADMIN_USERNAME` | Optional | Optional initial Board Admin username |
| `INITIAL_ADMIN_PASSWORD` | Optional | Optional initial Board Admin password |
| `ALLOWED_ORIGINS` | Optional | Comma-separated origins if your mobile wrapper loads from a custom domain |
| `VITE_API_BASE_URL` | Optional | Leave blank when the mobile wrapper loads your Vercel URL directly. Set to `https://your-app.vercel.app` only if your mobile wrapper bundles static files locally. |

### 3. Deploy to Vercel from GitHub
1. Push your updated code to GitHub.
2. Vercel auto-builds with `npm run build` and serves `dist/` + `/api/index`.
3. Verify `https://<your-vercel-domain>/api/health` returns `{"status":"ok"}`.
4. Open the app, sign in (or complete the one-time Super Admin setup if starting with an empty database), provision Board Admins, enroll Members, and log deposits — all changes sync immediately across web and mobile views.

---

## Local Development
```bash
npm install
cp .env.example .env
# Add your DATABASE_URL to .env
npm run dev
```
Open `http://localhost:3000`.
