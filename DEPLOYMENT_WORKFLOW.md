# OnTime Safe Deployment & Database Protection Workflow

This guide defines how **development** and **production** are strictly separated so future code or database changes never overwrite, corrupt, or delete live customer data.

---

## 1. Environment & Database Separation

| Environment | Git Branch | Hosting | Neon PostgreSQL Branch | WhatsApp Mode |
| :--- | :--- | :--- | :--- | :--- |
| **Development / Local** | `develop` *(or `feat/...`)* | Local machine (`localhost:3000`) | Neon **`dev`** (`ep-delicate-mode-...`) | Local `/simulator` (dry-run — never touches live WhatsApp) |
| **Production (Live)** | **`main`** | Render (`ontime-salon-booking.onrender.com`) | Neon **`production`** | Live Baileys *(future: Meta Cloud API)* |

**Rule:** Local `.env` must **ONLY** contain the Neon **`dev`** connection string. On startup, `config/db.js` prints `env` and `host` (without passwords) so you can immediately verify which database branch you are connected to.

---

## 2. Built-In Technical Safeguards (Zero Data Loss)

1. **Forward-Only Tracked Migrations (`schema_migrations` table in `scripts/migrate-all.js`):**
   - Every applied `.sql` migration file and its SHA-256 checksum is recorded in `schema_migrations`.
   - Already-applied migrations are **never re-run** on subsequent deploys.
   - Each new migration executes inside a PostgreSQL transaction (`BEGIN ... COMMIT / ROLLBACK`), so a failed migration automatically rolls back cleanly.
2. **Automatic Destructive SQL Blocker (`scripts/migrate-all.js`):**
   - Before running any new migration, the runner scans the SQL and **blocks** `DROP TABLE`, `DROP COLUMN`, `DROP SCHEMA`, `DROP DATABASE`, `TRUNCATE`, and `DELETE FROM`.
   - Never edit or delete an old migration file — always add a new additive `sql/migration_<feature>.sql` file using `CREATE TABLE IF NOT EXISTS` or `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`.
3. **Production Reset Lock (`scripts/migrate-db-reset.js`):**
   - Permanently blocked whenever `NODE_ENV=production`, `APP_ENV=production`, or running on Render.
   - Even locally on `dev`, requires the explicit flag `--confirm-reset-dev`.
4. **Instant Offline Snapshots (`npm run db:backup`):**
   - Exports all core tables (`tenants`, `services`, `appointments`, `clients`, `subscriptions`, `subscription_fees`, `revenue_records`, `system_settings`, `super_admins`, `schema_migrations`) to a timestamped JSON file in `backups/` (gitignored).
   - In addition, Neon retains automatic point-in-time recovery (PITR) history on your `production` branch.

---

## 3. Safe Feature Rollout Checklist (Every Release)

1. **Work on `develop` (never commit experiments straight to `main`):**
   ```bash
   git checkout develop
   git pull origin develop
   ```
2. **Add only additive SQL migrations:**
   - Create `sql/migration_<your_change>.sql` using `ADD COLUMN IF NOT EXISTS` / `CREATE TABLE IF NOT EXISTS` with safe defaults.
   - Append it to the **bottom** of the `migrations` array in `scripts/migrate-all.js`.
3. **Test against the Neon `dev` branch locally:**
   - Run `npm run migrate:all` and test end-to-end in `http://localhost:3000/simulator` and `/admin/login`.
4. **Snapshot before promoting major changes (optional extra safety):**
   ```bash
   npm run db:backup
   ```
5. **Release to Production (`main`) with Semantic Versioning:**
   - Update `CHANGELOG.md` and `package.json` (`MAJOR.MINOR.PATCH`).
   - Merge `develop` → `main`, tag (`git tag -a vX.Y.Z -m "..."`), and push `main` + tag.
   - Render auto-deploys **`main`** and applies only the newly added migration(s) cleanly without touching existing salon data.
6. **Instant Rollback if Needed:**
   - In Render → **Deploys**, click **Rollback** on the previous healthy deploy (because migrations are additive, rolling back code stays compatible with the database!).
