# Research Assistant

Search the web from fields you set, get one block per source, rate each block
from 0 to 5 stars, then write your report in a template of empty fields. The
student types every sentence. The search gives evidence: a source number, a
quote, a photo. A report can be saved as a PDF or shared with a read-only link.
An **Invite** button emails the app link to another student.

## Report templates

**Write** lists your reports. **New report** asks for a name, an optional
assignment text and a template. The app suggests a template when the assignment
text names one, for example words such as *hypothesis* or *results*.

Eight templates are built in: Research report, Lab report, Fieldwork report,
Book report, Case study, Informational report, Analytical report and a Blank
report. Each field has a hint, a word target and one checklist item. The Lab and
Fieldwork templates add typed tables.

On the writing screen the page sits between the **Editing tools** panel and the **Search blocks** panel. Editing tools style the chosen field text and the chosen photo: bold, italic, underline, alignment, headings, lists, photo size, photo side, crop, caption and replace. The panel can also import the student's own notes from a PDF, DOCX or TXT file, paste copied notes, and add or replace a photo from the device. The Search blocks panel lists the searches in the report. Pick a search, pick a field, then send a
block's citation, quote, photo, heading or snippet into that field. Heading and Snippet add the source number too.
**Send to report** adds a colored source box to the page. Drag the box anywhere
on the page. It prints with a Source label and a delete X. It does not count as
your words or as a citation; type `[3]` in your own text to cite the source. **Cite** puts `[3]` in the field you are
typing in. **Quote** puts the snippet in
quote marks with the number. **Photo** adds the picture under the field and you
type the caption. The printed page puts “Figure 1” and “Photo: <source>” around
your caption. **Check** lists what to look at before you print: empty
required fields, fields far below their word target, `[n]` numbers with no
source, photos with no caption, and the total words against the target. Pick a
line to jump to that field. Empty fields do not print. If another tab or
device saves newer words, your save stops and asks which copy to keep: **Keep
my words** or **Use the other copy**. **Read the other copy** shows its text
before you choose, with a mark on every field that differs between the two copies, and **Copy my words first** keeps a copy of your own words. **More** holds Copy as text, a
read-only link for a teacher, old copies and the draft-check switch.

The print sets A4 with 16 mm side margins and puts “Page 2 of 4” at the bottom
of every sheet. The number comes from the app, so the browser's own header and
footer can stay off in the print window.

On the **Write** tab, press **Notes** on a notes report to write and save your
own notes with it. They stay out of the PDF.

**Templates** lists the built-ins and your own. A built-in can be copied and
changed. In the editor you drag the title and name boxes, resize them, and add
or reorder fields with a type, hint, word target and required mark.

Report text saves to the site, so the same student can open it on another
device. The search key and image key still stay in this browser only.

## Live site

https://search-blocks-uyoc2f.freebuff.site

Sign in with Freebuff. The site has its own database and image store. Keys are
not on the server: add them in **Settings** on each device.

To publish a new build, run `bun run build`, then deploy this site again from
the Sites panel in Freebuff Desktop. `deploy.json` points the upload at
`dist/search_blocks/index.js` and `dist/client`.

## Server keys

The live site has server keys in its secrets. They are private to one account:
set `OWNER_SUB` (the Freebuff account id) or `OWNER_EMAIL` (comma separated) in
the site secrets. Only that account then searches with the server keys. Other
signed-in accounts can still use the app with their own keys from Settings.
Without `OWNER_SUB` or `OWNER_EMAIL`, the server keys work for every signed-in
account, as before.

## Start and check

```sh
bun install
bun run dev
bun run typecheck
bun run build
bun test
```

Open the URL printed by Vite. The server binds to `127.0.0.1` and runs the
Worker with a local D1 database and a local `FILES` bucket. With no auth
configuration on a loopback origin, one clearly labelled local preview identity
is used. This fallback never applies on a hosted origin.

## Keys

