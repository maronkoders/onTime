# OnTime — Future Features Backlog

> **Purpose:** Capture researched product ideas, unit economics, pros/cons, and implementation notes before writing any code so future releases stay profitable, focused, and easy to execute.
>
> **Last updated:** December 23, 2026 (current live version: `v1.5.1`)

---

## 1. Loyalty Points & Client Retention

**Status:** Planned / Needs Real-World Validation (no code written yet)  
**Goal:** Help salon owners keep clients coming back and justify OnTime's **$15/month** subscription (or a future higher "Pro" tier) — **without** hurting salon margins.

---

### 1.1 Why "Buy 5, Get 1 Free" Does NOT Work

Some salon owners initially suggest: *"Come 5 times, get your 6th visit FREE."*

On a **$20 service**, here is what actually happens:
- **5 paid visits = $100 revenue across 6 appointments** — an effective price of **$16.67/visit**.
- **Flat 16.7% revenue loss** right off the top.
- On that 6th visit, the stylist earns **$0 cash** while still paying for products, electricity, rent, and **2–4 hours of chair time** that could have gone to a full-paying client.

**Core Principle:** Never give away a full free chair slot. Give a **small, capped reward that requires another paid visit**, keeping the effective discount around **3%–5%** while still hooking the client psychologically.

---

### 1.2 Three Profitable Loyalty Models (Math on a $20 Service)

| Model | How It Works | Total Earned (6 Visits) | Effective Discount | Best For |
| :--- | :--- | :--- | :--- | :--- |
| **Buy 5, Get 1 FREE** ❌ | 6th visit is $0 | $100 *(1 unpaid slot)* | **16.7%** | Avoid |
| **1. Spend Points → Voucher** ⭐ *(Recommended)* | **1 pt per $1 spent.** At **100 pts**, get **$5 off** a future booking of **$15+** | **$115** *(client pays $15 on visit 6)* | **4.2%** | Works fairly for both $10 nails & $50 braids |
| **2. Visit Stamps → Capped % Off** | 5 completed visits = **20% off** the 6th *(capped at e.g. $5)* | **$116** *(client pays $16 on visit 6)* | **3.3%** | Owners who prefer simple visit counts |
| **3. Free Low-Cost Add-On** | 4–5 completed visits = **free perk** *(e.g. wash, oil treatment, 2-finger nail art)* | **$120** *(+ ~$1 product cost)* | **~1%–2%** | Stylists who want $0 cash discount |

#### Why Option 1 (Spend-Based Points) Is the Strongest Default
- **Fair across service prices:** A client booking **two $50 knotless braid sessions** earns 100 pts just as fairly as a client booking **five $20 nail sets**. It prevents gaming the system with cheap services to unlock an expensive free session. *(Example on two $50 sessions + $5 off a third $50 session: $145 earned on $150 = **3.3% discount**.)*
- **Zero free slots:** The owner *always* receives real cash on the rewarded visit (e.g. $15 instead of $0).
- **Encourages faster repeat bookings:** Pairing **$5 off** with a **$15+ minimum booking** and **60-day expiry** motivates clients to rebook sooner instead of drifting away.

---

### 1.3 "Owner Protection" Rules

Guardrails that make the feature financially sensible and convince salon owners to switch it ON:

1. **Earned only after `DONE <id>`:** Never award points for pending, cancelled, expired, or no-show bookings.
2. **Minimum spend + expiry:** Reward only applies to bookings above a minimum amount (e.g. **$15+**) and expires after a set window (e.g. **60 days**) to create urgency.
3. **Never removes deposit protection:** Booking Deposit + Proof of Payment still applies so the slot stays protected from no-shows.
4. **Optional slow-day / off-peak rule:** Allow salons to restrict reward redemptions to quieter days (e.g. **Mon–Thu**) so peak Friday/Saturday slots remain 100% full-price.
5. **Optional Refer-a-Friend bonus *(future extension)*:** Reward **$2–$3 off** *only after* a referred friend completes their first paid visit.
6. **The WhatsApp Hook (progress-bar psychology):** Immediately after an appointment is marked `DONE`, send the client a progress update:

```text
Thank you for visiting [Salon Name]! 💕
You earned +20 loyalty points!

Your balance: 80 / 100 pts
Just $20 more to unlock $5 OFF your next booking!
(Expires in 60 days)
```

Seeing `80 / 100 pts` makes clients think *"I'm only one visit away — I'm not switching to another hairdresser."*

---

### 1.4 Pros

**For the salon owner**
- **Retains clients without slashing prices:** A client with saved points thinks twice before trying a cheaper stylist down the road.
- **Replaces lost paper punch cards:** Lives completely inside WhatsApp — nothing gets lost, printed, or manually tracked.
- **Drives rebooking automatically:** Post-visit progress updates and expiry nudges pull clients back without manual chasing in DMs.
- **Encourages cleaner admin habits:** Requiring `DONE` to award points motivates owners to track completed visits accurately.

