# OnTime - WhatsApp Salon Booking System

OnTime is a multi-tenant salon booking platform built for small salons in Harare. It lets salon owners manage their services, opening hours, appointments, and subscription state entirely through WhatsApp, while clients can discover a salon and book appointments with a guided conversational flow.

The application uses Node.js and Express for the backend, PostgreSQL for persistent data, Redis for conversational session state, and Twilio or WhatsApp Web to send and receive messages.

## Why this project exists

Most small salons still manage bookings manually through calls, messages, or spreadsheets. OnTime solves that by creating a lightweight booking and management flow that works from a familiar channel: WhatsApp.

The system is designed for:

- Multiple independent salons on one platform
- Salon owners who are comfortable using WhatsApp
- Client booking experiences that are simple and conversational
- Subscription-based onboarding and trial management
- Daily operational reminders and notification automation

## High-level product flow

1. A salon registers itself by sending the `register` command over WhatsApp.
2. The app captures salon details, working hours, and service catalog.
3. The salon receives a booking link or command flow to share with clients.
4. Clients book appointments by replying to the link or opening the booking flow.
5. Appointment confirmations, reminders, and daily summaries are sent via WhatsApp.
6. A super admin monitors salons, subscription status, and global settings from the admin dashboard.

## Architecture overview

This project is a classic layered backend service:

- `server.js` boots the Express app and initializes background jobs
- `routes/` defines HTTP endpoints and dashboard routes
- `controllers/` contains the action logic for incoming WhatsApp messages and page responses
- `models/` handles SQL queries and database persistence
- `services/` contains message delivery, scheduling, session state, notifications, and WhatsApp provider logic
- `config/` holds DB, Redis, Twilio, and provider configuration
- `middleware/` enforces access control for the super admin area
- `utils/` contains shared helpers and logging
- `sql/` stores schema and migration SQL

## Tech stack

- Node.js
- Express
- PostgreSQL
- Redis
- Twilio API
- whatsapp-web.js
- node-cron
- `pg` for PostgreSQL access
- `bcryptjs` for password hashing
- `winston` for logging
- `qrcode` for QR generation
- `pdfkit` for printable content if used by the app flow

## Repository structure

```text
onTime/
├── config/
│   ├── db.js
│   ├── redis.js
│   ├── twilio.js
│   └── whatsappProvider.js
├── controllers/
│   ├── admin.js
│   ├── client.js
│   └── webhook.js
├── middleware/
│   └── superAdminAuth.js
├── models/
│   ├── appointment.js
│   ├── client.js
│   ├── service.js
│   ├── subscription.js
│   ├── subscriptionFee.js
│   ├── superAdmin.js
│   ├── systemSettings.js
│   └── tenant.js
├── public/
│   └── simulator.html
├── routes/
│   ├── simulator.js
│   └── superAdmin.js
├── scripts/
│   ├── migrate-all.js
│   ├── migrate-db-reset.js
│   ├── migrate-revenue-records.js
│   ├── migrate-subscription-fees.js
│   ├── migrate-subscriptions.js
│   └── migrate-system-settings.js
├── services/
│   ├── messageEmitter.js
│   ├── notifications.js
│   ├── scheduler.js
│   ├── session.js
│   ├── sessionMemory.js
│   ├── sessionSupabase.js
│   ├── subscriptionReminder.js
│   ├── whatsapp.js
│   ├── whatsappTwilio.js
│   └── whatsappWeb.js
├── sql/
│   ├── migration_add_subscription.sql
│   ├── migration_appointments_updated_at.sql
│   ├── migration_clients.sql
│   ├── migration_customer_reminders.sql
│   ├── migration_reschedule_count.sql
│   ├── migration_revenue_records.sql
│   ├── migration_subscription_fees.sql
│   ├── migration_subscriptions.sql
│   ├── migration_super_admins.sql
│   ├── migration_system_settings.sql
│   └── schema.sql
├── utils/
│   ├── helpers.js
│   ├── logger.js
│   └── time.js
├── .gitignore
├── .env
├── package.json
├── README.md
├── server.js
└── ...
```

## Runtime startup behavior

The application boots in `server.js` and performs the following startup sequence:

1. Loads environment variables via `dotenv`
2. Creates the Express app
3. Sets up session middleware for the super admin dashboard
4. Exposes health and debug endpoints
5. Initializes database schema and migrations in the background
6. Starts recurring notification jobs
7. Initializes the WhatsApp provider, either Twilio or WhatsApp Web
8. Begins listening for HTTP traffic on `PORT`

Key runtime endpoints include:

- `GET /health` returns service health
- `POST /webhook` receives inbound WhatsApp messages
- `GET /qr` shows QR code for WhatsApp Web linking
- `GET /whatsapp/status` exposes provider status
- `GET /admin/login` exposes the super admin dashboard
- `GET /simulator` is used for testing the WhatsApp flow in development

## Database and persistence model

PostgreSQL is the source of truth for the platform. The project uses a PostgreSQL connection pool from `config/db.js`, and the schema is defined in `sql/schema.sql`.

Important persistence concerns:

- `tenant` data stores individual salon registrations and account metadata
- `service` data stores the salon's menu of services
- `appointment` data stores bookings, calendars, and status
- `client` data stores client identity and booking preferences
- `subscription` and `subscriptionFee` provide monetization and trial lifecycle management
- `systemSettings` stores global platform settings like the default trial duration
- `superAdmin` stores credentials for the control dashboard

The code also includes migration scripts such as:

- `scripts/migrate-all.js`
- `scripts/migrate-subscriptions.js`
- `scripts/migrate-subscription-fees.js`
- `scripts/migrate-system-settings.js`
- `scripts/migrate-revenue-records.js`

These are used to evolve the database schema over time without resetting the whole system during routine changes.

## Session and message flow model

The application uses a conversational session model for WhatsApp interactions. The message flow is centrally routed in `controllers/webhook.js`.

When an incoming message arrives:

1. It normalizes the sender phone number and trims the message body
2. It looks up whether the sender has an active conversation session
3. It checks whether the sender is already registered as a salon owner or returning client
4. It routes the message to the correct controller depending on the flow state

The router checks several state categories:

- registration states for salon setup
- admin states for salon owner management
- client states for booking and appointment handling
- special command routes such as `register` and `book <CODE>`

This means the project is not just a generic REST app; it is a stateful WhatsApp bot with workflow-driven interaction logic.

## Main business flows

### 1. Salon registration flow

A salon owner sends `register` (or taps the self-serve registration link):

```text
https://wa.me/<BOT_PHONE_NUMBER>?text=To%20get%20started%2C%20send%20this%20message%20to%20register%20your%20business%20on%20OnTime%20-%20REGISTER
```

The app then collects information over WhatsApp such as:

- salon name
- location
- working hours
- initial service name and pricing
- additional services if needed

Once registration is completed, the salon becomes active in the platform and may receive a booking link or contact method for clients.

### 2. Salon owner dashboard flow

Once a tenant is registered, the owner can interact with the bot to:

- list services
- add or remove services
- view working hours
- see upcoming bookings
- cancel appointments
- retrieve a booking link
- ask for help
- reset the session

This logic is handled mainly by `controllers/admin.js`.

### 3. Client booking flow

A client enters the system either through a pre-filled booking CTA link like:

```text
https://wa.me/<BOT_PHONE_NUMBER>?text=To%20get%20started%2C%20send%20this%20message%20to%20start%20booking%20-%20BOOK%207K9P
```

(legacy `book <CODE>` links and manual `BOOK 7K9P` messages remain fully supported) or by interacting with a salon that already knows their number.

The client flow usually includes:

- identify the client
- select or confirm a service
- choose a date
- choose a time slot
- confirm booking
- receive a confirmation message

This logic is handled by `controllers/client.js` and the scheduler logic in `services/scheduler.js`.

### 4. Notification and reminder system

Background jobs run automatically in the app and send messages to salon owners or clients. The project includes:

- daily schedule notifications
- expiration reminder jobs for subscriptions
- appointment notifications and reminders as relevant to the flow

These are driven by `services/notifications.js` and `services/subscriptionReminder.js`.

## Super admin system

The platform includes a web dashboard exposed under `/admin` for a super admin user.

The route layer is defined in `routes/superAdmin.js` and it supports:

- login and authentication
- overview page with platform stats
- salon list and details
- subscription management
- settings configuration
- trial period updates
- subscription fee management
- password updates

Authentication is enforced by `middleware/superAdminAuth.js` and uses a session-based login flow.

This gives a centralized operator full visibility into the business without exposing core app logic directly to salon owners.

## WhatsApp provider configuration

The project supports two inbound/outbound messaging strategies:

### Twilio WhatsApp

Set:

```env
WHATSAPP_PROVIDER=twilio
TWILIO_ACCOUNT_SID=...
TWILIO_AUTH_TOKEN=...
TWILIO_WHATSAPP_NUMBER=+14155238886
BOT_PHONE_NUMBER=+14155238886
```

This uses Twilio to send and receive WhatsApp messages.

### WhatsApp Web

Set:

```env
WHATSAPP_PROVIDER=whatsapp-web
```

When configured with WhatsApp Web, the app initializes a browser-backed WhatsApp client and exposes QR code endpoints for device pairing. The QR page is available at:

- `/qr` for the scanning page
- `/whatsapp/status` for runtime status

This is useful for local development or environments where Twilio is not available.

## Environment variables

A typical `.env` file looks like this:

```env
PORT=3000
NODE_ENV=development
SESSION_SECRET=your-very-secret-session-key
DATABASE_URL=postgresql://postgres:postgres@localhost:5432/ontime
REDIS_URL=redis://localhost:6379

WHATSAPP_PROVIDER=twilio
TWILIO_ACCOUNT_SID=your_sid
TWILIO_AUTH_TOKEN=your_auth_token
TWILIO_WHATSAPP_NUMBER=+14155238886
BOT_PHONE_NUMBER=+14155238886

TZ=Africa/Harare
LOG_LEVEL=info
```

Notes:

- `DATABASE_URL` is the primary PostgreSQL connection string
- `REDIS_URL` is used for session and conversational state management
- `WHATSAPP_PROVIDER` chooses the messaging backend
- `SESSION_SECRET` is required for the admin dashboard session
- `TZ` should remain aligned with Harare time if the business operates in that timezone

## Local development setup

### 1. Install dependencies

```bash
npm install
```

### 2. Configure environment variables

Create a `.env` file in the project root and fill in the variables described above.

### 3. Start PostgreSQL

Make sure PostgreSQL is running and the target database exists.

```bash
createdb ontime
```

### 4. Start Redis

```bash
redis-server
```

### 5. Run the app

```bash
npm start
```

For development with auto-reload:

```bash
npm run dev
```

### 6. Expose the webhook locally

If you need to test the WhatsApp webhook with Twilio, expose the local server using ngrok:

```bash
ngrok http 3000
```

Then set Twilio to point to:

```text
https://your-ngrok-url.ngrok.io/webhook
```

## Available npm scripts

```bash
npm start
npm run dev
npm run db:init
npm run migrate:all
npm run migrate:db-reset
npm run migrate:subscription-fees
npm run migrate:subscriptions
npm run migrate:revenue-records
```

### Script meanings

- `npm start` starts the production-style server
- `npm run dev` starts with nodemon for live reload
- `npm run db:init` initializes the database schema
- migration scripts apply repository-specific database updates

## Important code entry points

These files are especially important when onboarding a new developer:

- `server.js` — application boot and background initialization
- `controllers/webhook.js` — message routing logic
- `controllers/admin.js` — salon owner command handling
- `controllers/client.js` — client booking flow
- `services/session.js` — session state management
- `services/notifications.js` — scheduled reminders and daily alerts
- `services/scheduler.js` — availability and appointment scheduling
- `config/db.js` — PostgreSQL connection and query wrapper
- `routes/superAdmin.js` — admin dashboard web pages and logic
- `sql/schema.sql` — core database structure

## Security and operational notes

This project has some practical operational concerns to be aware of:

- The app relies on session-based admin access and should use a strong `SESSION_SECRET` in production
- Super admin credentials and environment variables should never be committed to source control
- The WhatsApp webhook endpoint must be kept behind secure and correctly configured public exposure
- Background jobs may run without blocking the HTTP server, so startup should be considered asynchronous and resilient
- Database initialization is attempted during startup, but errors are logged rather than crashing the process so the server can still boot for health checks

## Deployment notes

The app is built to work in cloud hosting environments such as Railway, Render, Heroku, or VPS-based deployments.

For deployment, ensure:

- Postgres is provisioned and `DATABASE_URL` is set
- Redis is provisioned and `REDIS_URL` is set
- `PORT` is supplied by the host platform
- `NODE_ENV=production` is configured
- the webhook URL is reachable from the internet if using Twilio
- a secure `SESSION_SECRET` is set

The project exposes `/health` for platform health checks, which is useful for orchestration systems.

## Troubleshooting

### Database connection issues

Check these first:

- `DATABASE_URL` format
- PostgreSQL is running
- database permissions are valid
- SSL settings for managed hosting environments

### Redis/session issues

Symptoms include missing state during conversations or broken flows. Confirm:

- `REDIS_URL` is correct
- Redis server is running
- session TTL and state logic are still compatible with expected user flows

### WhatsApp not responding

Common causes:

- Twilio sandbox not configured correctly
- invalid or missing webhook URL
- wrong `WHATSAPP_PROVIDER`
- QR pairing not complete when using WhatsApp Web

### Admin dashboard not loading

Check:

- `SESSION_SECRET` is set
- `superAdmin` records exist in the database
- login routes are reachable and not blocked by middleware

## Recommended developer workflow

When working in this codebase:

1. Understand the state flow before changing a conversation feature
2. Keep database access inside `models/` or service wrappers, not directly in handlers
3. Reuse `logger` for diagnostics rather than console-only output
4. Keep migration SQL in the `sql/` folder and update migration scripts when schema changes are required
5. Validate message flows end-to-end with the simulator or a real WhatsApp test environment when possible

## Contribution guidelines

- Keep business logic separated from route handlers
- Prefer model/service-level abstractions over ad hoc SQL inside controllers
- Document schema or workflow changes in the migration files and this README
- When adding new conversational states, update the state-router logic in `controllers/webhook.js`
- Add context in logs so that message failures can be diagnosed quickly

## Summary

OnTime is a conversational multi-tenant booking system built around WhatsApp as the primary interface. Its major strengths are its stateful bot design, tenancy model, scheduling logic, and admin management functions. Developers working on the project should focus on the interaction flow, database model, and notification jobs, because those are the central parts of the platform's business logic.

If you are onboarding to this repository, start with these files in order:

1. `server.js`
2. `controllers/webhook.js`
3. `controllers/admin.js`
4. `controllers/client.js`
5. `services/session.js`
6. `models/tenant.js`
7. `sql/schema.sql`
8. `routes/superAdmin.js`

That path will give a developer a clear understanding of how the system moves from WhatsApp input to tenant data, scheduling logic, and final booking outcomes.
