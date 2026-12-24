# OnTime — Tech Stack, Server Sizing & Unit Economics Guide

> **Purpose:** Complete technical architecture inventory of the **OnTime** WhatsApp multi-tenant salon booking platform, paired with verified server sizing, **WhatsApp Business Cloud API** monthly cost modeling (Zimbabwe / Rest of Africa rates), and a concrete financial plan to hit **at least $250/month in net profit** at a **$10/month** customer subscription.
>
> **Last audited:** December 2026 (against actual repository source code & late-2026 Meta / cloud provider rate cards).

---

## 1. Executive Summary (Quick Answer)

If you charge **$10/month per salon** and migrate to the official **Meta WhatsApp Cloud API** (direct integration — **not** via Twilio):

| Metric | Value (Typical Salon: ~60 bookings/mo) | Value (Optimized Flow w/ WhatsApp Flows) |
| :--- | :--- | :--- |
| **Subscription Price** | $10.00 / salon / month | $10.00 / salon / month |
| **Meta WhatsApp API Cost / Salon** | **~$2.26 / month** (~564 outbound msgs × $0.004) | **~$1.12 / month** (~280 outbound msgs × $0.004) |
| **Gross Profit / Salon (before server)** | **$7.74 / month** (77.4% margin) | **$8.88 / month** (88.8% margin) |
| **Recommended Server + DB Cost** | **$7 – $15 / month** (always-on, handles 200+ salons) | **$7 – $15 / month** |
| **Break-Even Point** | **2 paying salons** | **2 paying salons** |
| **Paying Salons Needed for $250+ Net Profit** | **34 – 35 paying salons** *(~38–40 incl. free-trial buffer)* | **29 – 30 paying salons** *(~33 incl. free-trial buffer)* |
| **Estimated Monthly WhatsApp Bill at Target** | **~$73 – $82 / month** (for 34–38 salons) | **~$29 – $33 / month** (for 29–33 salons) |

### Key Strategic Takeaways
1. **Server costs are tiny ($7–$15/mo):** OnTime is a lightweight Node.js + PostgreSQL monolith with minimal CPU/RAM overhead. A single **1–2 vCPU / 1–2 GB RAM** always-on server can comfortably host **200–500 salons** without scaling out.
2. **WhatsApp API is your primary variable cost — DO NOT use Twilio:** Twilio adds **$0.005 per inbound AND outbound message** on top of Meta's fees. For a typical 60-booking/month salon, Twilio costs **~$7.13/salon/mo** (leaving only $2.87 profit and losing money on busy salons). Connecting **directly to Meta's WhatsApp Cloud API** cuts messaging costs by **~68%** to **~$2.26/salon/mo**.
3. **Phased Provider Rollout:** Keep using the built-in **Baileys** provider ($0 API cost) for your first **1–10 salons** while proving product-market fit, then switch to **Direct Meta Cloud API** before scaling past 15 salons to eliminate the risk of a single WhatsApp ban shutting down all paying customers.
4. **Do NOT use Free Tiers for Production:** Render Free spins down after 15 minutes (causing 30–50s cold starts that time out Meta webhooks and miss scheduled `node-cron` reminders), and Supabase Free pauses after 7 days of inactivity.

---

## 2. Complete Project Tech Stack

> **Audit Note:** Some older files and `README.md` reference Redis (`ioredis`) and `whatsapp-web.js` (Puppeteer). The table below reflects what is **actually active** in `package.json` and runtime code today, vs. legacy/unused files still present in the repo.

### 2.1 High-Level System Architecture

