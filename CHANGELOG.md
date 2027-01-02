# Changelog

All notable changes to **OnTime** (WhatsApp multi-tenant salon booking platform) will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html):

- **MAJOR (`X.0.0`)** — Breaking changes (e.g., incompatible DB schema changes, removing an active WhatsApp provider or command workflow)
- **MINOR (`x.Y.0`)** — Backwards-compatible new features (e.g., new booking steps, deposit verification, web editor, new provider adapters)
- **PATCH (`x.y.Z`)** — Backwards-compatible bug fixes, security hardening, copy/pricing adjustments, and performance improvements

---

## [Unreleased]

### Planned
- Direct Meta WhatsApp Cloud API adapter (`services/whatsappCloud.js`) with pre-approved Utility templates
- Automated cleanup / WhatsApp document delivery for exported appointment PDFs

---

## [1.8.0] - 2027-01-02

### Added
- **Super Admin Toast Notifications & Email OTP Login (Trello `jfe8l3rP`)**: Added non-destructive migration `sql/migration_super_admin_email_auth.sql`, email-based OTP login with zero-lockout fallback (`services/email.js`, `models/superAdmin.js`, `routes/superAdmin.js`), and flash toast notifications across Super Admin actions (`tests/adminToastsAndEmailAuth.test.js`).
- **Universal Non-Intrusive Service Setup Walkthrough & Field Tooltips (Trello `GUVrfKkd`)**: Added opt-in 4-step walkthrough coach tips, first-visit prompt strip, and contextual `?` field tooltips across both standard and grouped-variation modes on `/s/<token>` (`routes/serviceSetup.js`, `tests/serviceSetupWalkthrough.test.js`).
- **Self-Explanatory CTA WhatsApp Booking & Registration Links**: Updated `generateBookingLink()` and added `generateRegisterLink()`, `encodeWhatsAppText()`, `extractBookingCode()`, and `isRegisterCommand()` in `utils/helpers.js` so `wa.me` links pre-fill clear call-to-action messages (`To get started, send this message to start booking - BOOK <CODE>` and `To get started, send this message to register your business on OnTime - REGISTER`) while preserving full backward compatibility with legacy `book <CODE>` and `register` commands.

### Changed
- **Richer Context for Business Owners, Clients & Newcomers**: Upgraded the newcomer welcome note, 4-step owner registration kickoff, 3-step forwardable client booking card (`7` / `LINK` and `/s/<token>` share button), booking start steps (`name → service → date → time`), and invalid-code hints (`controllers/webhook.js`, `controllers/admin.js`, `controllers/client.js`, `routes/serviceSetup.js`).

### Fixed
- **Subscription & Trial Expiration Reminder Sync (Trello `LuuGvZcn`)**: Synchronized `tenants.trial_ends_at` / `subscription_ends_at` with `subscriptions.expiry_date` on trial extensions and activations, added stale-row reconciliation, and prevented false expiry reminders (`models/tenant.js`, `models/subscription.js`, `services/subscriptionReminder.js`, `tests/subscriptionReminder.test.js`).

---

## [1.7.1] - 2026-12-28

### Fixed
- **Super Admin Settings & Subscriptions HTTP 500 Fix**: Removed stray `deletedName` banner template references from `getSettingsPage` and `getSubscriptionsPage` in `routes/superAdmin.js` (`fix/settings-page-error`) and added regression test `AC4` in `tests/deleteSalon.test.js`.

---

## [1.7.0] - 2026-12-28

### Added
- **Salon Registration GPS Location Capture**: Added non-destructive migration `sql/migration_tenant_gps_location.sql` (`latitude`, `longitude`, `location_pin_label`), WhatsApp `locationMessage` / `liveLocationMessage` parsing in `services/whatsappBaileys.js` & `controllers/webhook.js`, and a clear 2-step written address + GPS pin flow in `controllers/admin.js`.
- **Super Admin Delete Salon Modal**: Added transactional `deleteTenant()` in `models/tenant.js` and a Danger Zone **Delete Salon** button with exact-name confirmation modal in `routes/superAdmin.js`.
- **Configurable Rescheduling Limit**: Added `getMaxReschedules()` / `setMaxReschedules()` in `models/systemSettings.js` (default `3`, range `0–50`), Super Admin **Rescheduling Limit** settings card in `routes/superAdmin.js`, and dynamic enforcement in `controllers/client.js` and `models/appointment.js`.
- **Automated Testing, CI & Staging Simulator**: Added offline pass/fail test suite (`npm test`, 25 tests), GitHub Actions CI (`.github/workflows/test.yml`), staging-gated `/simulator` with live log drawer (`GET /simulator/logs`, SSE `/simulator/log-events`), and **Reset Session** button (`POST /simulator/session/clear`).

