# Multi-Platform Lead Discovery Playbook (Harare Beauty & Grooming)

Use this guide when searching social media and business directories for **hairdressers**, **nail techs**, and **barbers** in Harare (and surrounding areas).

## Target Categories & Search Queries

Rotate queries across platforms so you find fresh prospects every session.

### 1. TikTok (`https://www.tiktok.com`)
Search by hashtag and keyword (Users tab + Top Videos):
- **Hairdressers:** `#hararehairstylist`, `#hararebraids`, `#hararehairsalon`, `#zimbabwehairstylist`, `#knotlessbraidsharare`, `#wiginstallharare`, `#hararelocs`, `#hararehairdresser`
- **Nail Techs:** `#hararenails`, `#hararenailtech`, `#nailtechzimbabwe`, `#acrylicnailsharare`, `#gelnailszimbabwe`
- **Barbers:** `#hararebarber`, `#hararebarbershop`, `#zimbabwebarber`, `#fadeharare`, `#groomingharare`

**Where to find phone numbers on TikTok:**
- Profile bio text (`App/Call 077...`, `Bookings: +263...`, `WA 078...`)
- Bio link (`wa.me/263...`, Linktree, Instagram handle cross-link)
- Pinned video captions or video overlay text (price lists / booking instructions)

### 2. Google Maps (`https://www.google.com/maps`)
Fastest source of verified public business phone numbers and exact Harare suburbs (rarely gated by login):
- `"hair salon Harare"`, `"braiding salon Avondale Harare"`, `"beauty salon Borrowdale"`, `"hairdresser Harare CBD"`, `"salon Eastlea Harare"`, `"salon Belgravia Harare"`, `"salon Mount Pleasant Harare"`
- `"nail salon Harare"`, `"nail tech Avondale"`, `"nail bar Borrowdale"`
- `"barber shop Harare"`, `"barber Avondale Harare"`, `"barbershop Borrowdale"`, `"barbershop Harare CBD"`

### 3. Instagram (`https://www.instagram.com`)
Search tags/accounts (if logged in on Chrome):
- `#hararehairstylist`, `#hararebraids`, `#hararenailtech`, `#hararebarber`, `#hararebeauty`
- Check bio, Contact/WhatsApp button, and `Bookings` / `Prices` story highlights.

### 4. Facebook Pages (`https://www.facebook.com`)
Search Pages / Places:
- `"Hair Salon Harare"`, `"Braids Harare"`, `"Nail Tech Harare"`, `"Barber Shop Harare"`
- Check the **Intro / About** card for WhatsApp number, suburb, and operating hours.

---

## Qualification Checklist (Before Saving a Lead)

Only add prospects who meet **all** criteria:
1. Located in **Harare** (or Zimbabwe if the user broadens scope).
2. Actively posting or accepting appointments (hairdresser, nail tech, or barber).
3. Has a visible **Zimbabwe mobile/WhatsApp number** (`077...`, `078...`, `071...`, `073...`, or `+2637...`).
4. Does **not** already use an automated OnTime link (`wa.me/...BOOK%20...` or `wa.me/...text=book`).

---

## Screenshot Capture & Vision Parsing Rules

1. **Always capture proof of the number & profile**:
   - When viewing a qualified profile/listing in the browser subagent, save a screenshot showing the business name, handle, specialty/services, and phone number.
   - Store or copy screenshots into `leads/screenshots/` using clean names:
     `<platform>_<slug-handle>_<YYYYMMDD>.png`
     *(Example: `leads/screenshots/tiktok_glambyrudo_20261220.png`)*
2. **Parse directly with multimodal vision** (`read_file` on the saved screenshot):
   - Extract: `name`, `phone` (normalize to `+2637XXXXXXXX`), `category` (`hairdresser` | `nail_tech` | `barber`), `platform`, `handle`, `suburb`, `specialty` (e.g., *knotless braids & wig installs*, *acrylic & BIAB nails*, *skin fades & beard trims*).
3. **Platform Safety & Compliance**:
   - **Never attempt to solve, bypass, or work around CAPTCHAs, puzzle sliders, or login walls.**
   - If TikTok, Instagram, or Facebook prompts for login or human verification, pause immediately, ask the user to complete it in the visible browser window, and resume once confirmed.
   - Keep browsing natural (inspect 10–25 profiles per run; do not spam rapid page loads).