```mermaid
flowchart LR
    subgraph Users["WhatsApp Users (Harare / +263)"]
        C["Salon Clients"]
        O["Salon Owners"]
    end

    subgraph WA["Messaging Transport Layer"]
        B["Baileys WebSocket\n(Current Default)"]
        T["Twilio WhatsApp API\n(Supported, High Cost)"]
        M["Meta Cloud API\n(Recommended to Add)"]
    end

    subgraph App["OnTime Node.js Monolith (Express 4)"]
        WH["controllers/webhook.js\nState Router"]
        CC["controllers/client.js\nBooking & Reschedule"]
        AC["controllers/admin.js\nSalon Owner & PDF Export"]
        SCH["services/scheduler.js\nSlot Availability Engine"]
        CRON["node-cron Jobs\nDaily Digests & Expiry Alerts"]
        SESS["services/session.js\nIn-Memory Map (30m TTL)"]
        ADM["routes/superAdmin.js\nSSR Admin Web UI (/admin)"]
    end

    subgraph Data["Persistence Layer"]
        PG[("PostgreSQL\n10 Tables via pg Pool")]
        FS["Local Disk\ntemp/*.pdf"]
    end

    C <--> WA
    O <--> WA
    WA <--> WH
    WH --> CC & AC
    WH <--> SESS
    CC --> SCH
    CC & AC & SCH & CRON & ADM <--> PG
    CRON --> WA
    AC --> FS
```

### 2.2 Core Runtime & Backend Dependencies (`package.json`)

| Layer | Technology / Package | Version | Role in OnTime |
| :--- | :--- | :--- | :--- |
| **Runtime** | Node.js | `>=20.0.0` | JavaScript server runtime (`server.js`) |
| **Web Framework** | `express` | `^4.18.2` | HTTP routing (`/webhook`, `/admin`, `/simulator`, `/qr`, `/health`) |
| **Admin Sessions** | `express-session` | `^1.19.0` | Cookie-based Super Admin auth (`trust proxy` enabled for HTTPS proxies; currently default `MemoryStore`) |
| **Database Driver** | `pg` | `^8.11.3` | Raw SQL PostgreSQL connection pool (`max: 10`, auto-SSL detection, UTC timestamp parser override for OID `1114`) |
| **WhatsApp (Active Default)** | `@whiskeysockets/baileys` | `^7.2.4` | Lightweight WebSocket WhatsApp Multi-Device client (~60–90 MB RAM, no Chromium), with custom PostgreSQL auth persistence (`services/baileysAuthPostgres.js`) |
| **WhatsApp (Secondary)** | `twilio` | `^4.19.0` | Official Twilio SDK (`services/whatsappTwilio.js`, webhook `POST /webhook`) |
| **Scheduling / Jobs** | `node-cron` | `^3.0.3` | In-process cron scheduler for daily owner digests, client appointment reminders, and 7-day subscription expiry alerts |
| **Password Hashing** | `bcryptjs` | `^3.0.3` | Password hashing & verification for Super Admin accounts (`models/superAdmin.js`) |
| **PDF Generation** | `pdfkit` | `^0.18.0` | On-demand salon appointment report generation (`controllers/admin.js`, writes to `temp/`) |
| **QR Rendering** | `qrcode` / `qrcode-terminal` | `^1.5.4` / `^0.12.0` | Renders Baileys pairing QR as Data URL on `/qr` and ASCII in dev terminal |
| **Logging** | `winston`, `morgan`, `pino` | `^3.11.0`, `^1.10.0`, `^10.4.0` | App logging to stdout (`winston`), HTTP access/error logging (`morgan`), Baileys internal logger (`pino`, silenced by default) |
| **Config & Dev** | `dotenv`, `nodemon` | `^16.3.1`, `^3.0.2` | `.env` configuration loader and local auto-reload dev runner |

### 2.3 Frontend & Operator Interfaces

OnTime has **no React/Vue/Next.js build pipeline** — all web interfaces are zero-dependency server-rendered HTML/CSS/JS, keeping container images small and CPU/RAM usage near zero:

| Interface | Route | Tech Implementation | Purpose |
| :--- | :--- | :--- | :--- |
| **Super Admin Dashboard** | `/admin/*` | Server-rendered HTML/CSS template strings (`routes/superAdmin.js`, ~2,842 lines) + session cookies (`middleware/superAdminAuth.js`) | Platform metrics, salon management, trial/subscription activation, revenue tracking, fee plans, and system settings |
| **WhatsApp Web Simulator** | `/simulator` | Static HTML/CSS/JS (`public/simulator.html`) + **Server-Sent Events (SSE)** via `GET /simulator/events` & `services/messageEmitter.js` | Local testing of client/owner WhatsApp flows without sending real messages |
| **WhatsApp Pairing Page** | `/qr`, `/whatsapp/status` | Inline HTML rendered by `server.js` with `qrcode` Data URL & meta-refresh | Pairing Baileys multi-device session in browser (not needed once on Meta Cloud API) |

