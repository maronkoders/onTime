---
name: ontime-growth-agent
description: >-
  End-to-end growth, lead discovery, WhatsApp Web pitching, and salon onboarding
  workflow for OnTime. Use this skill when the user asks to find Harare hairdressers,
  nail techs, or barbers on social media (TikTok, Instagram, Facebook, Google Maps),
  capture contact screenshots, parse and personalize leads into local JSON/CSV files,
  draft and manage WhatsApp Web sales conversations in the client chat box before
  sending, or onboard an interested client into OnTime with WhatsApp Bot handoff.
---

# OnTime Growth & Onboarding Agent

Automates solo-founder lead discovery, contact parsing, personalized WhatsApp Web pitching, and Done-For-You salon onboarding for **OnTime** while keeping human review in the WhatsApp chat box so accounts stay safe from bans.

## Browser Profile Configuration

- **Default Chrome Profile:** Always use the already-open Chrome profile **`highforcet@gmail.com`** for all social media discovery (TikTok, Instagram, Facebook, Google Maps) and WhatsApp Web (`https://web.whatsapp.com`) tasks unless the user explicitly specifies a different profile. Pass `highforcet@gmail.com` verbatim when delegating to the `browser` subagent.

## Hard Guardrails (Always Enforce)

1. **Draft in Client Chat — Never Auto-Send:** When messaging or replying on `https://web.whatsapp.com`, always open the client's chat and pre-fill the drafted message inside the WhatsApp message input box **without clicking Send or pressing Enter**. Pause and tell the user the draft is ready in the chat to review and send.
2. **Never Bypass Logins or CAPTCHAs:** If TikTok, Instagram, Facebook, Google Maps, or WhatsApp Web shows a login screen, QR code, or CAPTCHA/human verification, pause immediately and ask the user to complete it in the visible browser window.
3. **Protect the Live Bot SIM:** Confirm the logged-in WhatsApp Web account is the user's outreach SIM—never `BOT_PHONE_NUMBER` (`+263786546723` in `.env`). Respect the daily cap of **15–20 new cold leads/day**.
4. **Never Register Clients From the Founder's Phone:** Sending `register` to the OnTime Bot from the founder's WhatsApp binds `owner_phone` to the founder. Always provision interested salons under the **client's real `+263` phone** using [onboard-salon.js](./scripts/onboard-salon.js) (or send the client the self-serve CTA registration link `https://wa.me/<BOT>?text=To%20get%20started%2C%20send%20this%20message%20to%20register%20your%20business%20on%20OnTime%20-%20REGISTER` to tap & send from their own phone).

---

## Workflow

### Phase 1: Initialize & Check Daily Quota

Run the local lead store check and sync existing OnTime tenants:

```powershell
node .agents/skills/ontime-growth-agent/scripts/leads-cli.js init
node .agents/skills/ontime-growth-agent/scripts/leads-cli.js stats
node .agents/skills/ontime-growth-agent/scripts/leads-cli.js sync-tenants
```

- Check `remaining_today_cap` before starting cold outreach.
- Check `due-followups` if the user wants to follow up with existing leads first:
  ```powershell
  node .agents/skills/ontime-growth-agent/scripts/leads-cli.js due-followups
  ```

---

### Phase 2: Multi-Platform Discovery & Contact Screenshots

Read [discovery-playbooks.md](./references/discovery-playbooks.md) for curated Harare queries covering **hairdressers**, **nail techs**, and **barbers** across TikTok, Google Maps, Instagram, and Facebook.

1. Delegate browsing to the `browser` subagent with a clear target count (e.g., 10–15 qualified profiles) and chosen platform(s)/categories.
2. For each qualified Harare prospect showing a Zimbabwe mobile number (`077...`, `078...`, `071...`, `073...`, `+263...`):
   - Capture a screenshot of the profile/bio/listing showing their name, specialty, and number.
   - Save the screenshot to `leads/screenshots/<platform>_<slug-handle>_<YYYYMMDD>.png`.
   - Record the profile URL, handle, and visible bio text.
3. If the browser subagent hits a login wall or CAPTCHA, pause and ask the user to sign in or solve it in the open tab, then resume the same browser subagent via `send_message`.

---

### Phase 3: Vision Lead Parsing, Deduplication & Personalization

Read [whatsapp-pitch-playbook.md](./references/whatsapp-pitch-playbook.md) for category-specific Stage 1 opener templates.