### Changed
- **Uniform Keycap Emoji Numbering & Selection Prompt**: Standardized all numbered menus, service tables, date pickers (`formatDateCalendar`), appointments, and notifications to keycap emojis (`1️⃣`–`1️⃣3️⃣`) and uniform `Type the *NUMBER* to select.` prompts.
- **Cleaner Welcome Note, Admin Help Menu & Service Table**: Added concrete `BOOK 7K9P` example for salons/hairdressers/barbers, removed confusing `*Examples:*` block below admin `HELP` with default `https://wa.me/263781439668?text=book%20<CODE>` link, removed redundant `ID` column from service table, moved units to headers, and bolded Title Case salon names.

### Fixed
- **Strict State & Working Hours Validation**: Added strict `1️⃣ Standard Hours` / `2️⃣ Custom Hours` validation with accommodating `parseWorkingHoursInput()`, added `awaiting_hours_update` state to admin option `6`, enforced global `HELP` / `BACK` / `CANCEL` precedence, and stripped trailing punctuation on commands (e.g. `register.`).
- **Dynamic Option Range Validation**: Replaced generalized invalid-option errors with dynamic `❌ *_Invalid option._*\nPlease type a number (1-<max>) or *HELP* for options.` across client and admin flows.

---

## [1.6.1] - 2026-12-27

### Added
- **Quick `edit_services` Shortcut for Salon Owners**:
  - Added global `edit_services` / `edit services` handler in `controllers/webhook.js` (supporting `https://wa.me/<bot>?text=edit_services`) that clears stale sessions and routes registered owners straight to a fresh 24-hour `/s/<token>` web editor link.
  - Added `edit_services` / `edit services` aliases in `controllers/admin.js` alongside `12` / `IMPORT` and updated the `HELP` menu.
  - Added `generateEditServicesLink()` helper in `utils/helpers.js`.

---

## [1.6.0] - 2026-12-26

### Added
- **Service Provider Types & Barber Variations**:
  - Added non-destructive migration `sql/migration_service_provider_types.sql` (`service_provider_types` table seeded with `Hair Dresser` and `Barber`, `tenants.service_provider_type_id`, and `services.service_group` / `services.variation_name`).
  - Added `models/serviceProviderType.js` and Super Admin CRUD/assignment UI in `routes/superAdmin.js` to manage provider types and assign them to salons.
  - Updated registration, booking, and `/s/<token>` web setup editor (`controllers/admin.js`, `controllers/client.js`, `controllers/webhook.js`, `routes/serviceSetup.js`, `models/service.js`, `models/tenant.js`) to distinguish service provider types and support grouped barber service variations.
- **Baileys Stability Updates**: Updated `services/whatsappBaileys.js` connection/message handling.
- **Product Planning**: Added `FUTURE_FEATURES.md` documenting loyalty points economics, pros/cons, and validation plan.

---

## [1.5.2] - 2026-12-24

### Fixed
- **Owner daily schedule now arrives at 05:00 Zimbabwe time**: The digest cron in `services/notifications.js` was hard-coded to `0 12 * * *` (so it arrived at 12:00 regardless of the intended time). It now runs at `0 5 * * *` with an explicit `Africa/Harare` timezone, independent of the server's UTC clock.
- Client day-before reminders were split into their own `12:00` `Africa/Harare` job so clients are not messaged at 05:00.

### Changed
- Removed the raw `YYYY-MM-DD` date from the owner daily schedule message (now simply "Today's Appointments" / "No appointments scheduled for today.").

---