### 2.4 Database Schema (`PostgreSQL` — 10 Tables)

All migrations run automatically on startup via `scripts/migrate-all.js` (non-blocking after `app.listen()`).

| Table | Source SQL | Primary Responsibility | Key Indexes |
| :--- | :--- | :--- | :--- |
| `tenants` | `sql/schema.sql`, `migration_add_subscription.sql`, `migration_customer_reminders.sql` | Multi-tenant salon profiles (`name`, `location`, `owner_phone`, `booking_code`, `working_hours` JSONB, `is_active`, subscription fields, `send_customer_reminders`) | `booking_code`, `owner_phone` (unique) |
| `services` | `sql/schema.sql` | Per-salon service catalog (`name`, `duration_minutes`, `price`) | `tenant_id` |
| `appointments` | `sql/schema.sql`, `migration_reschedule_count.sql`, `migration_appointments_updated_at.sql` | Bookings (`client_name`, `client_phone`, `start_time`, `end_time`, `status`, `reschedule_count`, `updated_at`) | `(tenant_id, start_time)`, `status` |
| `clients` | `sql/migration_clients.sql` | Returning-client recognition (`phone`, `name`, `preferred_tenant_id`) | `phone`, `preferred_tenant_id` |
| `subscriptions` | `sql/migration_subscriptions.sql` | Subscription & trial lifecycle history (`start_date`, `expiry_date`, `subscription_status`, `amount_paid`, `last_reminder_sent`) | `tenant_id`, `subscription_status`, `expiry_date` |
| `subscription_fees` | `sql/migration_subscription_fees.sql` | Configurable billing tiers (`name`, `duration_days`, `price`) | `name` (unique) |
| `revenue_records` | `sql/migration_revenue_records.sql` | Payment & revenue ledger linked to `tenants` and `subscriptions` | `tenant_id`, `subscription_id`, `record_date`, `created_at` |
| `system_settings` | `sql/schema.sql`, `migration_system_settings.sql` | Global key-value config (trial period days, payment details, pricing metadata) | `key` (PK/unique) |
| `super_admins` | `sql/migration_super_admins.sql` | Bcrypt-hashed credentials for `/admin` web portal | `username` (unique) |
| `whatsapp_auth_state` | `sql/migration_whatsapp_auth.sql` | Persists Baileys multi-device credentials & Signal encryption keys across ephemeral restarts *(obsolete once on Meta Cloud API)* | `(key_type, key_id)` PK, `key_type` |

### 2.5 Background Jobs & Automation

| Job | File | Schedule | Action |
| :--- | :--- | :--- | :--- |
| **Daily Schedule Digest** | `services/notifications.js` | `0 5 * * *` *(05:00 Africa/Harare)* | Sends every salon owner a list of today's appointments (even if 0) |
| **Client Day-Before Reminders** | `services/notifications.js` | Same daily trigger | Sends tomorrow's appointment reminder to every confirmed client (unless tenant disabled `send_customer_reminders`) |
| **Subscription Expiry Alerts** | `services/subscriptionReminder.js` | `0 9 * * *` (`Africa/Harare`) | Messages salon owners whose trial/paid plan expires within 7 days (max once every 24h) |
| **Session Garbage Collector** | `services/session.js` | Every 5 minutes (`setInterval`) | Purges expired in-memory conversation sessions (30-minute TTL) |

### 2.6 Legacy / Unused Code & Growth Tooling in Repository

- **Inactive/Legacy files (safe to clean up later):**
  - `config/redis.js`: Stubbed out mock object; Redis is **not** installed or used.
  - `services/sessionMemory.js`: Duplicate of `services/session.js` (not imported).
  - `services/sessionSupabase.js`: Legacy Supabase client store (`@supabase/supabase-js` is not in `package.json`).
  - `services/whatsappWeb.js` + `.wwebjs_auth/` + `.wwebjs_cache/`: Legacy Puppeteer/`whatsapp-web.js` implementation (no longer in `package.json`; do not enable in production due to ~500+ MB Chromium RAM overhead).