**For OnTime (as a $15/month SaaS)**
- **Stronger sales pitch:** Moves OnTime from *"stops missed bookings and double bookings"* (cost saver) to *"also brings clients back"* (revenue generator).
- **Higher retention / lower churn (stickiness):** Once a salon has 50–100 clients with active points stored in OnTime, switching away becomes much harder.
- **Easier ROI proof:** Lets OnTime later report *"X repeat bookings came back through loyalty this month"* to make renewals effortless.

---

### 1.5 Cons & Real-World Risks

1. **The "forgot to mark `DONE`" trap *(biggest operational risk)*:**
   - If a busy hairdresser forgets to mark an appointment `DONE`, the client never receives points and gets frustrated with both the owner and OnTime.
   - Regulars who sometimes book via direct phone call or walk-in won't get points automatically, creating perceived unfairness.
2. **Discounting regulars who would have paid full price anyway:**
   - If a loyal client already visits every 4 weeks at $20, giving her $5 off every 5th visit returns $5 of profit the salon would have kept — *unless* loyalty increases visit frequency, boosts spend per visit, or prevents her from switching competitors.
3. **Edge cases & WhatsApp disputes:**
   - *"Can I transfer points to my sister?"*
   - *"I booked using my husband's WhatsApp — merge my points!"*
   - *"Why did my points expire?"*
   - *"I changed my style in the chair and paid $35 instead of $20 — why did I only get 20 points?"*
   - Variable chair-side pricing (extra hair, length, add-ons) means booked price ≠ final cash paid sometimes.
4. **Deposit + voucher math confusion:**
   - If a salon charges an **$11 deposit** on a **$20 service** and the client applies a **$5 voucher**, clients will ask whether they owe `$11 deposit + $4 balance` or `$6 deposit + $9 balance`. Rules must be crystal clear before mixing vouchers with Proof of Payment.
5. **Low-adoption risk:**
   - Owners often love the *idea* of loyalty but don't explain it to clients or maintain the rules. Unused features add code and support overhead with zero benefit.
6. **Extra WhatsApp message cost after Meta Cloud API migration:**
   - Standalone reminders/expiry blasts add ~$0.004/message (Rest of Africa / Zimbabwe rates). Keep messaging lean by bundling point updates into existing booking/thank-you messages instead of sending separate notifications.
7. **Early-stage focus risk:**
   - At v1.5.1 with early paying salons, keeping the core flow (`Booking → Deposit POP → Approval → DONE`) rock-solid matters more than layering extra rules too early.

---

### 1.6 How It Would Fit Into OnTime (Architecture Notes)

When ready to build (on `develop` + Neon `dev` branch, with non-destructive forward-only migrations):

- **Configuration:** Per-salon toggle & settings inside the existing form-only `/s/<token>` setup editor (alongside Booking Deposits):
  - Enabled ON/OFF (default OFF so existing salons aren't disrupted)
  - Mode (Spend-based points vs. Visit stamps)
  - Threshold (e.g. `100 pts` or `5 visits`)
  - Reward value/cap (e.g. `$5 off` or free add-on description)
  - Minimum booking price (e.g. `$15`)
  - Expiry window (e.g. `60 days`)
  - Optional off-peak days restriction (e.g. Mon–Thu)
- **Trigger:** Auto-award points only when the owner runs `DONE <id>` (reusable across both Baileys and Meta Cloud API).
- **Client access:** Show point balance automatically in post-visit thank-you messages, plus a simple `POINTS` / `REWARDS` WhatsApp command.
- **Deposit interaction:** Define a single clear rule up front (e.g. voucher reduces the *remaining balance* due at the salon, while deposit rules stay unchanged — or minimum deposit is always capped at the discounted total).

---

### 1.7 Honest Bottom Line & Validation Plan

- **Should we build it eventually?** **Yes** — strong differentiator, stickiness, and potential upsell to a higher tier (e.g. $20/month "Pro").
- **Should we build it immediately?** **Validate first.** Ask current/early paying salons over the next 2–3 weeks:
  > *"We're testing a VIP Repeat Reward feature next — would you prefer **$5 off after $100 spent**, or a **free small add-on (like a wash/treatment) after 5 visits**?"*

#### Open Questions to Answer Before Coding
1. Are Harare salon owners mainly trying to **win back quiet/ghosting clients** (where a simpler *"we miss you"* 30-day reminder might work better than points), or **stop regulars from switching to cheaper competitors**?
2. Should v1 support **both modes** (Spend Points + Visit Stamps), **Spend Points only**, or **Visit Stamps + Free Add-On only**?
3. Should the optional **Mon–Thu off-peak redemption** rule be included in v1?
4. How should **vouchers interact with booking deposits** (discount off remaining balance vs. discount off total + deposit)?
5. Should owners be allowed to **adjust points manually** when a client changes her style/price in the chair?
