# WhatsApp Web Pitching, Follow-Up & Onboarding Playbook

## Critical Safety & Anti-Ban Rules

1. **Draft-Only in Client Chat (Mandatory Human Review):**
   - Open the prospect's chat on `https://web.whatsapp.com` (using `wa_web_url` from `leads-cli.js`, which pre-fills the message input box, or by typing into the chat compose box).
   - **NEVER press Enter or click the Send button automatically** unless the user has explicitly reviewed that exact drafted message and asked you to send it.
   - Pause with the message visibly populated inside the WhatsApp Web chat input box so the user can inspect, tweak if needed, and press Send themselves.
2. **Protect Your Live OnTime Bot Number:**
   - Always run outreach from a **separate WhatsApp Business SIM** logged into WhatsApp Web—never from `BOT_PHONE_NUMBER` (`+263786546723` in `.env`).
3. **Daily Volume Cap:**
   - Max **15–20 new cold openers per day**. Check `leads-cli.js stats` before starting a batch.
4. **Never Spam Media or Links on Message #1:**
   - First message must be short, personalized plain text (no video, no external links). Only share the demo video or booking links *after* the prospect replies.

---

## Stage 1: Personalized Soft Opener (By Category)

Always customize `[Name]`, `[Platform]`, `[Specialty]`, and `[Suburb]` from the parsed lead record so no two messages are identical.

### Hairdresser
> Hi [Name] 👋 saw your [knotless braids / silk press / wig install] work on [TikTok/Instagram] — looks super clean! Quick question: do you still handle all your [Suburb/Harare] bookings manually in WhatsApp DMs, or do you already use an automated booking link?

### Nail Tech
> Hi [Name] 👋 loved your [acrylic / BIAB / gel] nail sets on [TikTok/Instagram]! Quick question — when you're busy doing a client's nails, do you reply to booking DMs manually later or do you have an automatic WhatsApp booking link?

### Barber
> Hi [Name] 👋 saw your [skin fades / cuts] on [TikTok/Google Maps] — sharp work! Quick question: do your [Suburb/Harare] clients still text back and forth to find open slots, or do you use an automatic WhatsApp booking assistant?

---

## Stage 2: Pitching After They Reply

When the prospect replies (e.g., *"Manually in DMs"*, *"Tell me more"*, *"How does it work?"*):

1. **Explain the value in 3 crisp lines (no jargon):**
   > Totally understand — replying while your hands are busy costs bookings! I built **OnTime**, a WhatsApp booking assistant made for Harare stylists/barbers/nail techs:
   > • Clients tap 1 link in your TikTok/IG bio, pick a service & open time slot on WhatsApp (no app download)
   > • Prevents double bookings & lets clients reschedule/cancel automatically
   > • Sends you an instant WhatsApp alert for every new booking + daily schedule
   >
   > Want to see a quick demo or try it **free for 14 days**?

2. **Common Objections & Natural Responses:**
   - **"How much is it?"**
     > First **14 days are completely free** (no card needed). After that it's just **\$5/month** (or \$12 for 3 months / \$22 for 6 months) via **EcoCash or InnBucks**. One saved booking pays for the whole month!
   - **"I'm too busy to set it up / I'm not tech-savvy."**
     > Zero stress — I'll set it up for you in 3 minutes for free! Just send me:
     > 1. Your salon/brand name & Harare location
     > 2. Your working hours (e.g., Mon–Sat 08:00–17:30)
     > 3. A photo or list of your services & prices
     > I'll load everything into OnTime and send back your ready-to-paste TikTok/IG booking link.
   - **"My clients prefer chatting on WhatsApp, not downloading apps."**
     > That's the best part — **everything stays 100% inside WhatsApp**. Clients never leave WhatsApp or install anything, and you still get their WhatsApp link on every booking if you ever want to chat directly.
   - **"Can I see how it looks first?"**
     > Share the demo video (`ontime-demo.mp4` or a short clip) or let them test a live demo booking link on the OnTime Bot (`https://wa.me/263786546723?text=To%20get%20started%2C%20send%20this%20message%20to%20start%20booking%20-%20BOOK%20<DEMO_CODE>`).

---

## Stage 3: Initial Onboarding (Done-For-You vs. Self-Serve)

### Why You Must NOT Text `REGISTER` to the Bot From Your Own WhatsApp
OnTime binds `tenants.owner_phone` to **the phone number that sends `register`**. If *your* logged-in WhatsApp sends `register` to the bot, the salon gets bound to *your* number instead of the client's!

### Primary Method: Done-For-You Instant Provisioning (`onboard-salon.js`)
1. Collect from the prospect's WhatsApp replies (text or price-list screenshot):
   - Salon/business name
   - Harare location / suburb
   - Working hours per day (default Mon–Sat `09:00-17:00`, Sun `closed`)
   - Services list (`name`, `duration_minutes`, `price` — if they don't give durations, estimate reasonable defaults like Haircut 30m, Gel Nails 45m, Acrylics 75m, Silk Press 60m, Knotless Braids 150m and note they can edit anytime via `EDIT SERVICE`)
2. Validate with `--dry-run`, then run `onboard-salon.js` to create the salon under **the client's actual `+263` phone number** with a 14-day free trial.
3. Pre-fill the script's generated `handoff_message` into the client's WhatsApp Web chat box (containing their live TikTok/IG booking link + one-tap `https://wa.me/263786546723?text=help` link to open the OnTime WhatsApp Bot from *their own* phone as the verified salon owner).

### Alternative Method: Self-Serve via WhatsApp Bot
If the prospect prefers setting it up themselves right on the OnTime WhatsApp Bot, draft this message in their chat:
> Awesome! Just tap this link from your WhatsApp and press **Send** on the pre-filled message (no need to erase or edit it) — the OnTime Bot will guide you step-by-step in under 2 minutes:
> `https://wa.me/263786546723?text=To%20get%20started%2C%20send%20this%20message%20to%20register%20your%20business%20on%20OnTime%20-%20REGISTER`

---

## Stage 4: Follow-Up Cadence

- **Day 3 (No reply to Opener):**
  > Hey [Name] 👋 just following up in case my last message got buried under client DMs! If you'd like a free 14-day WhatsApp booking link for your [TikTok/IG] bio, just reply "yes" and I'll set it up for you.
- **Day 7 (No reply after Day 3):** Stop following up and mark lead `not_interested` (respectful, zero spam).
- **Day 10 of Free Trial (Onboarded client):** Check in, ask how bookings are going, and remind them of the \$5/mo or \$12/3-mo EcoCash/InnBucks options.