## [1.5.1] - 2026-12-23

### Added
- **Non-Destructive Database Migration Guardrails & Environment Separation**:
  - Upgraded `scripts/migrate-all.js` with a `schema_migrations` tracking table (SHA-256 checksums so applied migrations are never re-run), transactional execution with savepoints, and an automatic blocker rejecting destructive SQL (`DROP TABLE`, `DROP COLUMN`, `TRUNCATE`, `DELETE FROM`).
  - Hard-locked `scripts/migrate-db-reset.js` against running in production (`NODE_ENV=production`, `APP_ENV=production`, or Render) and required `--confirm-reset-dev` locally.
  - Added zero-dependency JSON snapshot backup command `npm run db:backup` (`scripts/backup-db.js`, ignored in `.gitignore`).
  - Added `APP_ENV` and masked database host logging in `config/db.js`.
  - Switched production `render.yaml` Blueprint to `branch: main` (separating `main` + Neon `production` from `develop` + Neon `dev`) and documented the safe rollout playbook in `DEPLOYMENT_WORKFLOW.md`.

---

## [1.5.0] - 2026-12-23

### Added
- **Full Appointment Lifecycle Tracking & Salon Dashboard Status View**:
  - Database migration `sql/migration_appointment_lifecycle.sql` adding `cancellation_reason`, `cancelled_by`, `cancelled_at`, and `completed_at` to `appointments`.
  - Upgraded `/admin/salon/:id` Appointments table (`routes/superAdmin.js`) with distinct color-coded status badges (**Reserved**, **POP Review**, **Payment Approved**, **Upcoming**, **Done**, **Cancelled**, **Expired**), clickable status filter pills with live counts, Harare local time display, a **Details / Reason** column showing who cancelled and why, and a 1-click **Mark Done** action (`POST /admin/salon/:id/appointment/:apptId/complete`).
  - Optional cancellation reasons in WhatsApp (`CANCEL <id> [reason]`) for both clients and salon owners, forwarded to the other party and persisted in PostgreSQL (`controllers/client.js`, `controllers/admin.js`, `models/appointment.js`).
  - Salon owner `DONE <id>` (or `COMPLETE <id>`) WhatsApp command to mark attended appointments as completed.

### Fixed
- Fixed `Upcoming` appointment counter on `/admin/salons` to count only active future bookings (excluding cancelled and expired appointments).

---

## [1.4.3] - 2026-12-23

### Changed
- Shortened newly generated salon booking codes from 8-character hex to **4-character** human-friendly codes (`utils/helpers.js`, `controllers/admin.js`, `controllers/client.js`) using an unambiguous 32-character alphabet (excluding `0`/`O`/`1`/`I`/`L`, supporting 1,048,576 unique codes) with database uniqueness retry checks. Existing 8-character codes remain valid.

---

## [1.4.2] - 2026-12-23

### Fixed
- Fixed inline `<script>` syntax error (`Unexpected token 'const'`) on `/s/<token>` salon setup page caused by an unescaped regex slash inside a template literal (`routes/serviceSetup.js`), restoring `+ Add Another Service`, `Require Booking Deposit` toggle, and `Save All Changes`.

---

## [1.4.1] - 2026-12-23

### Changed
- Replaced ~80-character base64url `/setup/<payload>.<sig>` tokens with short 12-character alphanumeric `/s/<token>` links stored in PostgreSQL (`sql/migration_setup_tokens.sql`, `services/serviceImporter.js`, `routes/serviceSetup.js`, `server.js`) so WhatsApp never truncates or italicizes setup URLs (legacy `/setup/...` links remain backwards-compatible).
- Enhanced the local WhatsApp simulator (`public/simulator.html`, `routes/simulator.js`, `services/whatsappTwilio.js`) with 1-click Salon Owner / Client phone switching, Proof of Payment image upload (`📎`), and clickable URL preservation.

### Fixed
- Fixed simulator URL formatter splitting URLs containing underscores (`_`) into italics (`public/simulator.html`).

---

## [1.4.0] - 2026-12-23