1. Inspect each saved screenshot using `read_file` to verify the exact phone number, salon/stylist name, category (`hairdresser` | `nail_tech` | `barber`), suburb, and specialty (e.g., *knotless braids*, *BIAB nails*, *skin fades*).
2. Write a **unique, warm, plain-text Stage 1 opener** for each prospect (no links or videos on message #1).
3. Save leads into `leads/leads.json` (which auto-syncs `leads/leads.csv` and deduplicates normalized `+263` phone numbers):
   ```powershell
   node .agents/skills/ontime-growth-agent/scripts/leads-cli.js add --json-file leads/batch_tmp.json
   ```
   *(Or use individual `--name`, `--phone`, `--category`, `--platform`, `--handle`, `--suburb`, `--specialty`, `--screenshot`, `--pitch` flags.)*
4. Validate creation by running `leads-cli.js list --status drafted`.

---

### Phase 4: WhatsApp Web Pitching (Draft-in-Chat Review Loop)

1. **For new cold leads (`status: drafted`):**
   - Get the pre-filled WhatsApp Web URL:
     ```powershell
     node .agents/skills/ontime-growth-agent/scripts/leads-cli.js wa-url --id L0001
     ```
   - Use the `browser` subagent to open `wa_web_url` in the user's logged-in `https://web.whatsapp.com` tab so the client chat opens with the personalized message **visible inside the message input box**.
   - **Stop before sending.** Report to the user: lead name, category, phone, and confirm the draft is sitting in the WhatsApp input box ready for them to review and hit Send.
   - Once the user confirms it was sent, mark it messaged (auto-schedules a Day-3 follow-up):
     ```powershell
     node .agents/skills/ontime-growth-agent/scripts/leads-cli.js update --id L0001 --status messaged
     ```

2. **For incoming replies & ongoing pitching (`messaged` / `replied` / `pitching`):**
   - Use the `browser` subagent to inspect unread or active lead threads on `https://web.whatsapp.com` (read the client's latest messages or capture a screenshot if they sent a price-list image).
   - Consult [whatsapp-pitch-playbook.md](./references/whatsapp-pitch-playbook.md) to craft a concise, helpful response (answering pricing/EcoCash/InnBucks questions, offering the 14-day free trial, or requesting salon name + hours + price list for Done-For-You setup).
   - Type/populate the drafted reply into that client's WhatsApp Web compose box **without clicking Send**, pause for the user to review & send, and update the lead record:
     ```powershell
     node .agents/skills/ontime-growth-agent/scripts/leads-cli.js update --id L0001 --status pitching --last-reply "..." --notes "..."
     ```

---

### Phase 5: Initial Onboarding & WhatsApp Bot Handoff

Once a prospect agrees to try OnTime and provides their salon name, Harare location, working hours, and services/prices (text or photo):

1. If they sent a price-list image in WhatsApp, inspect it via `read_file` to extract every service name, duration (estimate sensible defaults if omitted), and USD price.
2. Write an onboarding JSON file (e.g., `leads/onboard_L0001.json`) using the schema documented in [onboard-salon.js](./scripts/onboard-salon.js).
3. **Validate first with `--dry-run`:**
   ```powershell
   node .agents/skills/ontime-growth-agent/scripts/onboard-salon.js --input leads/onboard_L0001.json --dry-run
   ```
4. Show the parsed salon summary (name, owner phone, hours, services) to the user for quick verification, then run without `--dry-run`:
   ```powershell
   node .agents/skills/ontime-growth-agent/scripts/onboard-salon.js --input leads/onboard_L0001.json
   ```
   This provisions the tenant, services, and 14-day free trial directly in PostgreSQL under the **client's actual `+263` phone number** and updates `leads/leads.json` & `leads/leads.csv` to `onboarded`.
5. **Draft the Handoff Message in WhatsApp Web:**
   - Open the script's `wa_web_draft_url` in the client's WhatsApp Web chat box (do NOT auto-send).
   - The draft delivers:
     - Their live **Client Booking Link** (`https://wa.me/263786546723?text=To%20get%20started%2C%20send%20this%20message%20to%20start%20booking%20-%20BOOK%20<CODE>`) ready to paste into their TikTok/Instagram bio
     - Their one-tap **OnTime WhatsApp Bot Owner Link** (`https://wa.me/263786546723?text=help`) so when they tap it from *their own* phone, the OnTime Bot immediately welcomes them as the verified salon owner with full `1`–`11` menu access.
6. **Verify Onboarding:**
   - Confirm the new salon appears in the Super Admin dashboard (`/admin/salons`) and `leads-cli.js stats` reflects the conversion.

---

## Files & Scripts Reference

- [scripts/leads-cli.js](./scripts/leads-cli.js) — Local JSON/CSV lead CRM, Zimbabwe phone normalizer, deduplicator, `wa_web_url` builder, follow-up tracker, and PostgreSQL tenant sync.
- [scripts/onboard-salon.js](./scripts/onboard-salon.js) — Done-For-You salon provisioning under the client's real `+263` phone + WhatsApp Bot handoff generator (`--dry-run` supported).
- [references/discovery-playbooks.md](./references/discovery-playbooks.md) — Platform search queries, qualification checklist, screenshot naming, and compliance rules.
- [references/whatsapp-pitch-playbook.md](./references/whatsapp-pitch-playbook.md) — Soft openers by category, objection handling, onboarding collection, and anti-ban rules.