- **Internal Growth & Onboarding Scripts (`.agents/skills/ontime-growth-agent/`):**
  - Local CLI tools (`scripts/leads-cli.js`, `scripts/onboard-salon.js`) and lead tracking (`leads/leads.json`, `leads/leads.csv`) used by the founder locally — **not** loaded by `server.js` and requires zero production server resources.

---

## 3. Server Workload & Hardware Requirements

Because OnTime is a text-based conversational booking bot with simple indexed SQL queries and no media processing, its compute demands are remarkably low.

### 3.1 Estimated Resource Footprint by Scale

| Metric | 35 Paying Salons (~$250 Net Profit) | 100 Paying Salons (~$750 Net Profit) | 500 Paying Salons (~$3,800 Net Profit) |
| :--- | :--- | :--- | :--- |
| **Bookings / Month** *(at 60/salon)* | ~2,100 | ~6,000 | ~30,000 |
| **Total Webhook Events / Day** *(in + out)* | ~1,100 / day | ~3,100 / day | ~15,500 / day |
| **Average / Peak RPS** | <0.02 avg / ~1 peak | ~0.04 avg / ~3 peak | ~0.18 avg / ~10 peak |
| **Node.js App RAM (Meta Cloud API)** | ~60 – 90 MB | ~80 – 120 MB | ~150 – 250 MB |
| **Node.js App RAM (Baileys)** | ~110 – 160 MB | ~150 – 220 MB | *(Not recommended on Baileys)* |
| **PostgreSQL RAM (if self-hosted)** | ~150 – 250 MB | ~250 – 400 MB | ~512 MB – 1 GB |
| **Database Size (Year 1)** | ~15 – 30 MB | ~50 – 80 MB | ~250 – 400 MB |
| **Monthly Network Egress** | < 1 GB | ~2 – 3 GB | ~10 – 15 GB |

### 3.2 Minimum vs. Recommended Server Specs