### Added
- **Per-Salon Booking Deposits & Proof of Payment (POP) Workflow** (`15bba6a`):
  - Per-salon deposit settings in the `/setup/:token` web form (optional toggle, each salon sets its own Fixed USD amount or `%` of service price, payment method, payment number, account name, slot hold minutes, and booking policy notes).
  - Database migration `sql/migration_booking_deposits.sql` adding deposit settings to `tenants` and payment verification lifecycle columns (`deposit_amount`, `payment_expires_at`, `pop_reference`, `pop_submitted_at`, `payment_verified_at`, `rejection_reason`) to `appointments`.
  - Slot-locking for `pending_payment` and `pending_approval` bookings so two clients cannot pay deposits for the same time slot, paired with an idle-DB-friendly 5-minute expiry job in `services/notifications.js`.
  - Provider-agnostic incoming/outgoing image and PDF media handling (`downloadMediaMessage`, `sendImage`, `sendDocument`) in `services/whatsappBaileys.js`, `services/whatsappTwilio.js`, and `services/whatsapp.js` to receive client POP screenshots/PDFs (or pasted EcoCash/InnBucks confirmation SMS) and forward them directly to the salon owner.
  - Session-independent POP routing in `controllers/webhook.js` so clients who pay after the 30-minute conversation TTL still match their active `pending_payment` reservation.
  - Salon owner verification commands in `controllers/admin.js`: `13` / `PENDING`, `APPROVE [id]`, and `REJECT [id] [reason]` with automatic client notifications.

---

## [1.3.0] - 2026-12-22

### Added
- **1-Tap Mobile Web Service Editor** (`320827b`, `e8a1815`):
  - Mounted `/setup/:token` (`routes/serviceSetup.js`) with tamper-proof 24-hour HMAC-signed tokens (`services/serviceImporter.js`) so salon owners can add, edit, and remove services on a clean mobile form without typing services one by one in WhatsApp.
  - Added owner menu option `12` / `IMPORT` (and link delivery on registration completion) with transactional PostgreSQL updates that protect services referenced by existing appointments.
- **Ready-to-Forward Client Booking Cards** (`49ea1e9`):
  - Registration completion, setup `DONE`, and `7` / `LINK` now send a standalone, clutter-free client invite message containing a clickable `https://wa.me/<bot>?text=book%20<CODE>` link for 1-tap forwarding to clients, WhatsApp Status, and social bios.

### Changed
- Simplified `/setup/:token` and WhatsApp `12` / `IMPORT` to a focused form-only editor, removing plain-text bulk paste and starter template clutter (`e8a1815`).

---

## [1.2.1] - 2026-12-22

### Added
- Persistent PostgreSQL session storage (`sql/migration_sessions.sql`) for WhatsApp conversations (`user_sessions` in `services/session.js`) and Super Admin web sessions (`admin_sessions` via `connect-pg-simple` in `server.js`) (`cc62daf`).
- Technical architecture, server sizing, WhatsApp Business Cloud API cost analysis, and unit economics documentation in `TECH_STACK.md` (`cc62daf`).
- Quick link to **WhatsApp QR Pairing** (`/qr`) inside the Super Admin dashboard overview (`cc62daf`).

### Changed
- Updated default subscription plans from `$5`/`$50` to `$10/mo` (`$10` monthly, `$25` quarterly, `$45` semi-annual, `$85` annual) loaded dynamically from `subscription_fees` (`cc62daf`).
- Supported `SUPER_ADMIN_USERNAME` and `SUPER_ADMIN_PASSWORD` environment variables during initial super-admin seeding in `scripts/migrate-all.js` (`cc62daf`).

### Fixed
- Fixed registration crash (`Cannot read properties of undefined (reading 'replace')`) when `BOT_PHONE_NUMBER` was unset by auto-detecting the live paired Baileys phone number (`getConnectedPhone()`) and hardening `generateBookingLink()` (`7a72909`).
- Fixed stale registration session recovery in `controllers/webhook.js` if a tenant record already existed (`7a72909`).
- Fixed daily notification cron schedule in `services/notifications.js` to run at `12:00` `Africa/Harare` instead of firing 2 hours early under `TZ=Africa/Harare` (`cc62daf`).