Open **Settings** in the app header and paste the keys there. They are kept in
this browser only, sent with each request and used for that request only. You
can also put them in `.env` for the whole server; saved keys take priority.
The Settings screen also holds the theme (System, Light or Dark) and the account
status.

| Key | What it does |
| --- | --- |
| Search key | Web search through Exa (`https://api.exa.ai/search`). |
| Refine key (optional) | Extra results for **Refine this search** through Tavily (`https://api.tavily.com/search`). The free plan needs no card. |
| Image key | Image search with Cloud Vision Web Detection. Enable the Vision API and billing on the Google Cloud project. 1,000 images a month are free. |
| Email key | Invite email through Resend. Without a verified sending domain Resend only delivers to your own address. |
| Send invites from | Optional sender, for example `Research Assistant <reports@yourdomain.com>`. Defaults to Resend's test sender. |

Server variables with the same job: `EXA_API_KEY`, `TAVILY_API_KEY`,
`GOOGLE_VISION_API_KEY`, `RESEND_API_KEY`, `MAIL_FROM`. Without a key, that part
of the app shows a setup note; nothing is faked.

## Local use

`bun run dev` runs the app on this computer at `http://127.0.0.1:5173` with a
local database and a local image store. Searches, blocks, reports and images
stay in this project folder (`.wrangler/state`). The only web activity is the
search request to Exa, the refine request to Tavily when you use **Refine this
search**, the image request to Google Vision, and the email to Resend when you
send one. Publishing is optional; without it there is no Freebuff sign-in and
the local preview account is used.

## How it works

- `src/client/App.tsx` — search fields, the block list, stars, undo delete.
- `src/client/Report.tsx` — report view and Print / Save as PDF.
- `src/client/InviteDialog.tsx` — email the app link to another student.
- `src/client/extract.ts` — text from PDF, DOCX and TXT files in the browser.
- `src/worker/app.ts` — the private API, ownership checks and validation.
- `src/worker/providers.ts` — Exa, Tavily, Google Vision and Resend calls.
- `src/worker/research.ts` — query building, include/ignore filters, report.
- `src/worker/db.ts` — D1 schema and row mapping.

Search text, names, locations, include and ignore keywords and the date range
go to Exa (`startPublishedDate` / `endPublishedDate`). Include and ignore
keywords are also checked on the returned title and text. Document text is
added to the query and the file stays with the search. Each result becomes one
block: source name, page title, link, snippet, date, stars and a note.

**Refine this search** sends the same fields, dates, site rules, keywords and
blocked lists to Tavily. Pages already in the search stay out, and only new
blocks are added. A clear note shows when the Tavily key is missing or its free
credits are used up.

Image search sends the file to Cloud Vision Web Detection. Pages that use the
image become blocks, and exact or similar image matches are grouped by site.
Vision finds where an image appears; it does not search the subject of a photo.

An invite goes to `/api/invite`, which sends one short email with the app link
from `MAIL_FROM`. No search, block or report is shared by that email.

**Find** above the text box picks what to look for.

- **Web pages** uses Exa and needs a key.
- **Images** uses Openverse and returns openly licensed photos.
- **Videos** uses the Internet Archive and returns free films.
- **Maps** uses OpenStreetMap and returns places, each with a map link.

The last three are free and need no key. Each photo, film or place becomes one
block. An image block keeps its photo, so the report shows it with the source
under it. If a photo has gone from its site, the app tries the Openverse copy
and then the page's own photo. A result with no picture at all is dropped, so
every image block shows a picture. The report says "Find: images" (or videos,
maps).

## Blocked sites and words

Under a block, **Block site** adds that site to your block list. Press
**Unblock site** to take it out. **Settings → Blocked sites and words** shows
the list and adds words. A new search leaves out blocked sites and any result
that has a blocked word. The list belongs to the account.

## Settings lock

