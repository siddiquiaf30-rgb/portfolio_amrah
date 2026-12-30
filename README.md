# AMRAH SIDDIQUI — Portfolio Website

Netflix-style video portfolio for **AMRAH SIDDIQUI — Content Creator**.
This replaces the previous portfolio design. Changes will keep being made
gradually on this version.

**Status: saved in GitHub, not live yet.** This repository is the code
backup / pre-live copy. The site goes live only when the owner says the
changes are final.

## Folder structure

- **Social Media Campaigns**
  - Adam Azam
  - Solar Fusion Power
- **Sample Reels**
  - Real Estate
  - Hospitality & Cafes
  - NGOs

No videos are added yet — every folder shows "Coming soon" until video
links are added.

The page also has a **QR Menu Pages** section with sample-labelled cards
for the cafe QR menu pages (Burning Brownie, River Gardens Café,
Kennington Lane Cafe). These are sample pages, not the cafes' official
pages. The River Gardens Café and Kennington Lane Cafe demo links are
added; the Burning Brownie demo link is still pending, so that card
shows "Link coming soon".

## How to add a QR menu page link

1. Open `videos.json` in this repository.
2. Find the `qrPages` list and paste the demo link into the `url` field
   of the matching cafe, for example:

   ```json
   { "name": "Burning Brownie", "url": "https://example.com/burning-brownie-menu" }
   ```

3. Commit the change. The card then shows "View Sample" and opens the
   link in a new tab. Leave `url` empty (`""`) to keep
   "Link coming soon".

## How to add a video (Google Drive link)

Videos live on Google Drive; the website only stores the link.

1. Upload the video to Google Drive.
2. Set its sharing to **Anyone with the link — Viewer**.
   Without this, visitors cannot play the video on the website.
3. Copy the file's share link (an individual file link, not a folder link).
4. Open `videos.json` in this repository and add an entry inside the
   `videos` list of the right subfolder, for example:

   ```json
   { "title": "My Reel Title", "driveUrl": "https://drive.google.com/file/d/FILE_ID/view?usp=sharing" }
   ```

5. Commit the change. The website turns the Drive link into an embedded
   player automatically and pulls the poster image from Drive.
   An optional `"poster"` image URL can be added to the entry to override
   the Drive poster.

## Admin login

The **Admin Login** button on the page is a placeholder in this saved
copy — it is not a real lock, and no email check is hard-coded into the
public code. When the site goes live, the real admin area (add videos
from the page itself, category-wise) will be protected with
**Cloudflare Access** using an email one-time PIN restricted to the
owner's admin email, with video entries kept in Cloudflare storage.
Until then, videos are added by editing `videos.json` as above.

## Files

- `index.html` — the whole page (dark Netflix-style layout, folder rows,
  QR menu pages section, Drive video player, services, contact).
- `videos.json` — folder structure, video entries and QR menu page
  links (`qrPages`). This is the file to edit when adding videos or
  QR menu links.
- `videos/` — kept from the earlier version; not used by the current
  design, which plays videos from Google Drive links.

## Changes

Theme, colours, text, folders and video order can be changed any time.
Contact details (email, WhatsApp, social links) show "Coming soon"
until the owner provides the ones to publish.