### Security
- Disabled `/simulator` routes when `NODE_ENV=production` (`cc62daf`).
- Protected `/qr`, `/whatsapp/qr`, and `/whatsapp/status` endpoints with `requireSuperAdmin` middleware (`cc62daf`).
- Hardened Super Admin session cookies with `httpOnly: true` and `sameSite: 'lax'` (`cc62daf`).

---

## [1.2.0] - 2026-12-21

### Added
- Lightweight `@whiskeysockets/baileys` v7 WhatsApp provider (`services/whatsappBaileys.js`) eliminating Puppeteer/Chromium RAM overhead (~60–90 MB RAM) (`2f43675`).
- PostgreSQL-backed Baileys multi-device authentication persistence (`whatsapp_auth_state` via `services/baileysAuthPostgres.js` and `sql/migration_whatsapp_auth.sql`) so restarts never require re-scanning the QR code (`2f43675`).
- Render Blueprint configuration (`render.yaml`) targeting Neon PostgreSQL and branch `feat/baileys` (`2f43675`, `2442e5e`).

---

## [1.1.0] - 2026-05-31

### Added
- Automated day-before client appointment reminders with per-tenant `send_customer_reminders` toggle (`717e263`).
- Database-backed `super_admins` table with `bcryptjs` password verification (`7391e76`) and global `system_settings` management (`1b21314`).
- Browser-accessible QR code pairing page (`/qr`) and WhatsApp Web provider (`5315fd2`, `42e3a34`, `c1959e0`).

### Changed
- Replaced Redis session dependency with lightweight in-memory sessions and tuned production logging to reduce hosting usage (`6e6a7af`, `1c056a8`).

### Fixed
- Forced PostgreSQL `pg` type parser (OID `1114`) to interpret `TIMESTAMP WITHOUT TIME ZONE` as UTC, resolving double-booking and Harare timezone offset bugs (`2227ed7`, `ba3f1b5`).
- Resolved startup 502 health-check issues by binding Express HTTP listener before running background migrations (`5aa879d`, `0bfd5aa`).

---

## [1.0.0] - 2026-04-04

### Added
- Initial multi-tenant WhatsApp salon booking MVP (`e512ed5`, `c62404a`) built with Node.js, Express, PostgreSQL, and Twilio WhatsApp.
- Salon self-registration flow with `BACK` navigation, working hours parser, and service catalog CRUD (`0a847ee`, `1702992`).
- Conversational client booking flow with returning-client recognition, slot conflict detection, cancellation, and rate-limited rescheduling (max 3 per appointment) (`2c52d91`, `a97e4b2`, `ba875e4`, `14922d9`).
- Super Admin web dashboard (`/admin`) with salon overview, trial periods, subscription fees, subscription tracking, expiry reminder cron job, and revenue ledger (`4261851`, `eef8898`, `6f27706`, `914da5b`, `71cb7be`, `90aa89a`).
- Unified database migration scripts (`npm run migrate:all`, `npm run migrate:db-reset`) (`69253f3`).
- On-demand PDF appointment schedule export via `pdfkit` (`95af823`).

---

[Unreleased]: https://github.com/maronkoders/onTime/compare/v1.5.1...main
[1.5.1]: https://github.com/maronkoders/onTime/compare/v1.5.0...v1.5.1
[1.5.0]: https://github.com/maronkoders/onTime/compare/v1.4.3...v1.5.0
[1.4.3]: https://github.com/maronkoders/onTime/compare/v1.4.2...v1.4.3
[1.4.2]: https://github.com/maronkoders/onTime/compare/v1.4.1...v1.4.2
[1.4.1]: https://github.com/maronkoders/onTime/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/maronkoders/onTime/compare/e8a1815...v1.4.0
[1.3.0]: https://github.com/maronkoders/onTime/compare/7a72909...e8a1815
[1.2.1]: https://github.com/maronkoders/onTime/compare/2442e5e...7a72909
[1.2.0]: https://github.com/maronkoders/onTime/compare/10459b6...2442e5e
[1.1.0]: https://github.com/maronkoders/onTime/compare/14922d9...717e263
[1.0.0]: https://github.com/maronkoders/onTime/releases/tag/v1.0.0