A PIN can protect Settings. With a PIN set, Settings shows only a PIN box until
the PIN is entered. The unlock lasts for that browser tab. A new account sets
its own PIN under **Settings lock**. A forgotten PIN can only be removed in the
database; the app cannot recover it.

## Image, video and map searches

An image, video or map search shows a gallery. Each card has the picture, the
title and the source under it. Press a card to open it bigger. A film plays in
a player. A place opens a bigger map. Press **Block site** under a card to leave
that site out of new searches.

Photos come from Openverse. When Openverse is busy, the search uses Wikimedia
Commons instead. Films come from the Internet Archive. Places come from
OpenStreetMap.

**Settings → Searches you allow** turns image, video, map or historical map
search off for the account. A turned-off search leaves the Find list and is
refused by the server.

### Historical maps

**Find → Historical maps** finds old maps from three free sources: Wikimedia
Commons, the Internet Archive, and the Library of Congress. The search waits at
most five seconds, then answers with the sources that replied. A slow source
gets three and a half seconds. The result message names a source that did not
answer, and counts the maps that were left out because their picture did not
load. The search looks for general old maps. Sanborn fire insurance maps are a
bonus when they match, but the search does not require them. The app removes
extra words such as `collections of` and tries a shorter place query when the
sources find no maps. Each card shows the plate and its year.
Press a card to read the plate at full size.

To keep one time span, type a year in **From year** and **To year** under
Historical maps. A plate with no year is left out when a year range is set.

## Photos in a block

Each block can hold one photo from its source page. Press **Add photo** under
the block. The block opens and shows the photos from that page, with the share
image first. Pick one, or paste an image link. Only the chosen photo stays and
goes to the report. The app saves its own copy, so the report keeps the photo
when the page changes. Use **Edit** to bring your own photo from the computer.

The same **Edit** panel shows the text of the result. Fix a wrong word there.
The report shows the fixed text. The report prints the photo with
"Photo: <site> · <page address>" under it. In the report, **No image in PDF**
leaves the photo out of one block.

## Guides

A guide joins the rated blocks of several searches into one PDF. Rate the
blocks in each search. Then press **Build guide**, type a title such as
"Mushrooms in Alaska", tick the searches, and press **Build guide** again. Only
blocks with 1 star or more go in the guide. Each search makes a small section,
under a heading such as "Search: Mushrooms", in the order you ticked them. The
same source from two searches appears once. A guide is a report: it opens at `/report/<id>` and prints with
Save as PDF.

To remove a saved search, pick **Delete** next to **Clear**, then **Delete**
again to confirm. Its blocks go too. Reports made from it stay, because they
keep their own copy. To remove a report or a guide, open **Reports**, press
**Delete**, then **Delete** again.

The workspace fits the browser window. It does not scroll: the block list
shows a short page, with Previous and Next. A tall window shows 3 blocks, a
normal window 2 and a phone 1. On a narrow screen the **Search** and **Blocks**
tabs share the screen, and **More fields…** shows the extra fields. Saved
reports open from the **Reports** button.

On a report, press **Leave out** on a block, or untick it in **Change
selection**, to keep it out of the PDF. The note under the title says how many
blocks are left out and why. The report page keeps these choices in this
browser under `search-blocks-print:<report id>`, so a reload does not lose
them. The PDF is the only way to share a report.

## Publish with Freebuff

When the user requests publishing, use the Publish button or the Sites tools:
enable Sign in with Freebuff, provision database storage as `DB`, add file
storage as `FILES` (needed to keep search images), and deploy with
`deploy.json`. Sites injects `FREEBUFF_CLIENT_ID`, `FREEBUFF_ISSUER` and
`APP_ORIGIN`. Keys go in Sites → Secrets, not in the repository.

Read `node_modules/@freebuff/auth/AGENTS.md` before changing sign-in. Private
routes authenticate every request, key records by `sub`, reject foreign-origin
mutations and return private/no-store responses.

`bun test` runs against a real local D1 database through Miniflare and uses
fake search, image and email providers, so it needs no keys.