| Component | Minimum Production Spec (Up to ~150 Salons) | Recommended Production Spec (Up to ~500 Salons) |
| :--- | :--- | :--- |
| **vCPU** | 0.5 – 1 shared vCPU | 2 shared vCPU |
| **RAM (App Only, External Managed DB)** | 512 MB | 1 GB |
| **RAM (App + Self-Hosted PostgreSQL on 1 VPS)** | 1 GB (+ 1 GB swap) | 2 GB – 4 GB |
| **Disk Storage (SSD)** | 10 – 25 GB | 25 – 40 GB |
| **Availability** | **24/7 Always-On (No Sleep/Spin-Down)** | **24/7 Always-On + Automated Daily DB Backups** |
| **SSL / HTTPS** | Required (Meta Cloud API strictly requires valid HTTPS webhooks) | Automatic TLS (Caddy / Nginx + Let's Encrypt or PaaS TLS) |
| **Best Server Regions for Harare (`UTC+2`)** | Europe (Frankfurt / Amsterdam / London: ~160–185 ms) or South Africa (Johannesburg: ~30–50 ms). *Note: Meta Cloud API endpoints sit in US/EU, so EU regions offer great all-around latency and the lowest hosting prices.* | Same (Frankfurt / Amsterdam / Johannesburg) |

---

## 4. Hosting Options & Monthly Server Cost Comparison (2026 Rates)

### 4.1 Production Stack Options

| Option | Provider Setup | Specs | Est. Monthly Cost | Pros | Cons |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Option 1: Single VPS (Best Profit Margin)** | **DigitalOcean Basic Droplet** ($6/mo: 1 vCPU, 1 GB RAM, 25 GB SSD, 1 TB transfer) OR **Hetzner Cloud** (~€5–€6 ≈ $6–$7/mo: 2 vCPU, 2–4 GB RAM) + local PostgreSQL + PM2 + Caddy (auto-HTTPS) + daily `pg_dump` to Cloudflare R2 ($0 free tier) + Domain (~$1/mo) | 1–2 vCPU, 1–4 GB RAM, 25–40 GB SSD | **$7 – $8 / mo** | Lowest fixed cost; zero DB cold starts; runs both Node + Postgres comfortably up to 300+ salons; full control over cron & files | Requires ~30 mins of initial Linux setup (SSH, UFW firewall, PM2, Caddy, Postgres backup cron) |
| **Option 2: Zero-DevOps PaaS + Serverless DB (Easiest Launch)** | **Render Starter** ($7/mo: 0.5 vCPU, 512 MB RAM, always-on) OR **Railway Hobby** ($5/mo base, usually $5–$8/mo total usage) OR **Fly.io** (`shared-cpu-1x` 512 MB ≈ $3.69/mo) + **Neon Postgres Free** ($0/mo: 1 GB storage, 100 CU-hrs/mo) + Domain (~$1/mo) | 512 MB RAM app + Serverless Postgres | **$6 – $10 / mo** | Git-push deploys; zero server patching; automatic HTTPS; matches existing `render.yaml` | **Watch Neon Free's 100 CU-hr limit:** if your DB stays awake >13 hrs/day (e.g., frequent Baileys writes or active daytime traffic), you'll auto-need Neon Launch (~$10–$19/mo) or Render Postgres ($6/mo) |
| **Option 3: Managed PaaS + Dedicated Managed DB (Best Reliability at 40+ Salons)** | **Render Starter** ($7/mo) + **Render Managed PostgreSQL Basic** ($6/mo) + Domain (~$1/mo) *(or DigitalOcean $12 Droplet 2 GB RAM + automated backups $2.40/mo)* | 512 MB–2 GB RAM + dedicated 24/7 PostgreSQL | **$14 – $16 / mo** | No scale-to-zero latency spikes; predictable flat monthly bill; managed DB backups & uptime | ~$7/mo higher fixed cost than Option 1 (trivial once earning $250+ net profit) |

### 4.2 Why Free Hosting Tiers Fail in Production

| Free Tier | Why It Breaks OnTime |
| :--- | :--- |
| **Render Free ($0)** *(currently in `render.yaml`)* | Spins down after 15 minutes of inactivity. Cold starts take 30–50 seconds — exceeding Meta's webhook response timeout, dropping Baileys WebSocket connections, and skipping `node-cron` jobs at 09:00 and 12:00. |
| **Supabase Free ($0)** | Auto-pauses the database after 7 days of inactivity, caps DB at 500 MB, and includes no automated backups. |
| **Neon Free ($0) + Baileys** | Neon's free tier gives 100 CU-hours/month. Baileys writes Signal session keys to `whatsapp_auth_state` frequently, which can keep Neon awake and exhaust 100 CU-hours mid-month. *(Works well with Meta Cloud API at low traffic, but budget $6–$15/mo for DB once past 25–30 salons.)* |

**Verdict on Server Choice:**
- **If you know basic Linux/SSH:** Go with **Option 1 (Hetzner Cloud or DigitalOcean $6 Droplet)** -> **~$7–$8/month total** including domain, zero scaling headaches up to 300+ salons.
- **If you want zero DevOps / git-push deploys:** Go with **Option 3 (Render Starter $7 + Render Postgres $6 + Domain $1)** -> **$14/month total** (or start on Neon Free for $8/mo total and switch to Render Postgres once past 20 salons).

---

## 5. WhatsApp Business API (Cloud API) Monthly Cost Analysis

### 5.1 Meta WhatsApp Cloud API Pricing Rules (Effective October 1, 2026)

Meta bills **per delivered message** based on the **recipient's country code** (not your business location). Zimbabwe (`+263`) falls under Meta's **"Rest of Africa"** market.

> **Important Late-2026 Policy Update:** Effective **October 1, 2026**, Meta ended unlimited free service messages and free in-window utility templates. The current **Rest of Africa (Zimbabwe)** rate card is:

| Message Category | Use Cases in OnTime | Direct Meta Cloud API Rate (USD) | Free Allowance |
| :--- | :--- | :--- | :--- |
| **User-Initiated (Inbound)** | Client/owner messages sent *to* OnTime | **$0.0000** | Always 100% free |
| **Service (Free-Form Reply)** | Bot replies inside the 24-hour Customer Service Window (booking steps, menus, admin commands) | **$0.0040** / delivered msg | First **1,000 service msgs/month** per phone number are **FREE** ($4.00/mo value); charged from #1,001 onward |
| **Utility (Template)** | Booking alerts to owner, day-before client reminders, daily 05:00 schedules, 7-day subscription expiry alerts | **$0.0040** / delivered msg *(drops to $0.0038 above 100k/mo)* | None (charged from msg #1, both inside and outside the 24h window) |
| **Authentication (Template)** | OTP / verification codes *(not used by OnTime)* | **$0.0040** / delivered msg | None |
| **Marketing (Template)** | Promos / broadcasts *(not used by OnTime — **avoid!**)* | **$0.0225** / delivered msg *(5.6x more expensive!)* | None |
| **Meta Monthly Platform Fee** | Direct Cloud API hosting by Meta | **$0.00 / month** | Free (no BSP subscription needed) |

*(Note: Messages that fail to deliver are not billed by Meta. Conversations initiated via Click-to-WhatsApp Ads / Facebook Page CTA buttons still qualify for a 72-hour Free Entry Point window.)*

### 5.2 Exact Message Volume Audit (Mapped from OnTime Source Code)

Counting the exact `sendMessage()` calls in `controllers/client.js`, `controllers/admin.js`, `services/notifications.js`, and `services/subscriptionReminder.js`:

#### A. Per Client Booking
| Step | Direction & Category | Message Count |
| :--- | :--- | :--- |
| Client starts `book <CODE>` -> asks name *(new clients only)* | Outbound Service | 0.5 avg *(1 new / 0 returning)* |
| Select service -> Pick date -> Pick time -> Summary -> Confirmed | Outbound Service | 5.0 |
| Reschedule / Cancel / My appointment / validation retries buffer | Outbound Service | ~1.0 |
| Instant "New Booking!" alert to salon owner (`controllers/client.js`) | Outbound **Utility** | 1.0 |
| Day-before client appointment reminder (`services/notifications.js`) | Outbound **Utility** | 1.0 |
| **Total Outbound per Booking** | **6.5 Service + 2.0 Utility** | **8.5 outbound msgs / booking** |
| *(Client inbound replies during booking)* | *Inbound* | *(~6.5 inbound msgs — $0 on Meta, $0.005 each on Twilio!)* |

#### B. Fixed Monthly Operational Messages per Salon
| Source | Category | Messages / Salon / Month |
| :--- | :--- | :--- |
| Daily schedule digest at 05:00 (`sendDailySchedules`) | Outbound **Utility** | 30 *(sent even on 0-booking days today)* |
| 7-day subscription expiry reminders (`subscriptionReminder.js`) | Outbound **Utility** | ~4 avg *(up to 7 if owner waits until expiry)* |
| Owner dashboard commands (`today`, `services`, `hours`, `link`, etc.) | Outbound Service | ~20 *(+ ~20 inbound)* |
| **Total Fixed Operational / Salon / Month** | **20 Service + 34 Utility** | **~54 outbound msgs / salon / month** |

### 5.3 Monthly WhatsApp Cost per Salon (Direct Meta Cloud API vs. Twilio)

| Salon Profile | Bookings / Mo | Outbound Msgs / Mo | Inbound Msgs / Mo | **Direct Meta Cloud API Cost / Salon** | **Twilio Cost / Salon** *(Meta + $0.005 in & out)* | Gross Profit / Salon @ $10/mo *(Direct Meta)* |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **Light Salon** *(solo braider / nail tech)* | 30 | 309 | 215 | **$1.24 / mo** | $3.86 / mo | **$8.76** (87.6%) |
| **Typical Salon** *(average active salon)* | 60 | 564 | 410 | **$2.26 / mo** | $7.13 / mo | **$7.74** (77.4%) |
| **Busy Salon / Barbershop** *(multi-chair)* | 120 | 1,074 | 800 | **$4.30 / mo** | **$13.67 / mo (LOSS!)** | **$5.70** (57.0%) |
| **Optimized Typical Salon** *(WhatsApp Flows + skip empty digests)* | 60 | ~280 | ~150 | **$1.12 / mo** | $3.27 / mo | **$8.88** (88.8%) |

> **Critical Warning on Twilio:** Because Twilio charges **$0.005 per message on BOTH inbound and outbound** messages (plus ~$1.15+/mo for a WhatsApp number), Twilio turns a profitable $10/month SaaS into a low-margin or money-losing product. **Do not use `WHATSAPP_PROVIDER=twilio` in production at $10/month pricing.** Build a direct Meta Cloud API adapter (`services/whatsappCloud.js`) instead.

---

## 6. Financial Model: Hitting $250+/Month Net Profit at $10/Month

### 6.1 Profit Formula

$$\text{Monthly Net Profit} = (N \times \$10.00) - \text{Server/DB Cost} - \text{Meta WhatsApp API Cost} - \text{Trial Overhead}$$

*Note: Meta's free 1,000 service messages/month per bot phone number saves a flat **$4.00/month** across the platform once total service messages exceed 1,000.*

### 6.2 Scenarios to Reach >= $250/Month Net Profit

Assumes **Direct Meta Cloud API** and manual EcoCash/InnBucks payments (0% gateway fee):

| Scenario | Server Stack Cost | Avg Bookings / Salon | Paying Salons Needed ($N$) | Gross Revenue | Est. Meta API Bill *(net of $4 free tier)* | Total Monthly Cost | **Monthly Net Profit** | Net Margin |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| **1. Current Code + Lean VPS** | $10 / mo | 60 (Typical) | **34 salons** | $340.00 | $72.70 | $82.70 | **$257.30** | 75.7% |
| **2. Current Code + Managed PaaS/DB** | $15 / mo | 60 (Typical) | **35 salons** | $350.00 | $74.96 | $89.96 | **$260.04** | 74.3% |
| **3. Realistic w/ Free Trials (Recommended Target)** *(38 paying + 8 active trial salons)* | $15 / mo | 60 paying / 30 trial | **38 paying** *(46 total)* | $380.00 | $91.62 *(incl. $9.89 trials)* | $106.62 | **$273.38** | 71.9% |
| **4. Light Salons + Lean VPS** | $10 / mo | 30 (Light) | **30 salons** | $300.00 | $33.08 | $43.08 | **$256.92** | 85.6% |
| **5. Busy Salons + Lean VPS** | $10 / mo | 120 (Busy) | **45 salons** | $450.00 | $189.32 | $199.32 | **$250.68** | 55.7% |
| **6. Optimized Flow (WhatsApp Flows) + Lean VPS** | $10 / mo | 60 (Typical) | **29 salons** | $290.00 | $28.48 | $38.48 | **$251.52** | 86.7% |
| *Comparison: Current Baileys (Unofficial)* | *$10 / mo* | *Any* | *26 salons* | *$260.00* | *$0.00* | *$10.00* | *$250.00* | *96.2% (High ban risk)* |
| *Comparison: Twilio (Not Recommended)* | *$10 / mo* | *60 (Typical)* | ***90 salons*** | *$900.00* | *~$639.00* | *~$649.00* | *~$251.00* | *27.9% (Avoid)* |

### 6.3 Scaling Projection (Direct Meta Cloud API, Typical 60 Bookings/Salon, $15/mo Managed Stack)

| Paying Salons | Monthly Revenue | Server + DB | Est. Meta API Bill | **Monthly Net Profit** | Server Upgrade Needed? |
| :---: | :---: | :---: | :---: | :---: | :--- |
| **10** | $100 | $10 | $18.56 | **$71.44** | No (512 MB – 1 GB RAM fine) |
| **25** | $250 | $15 | $52.40 | **$182.60** | No |
| **35** | $350 | $15 | $74.96 | **$260.04** | No — **Target Reached!** |
| **50** | $500 | $15 | $108.80 | **$376.20** | No |
| **100** | $1,000 | $20 | $221.60 | **$758.40** | Optional bump to 2 GB RAM |
| **250** | $2,500 | $35 | $560.00 | **$1,905.00** | Upgrade DB + move sessions to PG |

*(Note on Payment Fees: If you later automate EcoCash/InnBucks/Card collections via a gateway like Paynow Zimbabwe or Stripe, factor in ~2%–3.5% = $0.20–$0.35/salon, which adds ~1–2 extra salons to your $250 net profit target.)*

### 6.4 How to Cut Your WhatsApp API Bill by 40–50%

1. **Adopt Meta WhatsApp Flows for Client Booking (Biggest Win):** Replace the 6-turn text back-and-forth (name -> service -> date -> time -> confirm) with a single native **WhatsApp Flow** interactive form inside the chat. Cuts booking messages from ~6.5 service messages down to **2 messages**, saving **~$1.00+/salon/month** (~$35–$40/mo saved at 35 salons).
2. **Skip Empty Daily Schedule Digests:** In `services/notifications.js`, `sendDailySchedules()` currently sends a daily message even when `appointments.length === 0`. Skipping zero-booking days eliminates 10–15 unnecessary Utility messages/salon/month.
3. **Protect Fair-Usage on High-Volume Salons:** Introduce a simple **$10/month Starter Plan (up to 100 bookings/mo)** and a **$18–$20/month Pro Plan (unlimited bookings / multi-stylist)** so a hyper-busy barbershop doing 300+ bookings/month never erodes your margin.
4. **Enforce Strict Utility Categorization:** Keep all template wording strictly transactional (no promotional fluff like *"Book again for a discount!"*), or Meta's automated classifier will reclassify them as **Marketing ($0.0225/msg instead of $0.0040/msg — a 5.6x price jump!)**.

---

## 7. Pre-Production Engineering Checklist (Codebase Audit Findings)

Before scaling past 10 paying salons on the official WhatsApp Business API, address these specific items found during the codebase audit:

### High Priority (Required for Official WhatsApp Business API)
- [ ] **Build Direct Meta Cloud API Adapter (`services/whatsappCloud.js`):** Add `'meta-cloud'` to `config/whatsappProvider.js` calling `POST https://graph.facebook.com/v22.0/<PHONE_NUMBER_ID>/messages`, plus `GET /webhook` (Meta verify token handshake) and `POST /webhook` (Meta JSON webhook parsing + `X-Hub-Signature-256` verification).
- [ ] **Register Pre-Approved Meta Utility Templates:** Outbound messages sent outside a user's 24-hour window will fail unless sent as approved Utility templates:
  1. `owner_new_booking` (alerting salon owner of a new booking)
  2. `client_appointment_reminder` (day-before reminder)
  3. `owner_daily_schedule` (daily schedule summary)
  4. `subscription_expiry_reminder` (7-day renewal notice)
- [x] **Persist Sessions in PostgreSQL (Remove In-Memory Dependency):**
  - Replaced the in-memory `Map` in `services/session.js` with a `user_sessions` table in PostgreSQL (`sql/migration_sessions.sql`) with safe fallback.
  - Replaced default `express-session` `MemoryStore` in `server.js` with `connect-pg-simple` (`admin_sessions` table).

### Medium Priority (Security, Pricing Consistency & Bugs)
- [x] **Gate `/simulator` Behind Non-Production Check:** Mounted `/simulator` only when `NODE_ENV !== 'production'` in `server.js`.
- [x] **Rotate/Remove Hardcoded Super Admin Seed Password:** `scripts/migrate-all.js` now reads `SUPER_ADMIN_USERNAME` and `SUPER_ADMIN_PASSWORD` from env vars (and warns in production if unset).
- [x] **Update Hardcoded Subscription Prices to $10/Month:** Updated `controllers/admin.js`, `controllers/client.js`, `services/subscriptionReminder.js`, `sql/schema.sql`, and `sql/migration_subscription_fees.sql` to $10/mo plans read dynamically from `subscription_fees`.
- [x] **Fix Daily Notification Cron Timezone Mismatch:** Updated `services/notifications.js` to `0 5 * * *` (owner digest) and `0 12 * * *` (client reminders) with `{ timezone: 'Africa/Harare' }`.
- [ ] **Clean Up Temporary PDF Files:** `controllers/admin.js` writes PDF exports to `temp/` without deleting old files or uploading them as WhatsApp document media. Either stream PDFs directly to Meta's Media API (`POST /<PHONE_NUMBER_ID>/media`) or delete temp files after sending.
- [x] **Protect `/qr` & `/whatsapp/qr` Endpoints:** Protected `/qr`, `/whatsapp/qr`, and `/whatsapp/status` with `requireSuperAdmin` middleware in `server.js`.
