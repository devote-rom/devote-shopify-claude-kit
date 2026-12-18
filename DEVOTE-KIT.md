# Devote Shopify Kit

The shared rules for every Devote Shopify repo. CLAUDE.md loads this file, and the
Devote Shopify plugin replaces it whenever the kit changes, so never edit it in a brand
repo: the edit is lost on the next update. Anything about this store goes in CLAUDE.md.

## How this file works

Every rule below is either a safety rule or a bug that has already shipped
somewhere. Add to it the same way: a defect becomes a fix, a guard in
`scripts/qa/` that fails the build if it returns, and a line under "Lessons for this
brand" in CLAUDE.md. If the lesson would apply to any store, also tell Marcel so it
reaches the kit and every other brand.

A correction from a person is a defect report. Fix the class it belongs to, not
the instance in front of you.

Do not delete rules because they look obvious. They all look obvious afterwards.

---

## Never, on any store

1. **Never push to the live theme yourself.** Not `--live`, not `--allow-live`, not `-l`, `-a`,
   `-p` or `--publish`, not by publishing what you pushed. **Pulling from live is fine:**
   `shopify theme pull --live` (the Live Sync at the start of a task, a QA round or a release) is
   yours to run when the theme folders have no uncommitted changes. If they do, the gate refuses
   and says so: `git stash`, pull, `git stash pop`, merge. Push to the preview, hand over the review link, and
   a person approves. **Approved work reaches live through `npm run release`**, which
   keeps the live theme's id (see "Approve, then release"). Only a person runs
   `npm run approve`; the gate refuses it from Claude. **The other exception: a development store.** Nobody shops there,
   so a live push or publish is allowed when Shopify says the store's type is
   `dev` or `client-transfer` (`shopify store info --store <x> --json`). The
   ship gate and `npm run deploy` ask Shopify themselves; a note in CLAUDE.md
   does not count. The command must name its store with `--store`. Deleting a
   theme is never allowed.
2. **Never push `config/settings_data.json` or `templates/*.json`** unless that
   is the change and you just pulled them. They hold the merchant's theme editor
   work. A stale copy reverts it silently and the CLI says nothing.
3. **Never run a write script against a live store.** Use a development store.
4. **Never edit a client's theme in the admin code editor** while a repo exists.
   The next push overwrites it.
5. **Never commit a token.** A leaked Admin token is read and write on a live
   shopfront.

If a task needs one of these, say so rather than finding a way around it.

## Several people on one theme

Deploy never pushes an old copy over someone else's work. Before pushing, it pulls the theme's
code and compares each file with `.theme-baseline.json` (the theme as it was at this repo's last
sync; commit it):

- Someone else changed a file you did not touch: their version comes into the repo and nothing
  is pushed. Review `git diff`, commit, deploy again.
- You both changed the same file: their version goes in `.theme-incoming/` and nothing is pushed.
  Merge it into yours (keep both changes), delete `.theme-incoming/`, deploy again. Deploy refuses
  while that folder has anything in it. "Changed" counts uncommitted edits, and the same holds for
  template, settings and locale files against `.editor-baseline.json`: deploy never writes the
  theme's copy over a file of yours that differs from the last sync. Temp files an editor or
  `shopify theme dev` left on the theme (`*.tmp.*`, `*~`, `*.swp`) are ignored.
- The first deploy from a repo to a theme has no record to compare with. If nobody else has
  pushed to that theme (a fresh duplicate of live), `npm run deploy -- --first-sync`. If someone
  may have, `npm run deploy -- --pull` first: it brings in files the repo lacks and puts the
  theme's copy of every file that differs from yours in `.theme-incoming/`, never over your
  file. Compare, keep what you want, delete `.theme-incoming/`, deploy again.

Two people deploying in the same few seconds can still race. Say in the team chat before a
deploy when someone else is on the same theme.

## What every deploy runs

`npm run deploy` refuses to push until the code review and security review are stamped (below)
and `npm run qa` passes. After pushing to the preview theme it runs `npm run carryover`, `npm run forms`, `npm run seo`,
`npm run a11y`, `npm run widths`, `npm run visual` and `npm run speed` on `https://<domain>/?preview_theme_id=<id>` and exits 1 if any fails, so a
deploy that exits 0 has passed all ten. The domain comes from `--domain` in package.json's
deploy script. `--skip-walks` skips the walks while iterating and says so; the deploy before
a handover is always a full one. With no `--domain`, deploy stops before pushing, so nothing
goes up without those checks. `npm run qa` fails (`scripts/qa/deploy-target.mjs`) and every
session is told to ask for them until `--store`, `--theme` and `--domain` are all filled in. On a development store's live theme (see "Never, on any store")
the same checks run on the live theme.

A store open to logged-in customers only (a B2B dealer store) shows the walks, which run logged
out, nothing but its login page. A walk that found the homepage (or every page it opened) sent to
the login page, and nothing else wrong, says "the store is login-only" once and exits 3, and deploy
lists it as NOT CHECKED: not passed, and not a failed handover, or the deploy could never pass on
that store. The QA pass carries it to the person approving, who checks those pages by hand while
logged in. Deploy accepts that only when the carry-over, forms, live comparison, journeys or speed
walk, which open live too, found live sends guests to login as well; otherwise the preview may be the
gate, and it fails. A
public store with one customer-only page is not login-only: that page stays NOT CHECKED and fails.
On a login-only store the journeys walk runs only the `"customers"` journeys (see "Logged in as each
customer type").

For a store that has not launched, put the storefront password in `.storefront-password` in the
repo root (one line, gitignored by `install.sh`), or set `STOREFRONT_PASSWORD`. Until launch the
real domain still serves the old site, so deploy checks whether it is on Shopify and, when it is
not, runs every walk on `https://<store>.myshopify.com/?preview_theme_id=<id>` with that password.
The speed walk then shows the old site for comparison only, and the review link uses the
myshopify.com address. Without the password the walks say NOT CHECKED and the deploy exits 1.
A store with no custom domain at all puts its own `.myshopify.com` address in `--domain` until
launch: behind the storefront password it takes the same route, and the walks that open live send
the password there too. Once that address redirects to a custom domain, deploy stops the walks until
`--domain` names it.

### Match the design first, then run the checks once

The walks take minutes per deploy, so running them on every fix makes a build crawl. Each page
or group of pages is built in this order, every time:

1. **Match.** Deploy with `npm run deploy -- --skip-walks`, then `npm run parity -- <name>` for
   that page's states only (the filter matches state names, so name each page's states with a
   shared prefix). Open every picture, fix what differs, and repeat until every picture matches
   the design at desktop and 390px. No walks in this loop.
2. **Check once.** When the page matches, run one full `npm run deploy` (all the walks) and one
   `npm run parity` with no filter, which catches anything the fixes broke on other pages.
3. **Fix and report.** Fix what those find. A fix that changes how the page looks goes back to
   step 1 for that page, then one more full deploy. Report only after a full deploy and an
   unfiltered parity run have both passed.

An edit to shared CSS (the stylesheet, the product card, the header) still gets an unfiltered
parity run before anything else is deployed, as "Match the design, not just the brief" says.
A report never rests on a `--skip-walks` deploy.

### The fast lane for small changes

A copy fix, or a few lines in one section, snippet or block live already runs, does not need every
walk on every page. `npm run deploy -- --small --page /products/<handle>` (up to three pages, comma
separated, or `--page` repeated) pushes to the brand's usual preview theme, then runs the visual walk (390, 768, 1024 and
1440px) and the accessibility walk (390 and 1440px) on those pages only. It takes 5 to 10 minutes
instead of about an hour, stays inside Shopify's rate limit and uses no new theme slot.

It refuses, before pushing, anything that is not small (`scripts/small-change.mjs`), measured
against live because release ships everything that differs from live: template or settings JSON,
anything in `layout/` or `assets/` (they reach every page), more than one code file, more than 20
changed lines, a new file, or any file or changed line that touches money, the cart or checkout.
Those take a full deploy. The reviews and
`npm run qa` still run, and the QA pass it writes lists every walk that did not run, so the person
approving sees exactly what was and was not checked. Then approve and release as usual: release
pushes only the files that differ from live. Use the preview theme already in package.json; a
same-day follow-up never needs a new theme.

### The scoped lane for a change to a few pages

A change that is not small, but only reaches a few pages (a new section on one template, a script and
its data files for the product page), does not need every walk on every page either: the full run
mostly measures live code that already passed, and often ends in Shopify's 429.
`npm run deploy -- --scoped` reads what differs from live the same way the fast lane does, and works
out the pages itself (`scripts/scoped-change.mjs`):

1. **Which templates.** Each changed section, snippet, block, template or asset is followed up to the
   templates that render it: `render`, `include`, `section`, `content_for 'block'` (its `type:`
   wherever it sits in the tag), the section and block types in template JSON (`templates/`,
   `templates/customers/` and `templates/metaobject/`), and an asset's file name in the files that
   load it.
2. **Which pages.** A page must be one that really uses the template. A template with no alternates
   takes its pages from `design/seo-pages.json` and `design/state-pages.json`, with the state pages of
   the same kind (sold out, on sale) for the walks that open them in a full run. A default template
   whose kind also has alternates (`page.json` beside `page.about.json`) is walked only on a page
   named for it in `design/template-pages.json` (`{ "page": "/pages/contact" }`), because a page in
   the lists may be assigned one of the alternates. An alternate template takes its page from the
   same file (`{ "page.explore": "/pages/explore" }`); one not listed there is opened as
   `?view=<name>` on a page of its kind, which Shopify always draws with that template. A page named
   in that file is never taken on trust: deploy checks it against the Admin API catalogue
   (`scripts/qa/catalogue.mjs`, which reads each product, collection and page's assigned template),
   so a wrong entry, or one left stale after the page was reassigned in the admin, takes the full
   run. So does a catalogue that cannot say: no `shopify store auth` (pages need `read_content`), a
   handle it does not have, or a blog, article or metaobject page, whose templates it does not read.
3. **Which walks.** Accessibility, visual and live comparison on those pages, widths and the
   browsers on one page per template, and SEO on those that are in `design/seo-pages.json`.
   Journeys whenever a page is a product, collection, cart or search page, or the change touches a
   product form, variant, cart, search or menu. Forms when a form changed: the forms walk then reads
   the homepage and every page in the live sitemap, not only the scoped pages, and deploy says so.
   Speed for any changed asset, any changed section or snippet with its own CSS or JS, or a changed
   line with an image, video, stylesheet or script. Never carry-over: it is for rebuilds.

It takes the full run instead, and says why in one line, when anything shared changed: `layout/`,
theme settings, locales, a section group, the header, footer, cart drawer, product card or price, an
asset the layout loads, any template (metaobject templates included) or settings JSON that differs
from live in the repo or on the preview (the editor's colours, fonts and sections can change any
page), a change that reaches more
than four kinds of template (product, collection, page and so on), or a file it cannot find a page
for. That includes an asset only named by a built-up name (`'icon-' | append: name`): nothing says
where it shows. So does a template on live or the preview that the repo lacks (run a Live Sync), and
any `render`, `include`, `section` or `content_for 'block'` that takes its name from a variable.
`--scoped` refuses `--with-json`, as the fast lane does, and stops when a changed template is not on
the preview as the repo has it: deploy it with a full `npm run deploy -- --with-json --json <file>`.

An asset data file (`.json`, `.csv`, `.txt` and the like; a `.json.liquid` is code) is followed like
any other asset: named in the layout or a shared piece, it takes the full run; named in a section on
one template, that template's pages are walked. When no theme file names it (a script builds its URL),
no page walk opens it: deploy stops if a JSON one does not parse, and the output and the QA pass say
"data only, check the data", so the person approving checks what the script does with it.

The QA pass lists every walk and page left out, approve prints that list, and approve and release
refuse anything without a pass for this exact code, as with the fast lane. The handover says what was
not checked.

### The check ledger: a full deploy skips what already passed

A full deploy used to run every walk on every page, even when the task touched one section and the
other pages had passed the same checks the day before. A release of one new page took far longer than
it should have (Rom, 10 Dec 2026). Now each page walk skips the pages that have not changed since it
last passed on them (`scripts/check-ledger.mjs`).

1. **What is recorded.** When a walk passes on a page, deploy writes it to `design/check-ledger.json`:
   the walk, the page, when, the theme it ran on, and the hash of every theme file the page depends
   on. Line endings do not count. Commit the file. Only deploy writes it: the ship gate refuses a hand
   edit (rule 6). Delete it to check every page again.
2. **What a page depends on.** Its own files: its template (from the path, a `?view=` suffix, or every
   template of its kind when the page could be assigned any of them), the sections and blocks the
   template lists, the snippets they render and the assets they load, all the way down. And the shared
   files: `layout/`, the section groups, theme settings, everything those load, any file no template
   reaches, and anything a script can fetch from any page: an alternate template drawn with another
   layout or none (a quick view, a data view), any alternate of a kind nothing is assigned to (cart,
   search), and a section a script names for the Section Rendering API. A page whose template cannot
   be told depends on everything. A script that fetches a section by an id it builds at run time is
   not seen.
3. **What runs.** Each walk runs only on the pages with a changed file or no pass on record, and lists
   every other page as `SKIPPED (unchanged since <walk> pass on <date>, theme <id>)`. A change to a
   shared file reruns every page. A walk with nothing to run prints that every page was skipped and
   why; it never prints as a pass. The QA pass lists the skipped pages, and approve prints them.
4. **Locales.** A change that only adds text keys reruns the pages that print one of them. A changed
   or removed value reruns every page, and so does a locale change this computer cannot compare (the
   copy from the last pass is kept in `parity/ledger/`, which is not committed).
5. **Never skipped.** Carry-over, forms and journeys, which are not page walks. SEO runs on all its
   pages or none, because it compares pages with each other. Live comparison and speed also key on
   live's copies of the same files, so a release to live reruns them; before launch they always run.
   A pass is not used when it is 7 or more days old, from another store, from before launch, from
   another address (myshopify.com or the real domain), or from another version of the walk, its
   settings files (`design/a11y.json`, `design/visual.json` and the like) or its tools. The visual
   walk also keys on this computer's approved screenshots, and checks a page again while it has
   pictures waiting for a person. A deploy with a `*_TRY_CSS` or `*_TRY_JS` variable set does not use
   the ledger at all.
6. **What it cannot see.** Only theme files are hashed. A change in the store's content (a product
   sold out, a menu link, a page's text, an app's settings) does not rerun a page; the 7-day limit is
   the only guard. Warnings (SEO, moderate accessibility problems) are printed only when a page runs,
   so a skipped page's warnings are in the deploy that last checked it. When the content changed in
   a way the walks would see, run `npm run deploy -- --recheck-all`.
7. **A merge conflict** in `design/check-ledger.json`: take either side
   (`git checkout --ours design/check-ledger.json`). A file that cannot be read is treated as empty,
   so the worst a stale side costs is a recheck.

`npm run deploy -- --recheck-all` ignores the ledger and runs every walk on every page, and records the
passes again. `--skip-walks`, `--small` and `--scoped` do not read or write it.

## Forms keep their destination

A form is judged by where its entries go, never by how it looks. Every form on the live site (an
email-platform embed such as Klaviyo, a form app, a third-party form, a Shopify contact or
sign-up form) keeps sending to the same place after a rebuild: the same list, the same flow, the
same inbox. One rebuild swapped an application form built in the email platform for a theme
contact form, and the footer sign-up for a Shopify customer form. Both looked right, nothing
failed, and for a day applications went to the store inbox and new subscribers never got the
welcome email.

1. **Before replacing any form, find where it sends.** Read the page body as well as the
   template: embeds often live in the page content in the admin, not in the theme. For an
   embed, open it in its platform and note the list and any flow it triggers.
2. **Keep the embed, or rebuild it to post to the same place.** Never replace a marketing or
   app form with a Shopify contact form. A form rebuilt in the theme to match the design posts
   to the old destination (for Klaviyo, the client subscriptions API with the same list and the
   same profile property names) and says so with `data-replaces-form="klaviyo:<form id>"`.
   Only add that attribute after a real test entry has landed in the same list or inbox.
3. **Keep the app embed on.** A form app's script (Klaviyo onsite, Privy, Attentive and the
   like) is switched on per theme. If the new theme does not load it, every pop-up and embedded
   form from that app is gone.
4. `npm run forms` compares every page in the live sitemap, the homepage and a product and a
   collection, live against preview, and fails on any form or form app the preview lost. It
   runs in every full `npm run deploy`.

## Carry Over What the Live Theme Does

A rebuild is checked by looking at the pages, and nobody remembers what the old theme did for some
products only. One build was about to launch without a "pick up or local delivery only" note that
the old theme showed on certain products, without a subscription widget and without a product
options app, and every page still looked right. The client cannot tell you either: it was set up
years ago by someone else. So the kit reads it from the live theme.

`npm run carryover` pulls the live theme and lists everything it does beyond drawing the page:
conditions on product tags, types, vendors and handles; metafields and metaobjects; alternate
templates (with how many products, collections and pages are assigned to each, from the Admin
API); app blocks and app embeds that are switched on; third-party scripts and tracking code; line
item properties and cart attributes; cart total thresholds and country conditions. Then it opens a
sample of product pages on the live theme and the preview, picked to cover every tag, type and
vendor the live theme tests, and finds text the live theme shows on some products and not others
(a badge, a delivery note, a returns block). Anything the new build does not carry is a FAIL.

1. **Run it before building, not at the end.** When a build is a new theme rather than an edit of
   the live one, run `npm run carryover` first and put every item from
   `design/carryover-report.md` into the plan. The session start says so until the report exists.
2. **Keep it, or record what replaces it.** Each finding is built into the new theme (the same
   tag, metafield, app block or text, however the new theme draws it), or written into
   `design/carryover.json` under `"handled"` with what the new build does instead, or who agreed to
   drop it and why:

   ```json
   { "handled": { "tag:local-only": "Note now comes from the shipping.local metafield (blocks/delivery-note.liquid)" } }
   ```

   A note like "dropped" or "not needed" fails: a person reading it later must be able to check it.
   Something the client may want back is never yours to drop: ask them.
3. **Unused is not missing.** A tag no product carries, or a template nothing is assigned to, is
   listed as unused and passes. A template count needs `shopify store auth --store <store> --scopes
   read_products,read_content` once; without it templates cannot be counted, so they stay missing.
   When the walk prints that command, run it yourself: it opens a Shopify sign-in in the browser,
   and the person only approves read access to products and pages. Then run the walk again.
   The catalogue is read once from the Admin API and kept for 6 hours in
   `parity/catalogue.json`, shared by the carry-over walk, the journeys walk and `npm run pages`
   (`scripts/qa/catalogue.mjs`). Without store auth it falls back to the storefront's
   products.json, which Shopify limits within minutes, and every walk prints the
   `shopify store auth` command: run it as above. `node scripts/qa/catalogue.mjs` says where the
   catalogue came from. A refused products.json only stops product data reads, never the other
   walks. An HTTP status or the password page is a real problem to fix, not a reason to send the
   person a kit question.
4. **Tell a person what was dropped.** The handover names every "handled" item that was dropped,
   so the client hears it from us before a customer tells them. Commit `design/carryover-report.md`
   and `design/carryover.json`.
5. `npm run carryover -- --from <theme id>` compares against another theme, for example the one
   that was live before a launch, to audit a launch that already happened.

## Accessibility

`npm run a11y` runs axe-core against WCAG 2.2 A and AA on every page in `design/seo-pages.json`,
at 390px and 1440px. Critical and serious problems fail the deploy; moderate and minor ones go
in the handover report. An older theme that arrives with problems gets a baseline
(`npm run a11y -- --write-baseline`, commit `scripts/qa/a11y-baseline.json`). It refuses while any
page is NOT CHECKED: a page left out counts zero, so every problem it already has would fail once it
can be checked. Where the colours are the
client's brand, `design/a11y.json` with `{"contrast": "brand"}` makes contrast of 3:1 or more a WARN;
below 3:1 still fails. A baseline's counts may only
fall, and a rule that was clean stays clean. Fix the class, not the element: a missing button
name on one product card is missing on every card that snippet draws. Axe cannot judge
everything (focus order, whether alt text is accurate, keyboard traps in a custom drawer), so
tab through any menu, drawer or modal you build before handing over.

## Reflect after every deploy

After any deploy that failed a check, and after any correction from a person, stop and write the
lesson down before moving on:

1. Fix the class, not the instance, and add a guard in `scripts/qa/` that fails if it returns.
2. If the lesson is about this store only, add it under "Lessons for this brand" in CLAUDE.md.
3. If it would help on any store, send it to the kit review:
   `node scripts/kit-suggest.mjs --lesson "..." --rule "..." --happened "..."`
   Never edit DEVOTE-KIT.md in a brand repo: it is replaced on the next update. Marcel reviews the
   suggestions weekly and what he approves reaches every Mac.

A deploy that passed first time with no corrections needs no reflection.

## Review before every code deploy

`npm run deploy` refuses to push theme code that /code-review and /security-review have not
seen. After changing any section, snippet, block, layout, asset, locale or the settings schema:

1. Run `npm run review:base`, then `/code-review` on the changes, then `/security-review`. Fix
   what they find. review:base points `origin/HEAD` at the last reviewed commit when the folder
   has no GitHub remote; without it `/security-review` stops with "unknown revision origin/HEAD".
2. Save each review's findings, and what you fixed, to `reviews/<date>-code-review.md` and
   `reviews/<date>-security-review.md`.
3. `npm run review:stamp -- --code reviews/<file> --security reviews/<file>`, then deploy.

The stamp is a hash of the code files; any change after it needs another review. Template and
settings JSON (editor content) deploy without one. Commit the reports and `.review-stamp.json`.
Why: Marcel, 1 Oct 2026, "make sure it runs a code review and security review before deploying".

## Pull first, every time, and deploy only with `npm run deploy`

People edit the theme in the editor while you build: templates, section groups, settings.
A plain `shopify theme push` sends your stale copy of those files and wipes their work.

```bash
npm run deploy                  # code only; editor-owned files never leave this machine
npm run deploy -- --with-json   # also your template/settings changes, only if nobody touched them
npm run deploy -- --pull        # bring editor changes into the repo
```

Editor-owned: `templates/*.json`, `config/settings_data.json`, `sections/*.json` and
`locales/*.json`. The deploy pulls them first and compares with `.editor-baseline.json`. If the
theme changed, it copies their files into the repo and pushes nothing: review, commit, run again.
Once that check passes, every deploy pushes your changed `locales/*.json` with the code, so a new
or renamed text key never shows "Translation missing" on the preview. Templates and settings still
need `--with-json`. The
ship gate blocks `shopify theme push --path` or `--only` on those files, because pushing
them from a temp folder is how the editor's work gets overwritten.

Exists because on one build the client changed the homepage video and copy in the editor
mid-build, and one more push of `templates/index.json` would have erased it.

---

## Commands

This store's own commands, store and theme ids are in CLAUDE.md. The standard set, theme:

```bash
shopify theme dev --store <store>     # local preview on :9292
npm run dev:locales -- --theme <id>   # theme dev never uploads locales/*.json: this sends them to that development theme
shopify theme check                   # the linter
shopify theme push --unpublished      # first push of a new preview theme only; after that, npm run deploy
shopify theme share                   # preview theme plus a shareable link
npm run qa                            # scripts/qa plus theme check
npm run speed                         # Lighthouse, preview vs live, before every handover
npm run parity                        # design and preview side by side, every section and state
npm run parity -- <name>              # only states whose name contains <name>, while matching one page
npm run carryover                     # what the live theme does that the new build must keep, before building and in every deploy
npm run seo                           # on-page SEO on the preview, one page per type, before every handover
npm run a11y                          # WCAG 2.2 AA (axe-core) on the preview, phone and desktop, before every handover
npm run widths                        # buttons, chevrons, header, photo gaps, text overlaps and cut-off text, sideways scroll, picture-only banners and cut-off buttons at 32 screen sizes (real phone and iPad heights), 320px to 2560px
npm run browsers                      # Safari's engine (desktop, iPhone, iPad), Firefox (1440px, 390px) and an Android phone, each against Chrome
npm run visual                        # every page at four widths against the last approved screenshots
npm run live                          # the preview against the live site: text, sections and type styles at 390px and 1440px
npm run journeys                      # menus, phone drawer, search, filters, variants, cart and checkout clicked through, live vs preview
npm run pages                         # find sold-out, sale, many-variant and long-title products, an empty collection; writes design/state-pages.json
npm run deploy                        # the only push to the preview: QA, push, checks, then the review link
npm run deploy -- --skip-walks        # while matching the design; never the deploy before a report
npm run deploy -- --recheck-all       # every walk on every page, ignoring design/check-ledger.json
npm run deploy -- --small --page /x   # fast lane: a copy fix or a few lines in one file, checks that page only
npm run deploy -- --scoped            # middle lane: the walks a change can affect, on the pages that render it
shopify theme pull --live             # Live Sync: allowed when the theme folders have nothing uncommitted
npm run live-sync -- --store <store>  # the same Live Sync with templates, settings and locales, which .shopifyignore keeps out of a pull into the repo
npm run approve -- --by "Name"        # a PERSON, in their own terminal, after checking the review link and any changed pictures
npm run release                       # approved code onto the live theme, same theme id
```

App:

```bash
shopify app dev
shopify app deploy                    # new app version: config plus extensions
npm run qa                            # scripts/qa, typecheck, tests
```

`npm run qa` runs on every push, so it must be fast and must need nothing the
repo does not declare: no browser, no store credential, no network. Anything
needing a real store or browser is a `*-walk.mjs` run by hand.

## Architecture

CLAUDE.md holds the three things a session will get wrong if it guesses. If any is
missing there, fill it in before building:

- Which store is production, which is the dev store, which theme id is live.
- Where the data lives: metafield namespaces, metaobject definitions, which app
  owns which block, what is hydrated by JS rather than rendered by Liquid.
- What is deliberately unusual, so nobody "fixes" it.

---

## Nothing Is Hard-Coded

Every word a shopper sees must be editable by someone with no coding knowledge and no access to
the code: in Online Store > Customise, or under Edit default theme content. Nothing is typed into
a section, snippet or block. One build went live on 17 Nov 2026 with about 110 strings written
straight into its Liquid: the store's address, phone and opening hours, the dispatch cut-off line,
shipping and returns lines, cart messages, and labels like "Filter" and "Remove". The client could
change none of it without a developer. Marcel: "Nothing should ever be coded in."

This covers headings, body copy, labels, button text, the store's address, phone, email and
opening hours, delivery and dispatch promises, prices or thresholds written as text, links and
images. Where each one goes:

- **Section copy: a section or block setting.** Its `default` is the text you were about to type,
  so the page reads the same on day one, and it is printed with `| escape` (`richtext` and
  `inline_richtext` settings print as they are).
- **Store-wide facts: one theme settings group.** Address, phone, email, opening hours, the
  dispatch cut-off and the free shipping threshold go in one "Store Details" group in
  `config/settings_schema.json` and are read everywhere as `settings.store_phone` and so on.
  Never a copy per section: two copies disagree the first time someone changes one.
- **Interface labels: locale keys.** "Filter", "Remove", "Sort by", "Close", every aria-label and
  the like go in `locales/en.default.json` and print with `{{ 'products.facets.filter' | t }}`.
  Use the theme's own key when it already has one. A number or name inside the label is a
  variable: `"items_left": "{{ count }} left"`, printed with `| t: count: n`. Merchants edit these
  under Online Store > Themes > Edit default theme content.
- **A sentence with a value in it: one setting with a placeholder.** "Order by [time] for
  same-day dispatch" is one setting, printed with
  `{{ section.settings.dispatch_line | replace: '[time]', settings.dispatch_cutoff | escape }}`.
  Never split the sentence around the value, which leaves half of it in code.
- **Lists and per-product text: metafields or metaobjects**, connected in Customise as a dynamic
  source. Store locations, for example, are a metaobject, not a list in a snippet.
- **Images: an image picker setting** (see "Store content").
- **JavaScript strings come from the page**: a `data-` attribute or a `window.theme.strings`
  object filled with `| t` in Liquid. The guard does not read JS, so check scripts by hand.

Allowed in code: punctuation, numbers, symbols and separators (`|`, `/`, `&nbsp;`, `&times;`),
class names, and anything a person never reads. A deliberate exception (a name the client asked to
lock) gets `{% # hard-coded-ok: <why> %}` on its line or the line above; the reason is required.

`no-hard-coded-text.mjs` fails on a text node, an `alt`, `placeholder`, `title` or `aria-label`
attribute, a string printed without `| t`, a worded `| default:` and a label passed to `render` or
assigned as a literal, in `sections/`, `snippets/` and `blocks/`. It compares each file with live
as last synced: the theme as it was first pulled (the repo's first commit), with each file a later
`Live Sync` commit changed taken from that commit, and each file the newest Live Sync left exactly as
master (or main) had it where the branch began taken as live's too, so text live already had passes
and only what the build added fails. Files that page builders and apps write (PageFly, GemPages,
Locksmith, the editor's generated blocks) are skipped, because their text is edited in that app.
If the first commit is not the theme as downloaded (a fresh Horizon added in a later commit), record
that commit once: `node scripts/qa/no-hard-coded-text.mjs --write-baseline --from <commit>`, and
commit `scripts/qa/hard-coded-text-baseline.json`. Never write it from a commit after the build
started: the build's own text would become baseline.

Before handing over, change one string of each kind on the preview in Customise (a heading, the
phone number, a label under Edit default theme content) and check the page shows the change.

---

## Liquid fails silently

`{{ prodcut.title }}` is not an error, it is a blank space. A filter on nil
returns nil. A broken `{% schema %}` removes the section from the editor with no
message. The page still renders, it is just wrong.

- **A blank is a defect until proven otherwise.** Look for the thing you expected,
  not at the page.
- **Run `shopify theme check` before every push.**
- **`{% render %}`, never `{% include %}`.** Isolated scope. `include` is
  deprecated and lets two sections fight over `forloop`.
- **Guard every metafield.** Unset is nil, and unguarded that is an empty heading
  with nothing under it.

### Filters inside if and for are ignored

`{% if a == a | upcase %}` compares the raw value and `{% for w in t | split: ' ' %}` loops
over nothing. No error, no warning. Assign the filtered value first, then test or loop over
it. `liquid-no-filters-in-tags.mjs` fails on the pattern.

### Absent must never look like zero, or like failed

The highest consequence bug class in commerce, because the wrong version is quiet.

- No `compare_at_price` is not 0% off.
- An unfilled metafield is an unasked question, not an empty answer. Render
  nothing, never a zero or a dash.
- A failed call returning `[]` is not "no orders". Separate "checked, nothing
  there" from "could not check", in the data and on screen.
- `all_products` caps at 20 lookups per page, `paginate` at 50. A list that stops
  at the cap is not the whole list. Say so.

### Money is not a number

- Shopify gives a decimal string with a currency code, or cents in the Cart API.
  Never parse either to a float. Work in minor units, format at the edge.
- **Never hardcode a currency symbol.** Use the `money` filters, or a two market
  store renders `$` for both.
- Tax inclusive and exclusive is per market, so the admin and the page
  legitimately differ. Name which you are showing.

### Not what they look like

- **Inventory is per location.** The sum is not what a customer can buy.
- **A product can exist and not be purchasable**, if it is not published to the
  Online Store channel. 404 on the storefront, fine in the admin.
- **"Today" is ambiguous.** Admin is shop local, the API is UTC. Fix a timezone
  and name it.
- **The theme editor is not the storefront.** `Shopify.designMode`, different
  section events, different app block behaviour. Editor-only is not verified.

---

## Verifying a change

### Verify on a preview theme, not in isolation

`shopify theme push --unpublished --json` gives you the URL. Open the storefront
preview, not the editor. Check 375px and a desktop width, and measure:

```js
// If these disagree, something inside has a min-content wider than the column.
[document.documentElement.scrollWidth, document.documentElement.clientWidth];
```

For a long unbroken token (URL, SKU, customer input) the fix is
`overflow-wrap: anywhere`. `break-word` does not reduce min-content width, so a
shrink to fit container still sizes to the longest run.

### Enumerate the states in a file

A state nobody wrote down is a state nobody checked. At minimum:

- Sold out, and in stock.
- One variant, and forty.
- No image, one, and a gallery.
- No `compare_at_price`, and on sale.
- Longest and shortest title in the catalogue.
- Logged out, and logged in with orders.
- Empty cart, and a cart at the free shipping threshold.
- A second market, with its currency and tax rule.

Put the list in `scripts/qa/<feature>-walk.mjs`. Fixing one state is half a fix:
ask which states share the shape.

### Performance

Judged on Core Web Vitals whether or not anybody asked. Before a PR:

- Every image through `image_url: width: N`, `loading="lazy"` below the fold. A
  full size image scaled in CSS is the usual bad LCP.
- No new render blocking script, no jQuery, no library for one animation.
- **Mobile performance must score above 80.** `npm run speed` runs Lighthouse on the
  preview against live, median of three runs, and exits 1 at 80 or below, or when the
  preview is slower than live. Numbers go in the PR or the handover message. Worse numbers
  are the report, and the work is not finished.
- **PageSpeed Insights cannot test a preview theme.** It drops `preview_theme_id` and
  quietly tests the live site. Use `npm run speed`, with the preview on the store's real
  domain (`https://<domain>/?preview_theme_id=<id>`): the myshopify.com address adds a
  redirect that costs about 10 points and that no real visitor pays.
- **A hero video is not the LCP.** Render the poster as a responsive image with
  `fetchpriority="high"`, attach the video after `load` from the smallest MP4 that fits
  the screen, fade it in once playing. Straight `video_tag` autoplay made LCP 6 to 10 s.
  Put the poster on the `<video>` itself (`poster` attribute, plus a preload with
  `fetchpriority="high"`), not as a separate image behind it: Chrome counts a video's first frame
  as a paint, and on a separate element that frame, seconds after load, replaced the poster as LCP
  (a client homepage, 1 Oct 2026: mobile LCP 28 s; with the attribute 3.3 s, score 48 to 79). Where
  Liquid offers only a large MP4, phones that play HLS natively can take the `m3u8` source instead.

### SEO checks

**Run `npm run seo` before every handover. FAILs block the handover; WARNs go in the report.**
`PREVIEW_URL='https://<domain>/?preview_theme_id=<id>' npm run seo` opens one page per type
(listed in `design/seo-pages.json` with the brand name, or `SEO_PAGES=/,/products/x`), strips
the preview bar and preview parameters so it reads what visitors get, and checks:

| Check | FAIL | WARN | Why |
| --- | --- | --- | --- |
| H1 | not exactly one, hidden ones included | | audit tools flag a second H1, and a client homepage shipped one |
| Heading order | a level skipped (H1 then H3) in `<main>` | | screen readers navigate by the outline |
| Title | missing, same as another page, brand twice from the suffix | outside 30 to 60 characters | Google cuts titles at about 600 px and wants one per page |
| Meta description | missing, doubled, same as another page | outside 70 to 160 characters | Google builds a snippet from the menu when there is none |
| Canonical | missing, relative, a variant or preview URL, another page | a `?view=` template canonicalising to the default | Google indexes the canonical, not the page you built |
| Indexing | noindex on a real page, search pages indexable, no `lang` | | search results are thin pages Google should not index |
| Images in `<main>` | no alt attribute | empty alt on a content image, alt stuffing | empty alt is right only for decoration (W3C) |
| Open Graph | no og:title, description, type or url | no og:image | shares show an empty card |
| JSON-LD | does not parse; Organization url not the homepage; no Organization or WebSite on home, Product with offers on products, BreadcrumbList on collections, products and articles, Article on articles | empty fields (a blank product description) | what Google reads for rich results |
| Links | 404, or a redirect chain | one redirect | dead ends and wasted crawl |
| Site | robots.txt or sitemap.xml missing, `Disallow: /` | | crawlers find every page through them |

`scripts/qa/seo-basics.mjs` holds the same line in the code, in `npm run qa`: no H1 in the
header or footer groups, one hard-coded H1 on the homepage, and the title, canonical,
description and `lang` tags in place. A page the walk could not load is NOT CHECKED and
exits 1, never a pass.

An older theme that arrives with SEO defects of its own gets a baseline read from live, once:
`PREVIEW_URL='https://<domain>/' npm run seo -- --write-baseline`, then commit
`scripts/qa/seo-walk-baseline.json`. It counts each page's FAILs on its own (site-wide ones and
broken links under `(site)`). After that a FAIL live already had on that page is listed as KNOWN
and passes; a new one, more of one than live had, or any FAIL on a page the baseline does not list
still fails. Rewriting it prints every count it raised, for the handover. It refuses a preview URL
(the build's own defects would become baseline) and refuses while any page or link is NOT CHECKED.
Before launch, the password-protected myshopify.com address with no `preview_theme_id` is live.
KNOWN items go in the handover report like WARNs.

---

## Apps

Delete this section in a theme repo.

- **An app repo gets the app profile.** A repo with `shopify.app.toml` and no `layout/` has no
  preview theme or live domain, so install.sh leaves out the theme deploy, approve and release
  scripts, the walks and their browsers and `design/seo-pages.json`. It keeps
  the ship gate, the review scripts and `npm run qa`: theme check (it lints theme app extensions)
  and the app's own guards in `scripts/qa/`. The kit's guards read theme folders, so in an app they
  are listed as NOT CHECKED, not run. Setup skips the deploy target, the catalogue and the theme
  baselines.

- **GraphQL, not REST.** REST is legacy.
- **One API version, in one module.** Versions are quarterly with a limited
  support window, so a version scattered across ten files is an outage with a
  date on it.
- **Rate limits are cost based.** Read `extensions.cost.throttleStatus` and back
  off on it rather than assuming a requests per second figure. Bulk Operations
  for anything large.
- **Cursors, never page numbers.**
- **Webhooks: verify, respond, then work.**
  - HMAC against the **raw** body. Parsing and re-stringifying breaks every
    signature.
  - 200 within the timeout, work in a queue.
  - **At least once delivery, so handlers are idempotent.** Key on the webhook id.
  - Public apps need the compliance webhooks (`customers/data_request`,
    `customers/redact`, `shop/redact`) to actually do the thing.
- **Read every write's errors.** A 200 with `userErrors` populated is a failure,
  and an unread one is a change you told the client you made.

---

## Every visual change is seen before it ships

A person reviewing a screenshot looks where they expect the change, so a side effect elsewhere in
the same picture goes unseen. `npm run visual` looks everywhere: it screenshots every page in
`design/seo-pages.json` at 390, 768, 1024 and 1440px and compares each pixel with the last
approved set in `design/visual-baseline/` (local to each machine, not committed). Every change is
listed with where it is on the page, and `parity/visual/<page>@<width>.diff.png` marks it in red.

1. Deploy. The visual walk runs and lists what changed.
2. Open every `.diff.png` it names, beside the matching `.png`. For each one, say what changed
   and whether it was meant. A change you did not make is a bug: fix it before anything else.
3. A change you did not make is fixed and deployed again. Changes that were meant are not yours
   to accept: the person who approves the release does that. Deploy lists the changed pictures
   (`parity/visual/pending.json`) and `npm run approve` shows them to that person and needs
   `--pictures-checked` before it makes them the new baseline. Name each changed picture and what
   changed in your report, so they know where to look.
4. A machine with no baseline lists every picture as new, the same way.

Claude never runs `npm run visual -- --approve` and never copies into `design/visual-baseline/`
(ship gate rule 6): a screenshot Claude accepted is one nobody looked at.

Anything that changes between two loads of the same code goes in `design/visual.json`, so the
walk stays quiet when nothing changed: `"mask"` blanks a selector on every page (a rotating
announcement, a live review widget), `"maskOn"` blanks it on some paths, `"ready"` waits for a
section fetched after load (and fails the page if it never comes), and `"skip"` leaves a page out
(search results tie-break in no fixed order). Photos are compared loosely, because a photo fetched
at another size resamples a little differently each load; icons, text and layout are compared
strictly, because three chevrons lifted 12px change only about 100 pixels. A walk that cries wolf
gets ignored: if two runs on unchanged code disagree, fix the walk before trusting it. Prove it
still catches a real change with `VISUAL_TRY_CSS='<css>' npm run visual`.

## Every page type and state is checked

`design/seo-pages.json` has one page of each type. Most layout bugs hide in states those pages do
not show: a sold-out product, a product on sale, the product with the most variants, the longest
product title, an empty collection, search with no results, the 404 page, the cart and the login
page. `npm run pages` finds those from the live store (two public requests) and writes
`design/state-pages.json`, each entry with why it is there. Deploy runs it when the file is missing
or a month old. Commit it, and swap in a better example by hand when you know one.

The visual, widths, accessibility and live comparison walks open every page in both files. The
404 page is meant to return 404; every other page under 400. The speed walk measures the homepage,
the first collection and the first product, mobile and desktop, each against the same page on live.

## Nothing on live goes missing on the preview

The visual walk compares a build with its own earlier screenshots, so the first build of a theme is
never compared with anything. The most common QA finding over a year was "differs from live": text
gone, a section gone, a heading or button font, size, weight or colour changed, prices styled
differently. `npm run live` checks exactly that, with the live site as the reference:

```bash
PREVIEW_URL='https://<domain>/?preview_theme_id=<id>' LIVE_URL='https://<domain>/' npm run live
```

For every page in `design/seo-pages.json` (or `LIVE_PAGES`), at 390px and 1440px, it reads both
sites and fails on:

- text on live that is not anywhere on the preview (text the preview adds is listed, not failed)
- a section gone, or the sections in a different order (header and footer count)
- a kind of text that looks different: h1 to h6, paragraphs, buttons, prices and header menu
  links, each compared on font, size, weight, colour, letter spacing, capitals and line height,
  taking the most common value so one odd element does not decide it

Live is loaded twice. Anything that changed between those two loads (a timer, a stock count, a
review count, a rotating line) is left out and listed in the report as dynamic. The full report is
`parity/live-compare/report.md`, with every section on each side by name.

A difference the brief asked for goes in `design/live-compare.json` with the reason, so it is
listed as expected instead of failing:

```json
{
  "expected": [{ "page": "/", "kind": "section", "match": "image_banner", "why": "the brief drops the old banner" }],
  "ignore": [".review-widget"],
  "skip": ["/search"]
}
```

`kind` is `text`, `section` or `style`; `match` is a piece of the text, part of the section's
name, or a style role (`h2`, or `h2 font-size`); `page` is a path, a path ending in `*`, or `*`.
`ignore` hides a selector on both sites before reading, for something that changes but did not
happen to change between the two live loads. Every entry needs a reason a person can check.
Prove the walk still catches a change with `LIVE_COMPARE_TRY_CSS='h2{font-size:31px!important}'`:
it adds the CSS to the preview only.

## Every journey a shopper takes still works

Every other walk only loads pages, and a page can look right while nothing on it works. A QA
tester's findings over one year held about 580 in things you have to use: the menus and the phone
drawer, search, filters, sort and page 2, variant pickers and their prices, add to cart and the
slide cart, checkout, forms and back in stock. `npm run journeys` clicks and types through them on
the live site and on the preview, at 1440px and on a 390px phone, and compares the two:

```bash
LIVE_URL='https://<domain>/' PREVIEW_URL='https://<domain>/?preview_theme_id=<id>' npm run journeys
```

1. A step that works on live and fails on the preview is a FAIL. So is a JS error or a 4xx or 5xx
   from the store's own domain on the preview that never happened on live. A picture of the
   preview at each failed step goes to `parity/journeys/`: open it before you fix anything.
2. A step that fails on live too is listed and does not fail the build, but the store has the
   problem: tell the person.
3. NOT FOUND means the walk could not find the menu button, add to cart button or whatever it
   names on this theme. It is never a pass. Give it the theme's selector in
   `design/journeys.json` under `"selectors"`, or leave that journey out under `"skip"` with the
   reason (the walk's header lists the roles). Copy `journeys.json.example` from the kit to start.
4. Journeys of the brand's own (a size guide, a store finder, a quiz) go in the same file, in the
   steps the walk's header lists.
5. It never types into checkout or goes past its first step, so no order is placed, and it clears
   every cart it makes. It blocks form sends and analytics and ad pixel beacons, so the client
   gets no test emails and no fake add to carts in their reports. Sign-up pop-up apps are kept
   from loading, because a pop-up opening mid-click made one store pass on one load and fail on
   the next; `npm run forms` checks those apps are still there. Only a journey with
   `"submit": true` sends a form, on the live site and the preview at both widths: point it at a
   test inbox or test list, never the client's real one.
6. Prove it still catches a break with `JOURNEYS_TRY_JS='<script>' npm run journeys`, which runs
   the script on the preview only (stop the add to cart click, hide the submenus), then take it
   away.

The walk loads about 100 pages, and Shopify answers 429 (too many requests) to that many from one
address within minutes; on one store the limit stayed for over an hour. The walk waits and tries
again, then says NOT CHECKED. Run it once, then again later if it was not checked, never in a
loop, and never read NOT CHECKED as a pass.

### Logged in as each customer type

On a wholesale or trade store, customer tags (VIP, trade, a country) change prices, labels, what
can be bought and what the cart allows. A QA tester found about 75 problems in a year that only
showed when logged in as one of those customers. List each type under `"customers"` in
`design/journeys.json` and the walk logs in as it on live and on the preview, each in its own
browser session, then:

1. Runs the product and cart journeys, and any journey of the brand's own marked
   `"customers": true`, as that customer on both sites.
2. Reads the price, compare-at price, price labels and whether it can be added to the cart on each
   product page in `design/seo-pages.json` and `design/state-pages.json`. Any difference between
   live and the preview for the same customer FAILS.
3. Says how that customer's prices differ from a guest's on live. With
   `"expect": { "priceDiffersFromGuest": true }`, live showing guest prices FAILS: the test account
   is probably missing its tag, and every other check as that customer means nothing until it is
   fixed.
4. Clears the customer's cart and logs out on both sites. It never changes account details,
   addresses or orders, never goes past the first checkout step and never places an order.

Setting up a test customer, once per type:

1. A person creates the customer on the store (Customers, Add customer) with the tag that type
   uses, activates the account and sets its password. Ask the store owner first: it is their
   store. Claude never creates a customer account, on any store.
2. They save the email and password as a login item in 1Password, in a vault the team shares.
3. In `design/journeys.json`, the customer's `"login"` and `"password"` are that item's secret
   references (in 1Password, the field's menu, Copy Secret Reference), such as
   `op://Shopify QA/Example VIP/password`. Copy `journeys.json.example` to start.

The walk reads them at run time with the 1Password CLI (`op read`), so 1Password must be open and
unlocked on the Mac. A plain email or password in the file is refused: the file is committed. In
CI, set `JOURNEYS_<NAME>_LOGIN` and `JOURNEYS_<NAME>_PASSWORD` (`JOURNEYS_VIP_LOGIN`,
`JOURNEYS_TRADE_AU_PASSWORD`) from the CI's own secret store; they win over the file and follow
the same rule. The walk never prints, logs or saves a login or password, and hides them on the
page before any picture.

A customer is NOT CHECKED, never skipped, when `op` is missing or not signed in, a reference does
not exist, the store refuses the login, or Shopify asks for a captcha. A store on Shopify's new
customer accounts signs in with a code sent by email, so the walk says NOT CHECKED and does not
try to get around it. `JOURNEYS_ONLY=customers npm run journeys` runs just the logged-in part.

## Lessons from real builds

Each of these reached a client review once. They are here so they reach nobody else.

### Check every width, and look at what renders

- **Phones and 1440px are not the only screens.** Laptops (990px to 1400px) and tablets (768px)
  are where a split section squeezes its text column and a long header menu runs into the icons.
  `npm run widths` measures 32 screen sizes, 320px to 2560px, on every page in `design/seo-pages.json`.
  On one build a button broke over two lines at 1000px and the menu sat under the search icon from
  768px to 1180px, and every check at 390px and 1440px passed. On another, a hero photo sized for a
  390px phone left bands down both sides from 540px to 767px (large phones, small tablets), a width
  range the walk did not visit until then.
- **Text over text, text on a photo, text cut off.** QA kept finding these on builds that passed
  every other check. The widths walk now fails text that runs over other text, text sitting on a
  picture it was not laid over on purpose (a caption placed absolutely over a hero, or a banner
  photo set behind its text, is fine), and text its own box cuts off. An ellipsis or a line clamp
  is the theme shortening a long title on purpose, so it only fails on a button or header menu
  link. Anything clipped or overlapping on purpose goes in `design/widths.json`:
  `{ "cutOffOk": ["selector"], "overlapOk": ["selector"] }`, with the reason in the brand's notes.
- **Chrome is not the only browser.** Every other walk runs in headless Chrome, and over a year
  a QA tester logged about 130 findings that only showed in Safari (desktop, iPhone, iPad), Firefox
  or at Android sizes: a layout broken in Safari, a sticky header misbehaving, flex gaps, fonts,
  buttons overflowing on an iPhone. `npm run browsers` loads every page in WebKit (the engine Safari
  uses) at 1440px, as an iPhone 15 and as an iPad, in Firefox at 1440px and 390px, and in Chrome set
  up as an Android phone (Pixel 7), and compares each with Chrome at the same size:

  ```bash
  PREVIEW_URL='https://<domain>/?preview_theme_id=<id>' npm run browsers
  ```

  It runs the widths walk's checks in each browser and fails what turns up there and not in
  Chrome, then compares where the header, the main menu, every h1 and h2, every button and every
  price sit. A box more than 8px out (14px on a 1440px screen) fails as "different in <browser>
  at <size>", and so does text that runs out of its box in one browser only. Only the first box of
  a shift is named, with "everything below it moves with it", and the allowance grows a little
  over long stretches of text, because every browser draws fonts a pixel or two taller or shorter.
  On one live store it found the footer's Quick Links heading sitting 30px below the other column
  headings in Safari's engine, at desktop and iPad sizes. Pictures of both browsers, with the
  differences outlined in red, go to `parity/browsers/`, and the full list to
  `parity/browsers/report.md`. Look at both pictures for every difference before calling it real.
  `BROWSERS_PAGES` and `BROWSERS_ENGINES` (`webkit`, `firefox`, or a row such as
  `webkit-iphone`) narrow a run. It goes one page and one browser at a time, so it never hammers a
  store; when Shopify answers 429 it waits 30 seconds, tries once more, then says NOT CHECKED:
  "Shopify is limiting requests from this computer; wait and run again". It needs
  `playwright@1.64.0` (its WebKit is build 2370). The kit's setup installs only WebKit, with
  `PLAYWRIGHT_SKIP_BROWSER_GC=1` so it never deletes other projects' browsers; never run a plain
  `npx playwright install`. If the WebKit install hangs unzipping (seen on macOS 27), download the
  zip it names with `curl -L`, unpack it with `ditto -x -k` into
  `~/Library/Caches/ms-playwright/webkit-2370/` and create an empty `INSTALLATION_COMPLETE` file
  there. Firefox is downloaded once into
  `~/.cache/devote-kit/browsers` and, on a Mac, started with a fresh profile every run. Real Safari
  and the iOS Simulator are not in it yet.
- **A phone is checked at a phone's size.** No phone shows a page 844 or 900px tall: an iPhone 15
  or 16 is 393x852 and Safari leaves 393x659 for the page, an iPhone 16 Pro 402x681, an iPhone SE
  375x553. Every walk takes its phone size from `scripts/qa/screens.mjs`; the widths walk checks
  eleven real phones and four iPads at their page height. On one build a homepage slide looked
  fine at 390x900 and lost its button on the account manager's iPhone, and every walk had passed.
  Test by hand at these sizes too, never by dragging a desktop window narrow.
- **A banner's words and buttons are live text, never drawn into the picture.** On the same build
  the phone slide was one JPG with the offer, three gift tiles and the Shop button drawn in. Each
  phone crops the picture differently, the slide's fade and dots sit over its bottom, and the
  "button" is not a button, so no check could measure it. Build the headline, tiles and button in
  the theme over the photo. The widths walk now fails a screen-wide link that is only a picture
  ("a banner is only a picture"), and a link or button its box cuts off. A merchant's own campaign
  banner that has to stay a picture goes in `design/widths.json` `"pictureLinkOk": ["selector"]`,
  with the reason in the brand's notes.
  After updating to 1.13.0 the visual walk's 390px, 768px and 1024px pictures change once, because
  each is now taken at a real screen's height: look at them and approve them as a new baseline.
- **Look at every width yourself before a preview link goes to anyone.** The walk measures what it
  can name (a photo gap, a wrapped button, sideways scroll), not whether a layout looks right: on
  the same build a photo shrank into a corner under empty sky at tablet widths and passed every
  check. Run it with `WIDTH_SHOTS=<folder>` and look at the top of every page at every width, and
  never hand over a preview from a deploy run with `--skip-walks`.
- **An accessibility fix is a visual change.** Growing a control to the 24px WCAG target moves
  anything Horizon positions with `translateY(-50%)` by half the new height: a menu chevron rose
  12px. Changing a Horizon component's markup (a `<ul>` to a `<div>` with `role="list"`) can break
  its script: `overflow-list.js` type-checked for `<ul>` and `<li>`, threw, and the menu's "More"
  overflow stopped. After any a11y fix, screenshot the component and read its JS for
  `instanceof` checks. Guard: `overflow-list-accepts-its-markup`.
- **A label that mixes words and a price goes in one `<span>`.** In a flex button, the money
  filter's own `<span>` becomes a separate flex item and the spaces around it vanish
  ("AROUND$530").
- **Check what is on screen, not the DOM text.** `textContent` read "Around $530" while the page
  showed "AROUND$530". Open every screenshot and look at it; the walk measures gaps on screen.
  Steps of a multi-step form that start hidden get `data-step` so the walk opens and measures them.
- **Never test in a background tab.** Headless Chrome renders only the front tab, so anything
  that waits for an IntersectionObserver (lazy sections, Horizon's menu overflow, an embedded
  quiz) never runs in the others. Four tabs at once showed the menu under the icons on 12 of 16
  loads and a blog post's quiz never loading, and neither happens to a visitor. Run walks in
  separate browsers, one tab each, and check any timing bug in a single tab before calling it real.
- **Before launch, the real domain is the old site.** One build's deploys reported SEO, widths,
  visual and speed results that were all from the client's old site, because the store had not
  launched and the real domain still served the old site, which ignores `preview_theme_id`.
  Walks now run on the myshopify.com preview with the storefront password, or say NOT CHECKED.
- The first real deploy on that store showed speed scoring 100 on an 82 KB page: Lighthouse's
  Cookie header was lost on Shopify's preview redirect and it measured the password page. Speed
  now runs Lighthouse in a Chrome that already holds the cookies, and every walk that ends on
  /password says NOT CHECKED. A score that looks too good is checked, not celebrated. Before
  launch, a robots.txt with no Sitemap line is a warning to check again at launch, not a fail.
- **A picture held at a set height needs `max-width: none`.** One build's header logo, a picture
  at a set height in a flex row with `max-width: 100%`, squashed sideways at laptop widths: the
  row narrowed it while its height stayed. The widths walk now checks any header (not only
  Horizon's) and fails any picture whose shape changes.

### Match the design, not just the brief

- **Run `npm run parity` and open every picture before anyone else sees the build.** The
  design goes in `design/` as HTML (export the board, images in `design/img/`), and
  `design/parity.json` lists every section and state: each at desktop and 390px, plus open
  menus, cart with items, filled forms. The walk renders design and preview side by side into
  `parity/*.png`. The pictures are the check; a guard passing proves nothing about looks.
  It exists because a client found, by hand, a dropdown, a footer, a button position and a
  video row that did not match the board, after every automated check had passed.
- **Put the build next to the design, section by section, before anyone else sees it.**
  Rendering, no overflow and working interactions are not the check. The check is: same
  order, same elements in the same places, same behaviour. "Choose your material" under
  the carousel instead of in the heading row, and tabs that navigated instead of
  filtering, both passed every automated check.
- **Behaviour is part of the design.** Tabs above a carousel switch the carousel in
  place. They are buttons with `role="tab"`, never links out to a collection.
- **If the design says video, ship a video.** A still with a video slot is unfinished.
- **Every interactive state gets its own row in `parity.json`: hover each menu item, not
  just the one with a dropdown.** Hovering a plain item made Horizon's header go solid white
  while the text stayed white, and nobody had hovered anything but "Fins".
- **Measure spacing, don't eyeball it.** A state can carry a `check` script that returns a
  list of problems; the walk fails on any. The menu's 22px gaps and the chevron's 5px offset
  are measured on every run, because a crowded menu item passed a screenshot review.
- **Research before asking the client.** If the answer is in their product data, catalogue,
  videos or reviews, find it (one client's product rule was in every product's option labels) and
  cite it. Ask only what no source can answer.
- **A stock theme's header and footer are not the design.** Horizon's mega menu is full
  width with a sliding panel and turns the header dark while open; its footer prints menu
  titles as column headings. Both needed overriding or replacing to match a board. Check them
  in the walk like any section.
- **Port every state the design shows, not only the layout.** The pulsing red cart glow for
  a cart with items was signed off on the board and never made it into the theme. List the
  states in the design (hover, active, cart with items, sticky header, empty and filled) and
  tick each one off on the preview.
- **A multi-step selector guides people through it.** Number the steps 1, 2, 3; the next
  unanswered step pulses; the result waits for every answer, then lights up (and scrolls into
  view on a phone). An instruction line people have to read is not guidance.
- **Text over a photo or video must be readable.** A transparent header over the hero
  needs its light text colour set; the default is dark text on a dark video. A frosted
  header (and its dropdown panel) needs a little smoke in the glass, a near-black rgba of
  .15 or more, at every width: white glass alone vanishes over a pale frame of the film.
  A fix reported on one screen size is a fix for all of them; one went into a phone
  media query and came back from desktop the same day. Write a guard for this theme's header CSS.
- **Proof-point icons are drawn once, in a shared snippet, and say something about the brand.**
  A stock clock and a cartoon hand on a trust bar read as cheap (1 Oct 2026). Use marks
  with meaning: a laurel for heritage, the country outline with the workshop town dotted for
  "made by hand". Every place that shows the same proof (homepage strip, product page row)
  renders the same snippet, and each icon is checked at its real size, not blown up.
- **Check scale at a real viewport.** Sizes lifted from a 1440px board looked oversized
  on a laptop: buttons went from 62px to 48px, headings down a step.
- **On-page copy follows the brand voice, placeholders included.** "Three questions away"
  read as AI. "Fill in the questions to the left to find your perfect match" did not.
  Where a line points at layout ("to the left"), give phones their own wording ("above").

- **Know what a variant option means before you draw it.** One client's Black/White option is
  the fin's rail colour, not the design's colour, so colour swatches on the cards told
  people a design came in two colourways. Read the option against the product photos; if it
  is not the thing the swatch would show, leave swatches off.
- **Treat every image in a card the same way.** Stores mix studio shots on white with
  lifestyle photos, and the hover image is often the studio one. If the first image
  multiplies into a tinted well, the second must too, or hover flashes a white box.
- **A result button names the result.** "Shop Composite Soft Flex Fins", built from the
  result, beats a generic "Choose your pattern". Keep prices out of a recommendation;
  the product page carries them.
- **Every piece of client feedback that touched a design choice goes back into the design
  file as well as the theme,** or the parity walk starts flagging the fix as a miss.

- **Split a multi-page build so builders never share a file.** Each page gets its own
  section, snippet and asset prefix, its own `design/parity/<page>.json`, and its own
  template JSON pushed with `npm run deploy -- --with-json --json templates/<its>.json`.
  Shared pieces (the product card, the header, the stylesheet) are extracted before the
  split and owned by one person. `npm run deploy` takes a lock, so parallel deploys queue.

- **A change to a shared class gets the full walk, never a filtered one.** On one build a
  `flex: 1 1 0` added to `.dv-split > .dv-media` to fix one section collapsed another section's photo
  in another to 0px, because that section's own rule had turned off grow and shrink. The walk
  was run for the section being fixed only. Run `npm run parity` with no filter after any edit
  to shared CSS, and read the failures before deploying anything else.
- **A zero-size box is broken, never "not visible".** A check that skips elements with no
  width passes the exact bug it exists for. Skip only what is not rendered
  (`!el.getClientRects().length`); a rendered box of 0px fails. The walk now fails any state
  with a visible image collapsed to nothing, whatever the state is about.
- **Photos keep their colour.** Text over a photo sits on a bottom blur that fades out
  upwards (`.dv-fade`: masked backdrop blur, a light tint only at the very bottom). No dark
  layer across the whole image, no multiply tint, no desaturate filter. Write a guard for this theme's
  own sections that fails on a full-cover layer still dark at the top.
- **An image box sets the size and the photo crops to it.** `object-fit: cover`, image
  absolute inside a box with its own height or aspect ratio. A tall upload loses top and
  bottom, a wide one loses the sides; the photo never decides how wide its box is.
- **Product shots blend like the product cards wherever they appear.** A picked image of a
  product on white shows as a white box; pick the product and render its featured image,
  multiplied into the tinted background.

- **Horizon ships SEO defects; fix them on day one.** A hidden shop-name H1 on the homepage
  (two H1s with the hero), an Organization `url` built from the current page, indexable
  search pages, a title suffix that doubles when a merchant's SEO title already names the
  brand, and no description where the merchant left one blank. `seo-basics.mjs` guards all
  of them. Fallback descriptions must be true for every product type: "handmade" on a
  fallback reached products made overseas before it was caught.

- **A check that returns nothing is not a pass.** A `check` written as a bare arrow function
  was evaluated to the function itself, read as "no problems", and passed eight states while the
  menu it guarded was covered. The walk now calls a function check and fails anything that is not
  a list. Prove every new check by breaking the thing it guards and watching it fail.
- **Page layers stay under the header.** Filter bars, sort menus and sticky bars use Horizon's
  layer scale (`var(--layer-raised)`, `--layer-heightened`, `--layer-sticky`), never a raw
  z-index of 12 or more, or the header's dropdown slides under them. Guard this theme's own CSS for it.
- **Open the cart drawer at the click.** Shopify takes 0.75 to 3 s to add a line (the first add
  of a visit creates the cart). Horizon fires its cart event before the request, so open the
  drawer then, with a solid "Adding to cart" state, and let the response fill it.
- **A secondary button beside a primary one matches its height.** The walk fails a mismatched pair.

- **content-visibility cuts a blend off from its backdrop.** `content-visibility: auto`,
  `contain: paint`, `isolation` and opacity each start a new group, so a `mix-blend-mode:
  multiply` image inside can only blend with what is inside that group. Put the tinted
  background on the contained element itself. The walk fails a multiplied image cut off this way.

- **Collection copy goes under the products, not above them.** The top of a collection shows
  its title and one sentence with "Read more"; the full description sits in an About block
  below the grid. A block of copy above the products makes shoppers bounce (Marcel, 1 Oct 2026),
  and search engines read it wherever it is.
- **Never type a price into copy.** Descriptions, meta descriptions, articles, section defaults:
  prices change and nobody updates the copy. Prices come from the product's price field only.
  `no-typed-prices.mjs` fails on a "$" amount in templates, section groups and setting defaults.

- **Sideways rows load ahead.** Native lazy loading waits until each card in a horizontal
  row is scrolled to, so on a slow connection the row fills in card by card (1 Oct
  2026). After `load`, observe each row and switch its lazy images to eager when it comes
  within a screen. On desktop Horizon scrolls the page inside `.page-wrapper`: an observer
  rooted on the viewport is clipped at the fold and never fires early, so root it on the
  wrapper when that is the scroller. Test with a throttled headless Chrome, never the app's
  browser pane: a hidden pane never fires IntersectionObserver at all.

- **iOS will not swipe a row inside `content-visibility: auto`.** Every iPhone browser is
  WebKit, and WebKit does not touch-scroll a container whose content grows after it is created,
  which is what content-visibility does to a row below the fold (a "Shop the range" row, Chrome
  on iPhone). A trackpad still scrolls it and Chrome's swipe emulation passes, so only a real
  iPhone shows it. Under `@supports (-webkit-touch-callout: none)`, give any content-visibility
  holder that `:has()` a sideways row `content-visibility: visible`. Lighthouse runs Chrome, so
  scores do not move.
- **Every sideways scroller is `position: relative`.** A scroller only clips what it
  contains, and an absolutely placed child (a visually hidden label in a card) belongs to the
  nearest positioned ancestor. Placed against the section, the labels sat outside the row and
  the page swiped sideways into white space on iPhones, once content-visibility (whose paint
  containment had hidden it) was turned off there. The parity walk now fails any state where
  the page scrolls sideways with content-visibility forced off.
- **Horizon colours every `<summary>` on hover, and a phone tap leaves hover stuck.** On a dark
  footer the tapped accordion heading went black on black. Reset it once for the brand's
  own markup: `:is([class*="dv-"], [class*="dv-"] *) > summary:hover { color: inherit }`, and
  tap every accordion on a dark surface at 390px before handing over.
- **A full-photo section fits one screen under the sticky header.** Desktop height
  `min(<design height>, 100svh - var(--header-height))`; on phones the photo takes what the text
  panel leaves (clamp) and long copy is cut to one paragraph. Measure at 1440x900, 1280x720,
  393x659 and 375x553, the page area of an iPhone 15 and an iPhone SE (1 Oct 2026).
- **One tap plays a YouTube film on a phone only if the player exists before the tap.** A player
  built on the tap starts after it, iOS does not count that as the visitor's gesture, and YouTube
  shows its own play button. Build the player under the poster as the card comes into view, set
  the poster to `pointer-events: none`, fade it when the player reports playing.
- **Dots and ticks under a slider are buttons.** Visitors click them. A labelled button with a
  44px (or 24px on dense dots) hit area, drawn small with a pseudo-element.
- **Tabs load ahead too.** A hidden tab panel's lazy image only starts when the tab is
  clicked, a one to two second blank on every tab. When the section nears
  the screen, switch hidden panels' images to eager (and the first few cards of a hidden row).
- **Every sideways row that overflows has arrows on desktop.** Render them always and hide
  them in JS when the cards fit; never behind a "show arrows" setting, which left a row that
  could not be moved with a mouse. The parity walk fails an overflowing row with no arrows.
- **A cropped photo keeps its subject.** Images fill their box, so a portrait photo in a
  landscape box on a phone can lose the person entirely (a swimmer under a yacht read as a
  yacht). Give image blocks a focus setting (object-position), default the image's Shopify
  focal point, and look at every crop at 390px and desktop before handing over.
- **Button labels stay on one line.** A derived label ("Shop Composite Medium Flex Fins")
  wrapped on phones. Size for the longest label at 360px; the parity walk fails a wrapped one.
- **A push "with errors" exits 0.** Shopify keeps the old copy of every file it rejects (an invalid
  schema, a Liquid syntax error) and the CLI still prints success. `npm run deploy` now pushes with
  `--json` and stops on any rejected file (1 Oct 2026: the header never uploaded and the
  deploy said "Code pushed"). Read every push's errors; a blank `default` on a text setting is one.
- **No filter inside another filter's arguments.** `image_tag: alt: x | default: '', class: 'y'`
  ends image_tag at the pipe: the class is lost and `append` receives the extra argument and prints
  a Liquid error. Assign the value first. `no-filter-inside-filter-args.mjs`.
- **An older theme gets baselines, not a pass.** On a theme that arrives with theme-check errors
  (one older theme: 82 in 32 files), `scripts/qa/theme-check-baseline.json` records each file's count from
  the live theme and the check fails only when a file goes up; a new file must have none. Write it
  from a pull of the live theme, never from the working copy, or your own errors become baseline.
  `seo-basics.mjs` reads the layout when there is no `snippets/meta-tags` and keeps a baseline of
  what live already got wrong.
- **Scripts run on Windows too.** The Shopify CLI, npm and npx are `.cmd` files there, which Node
  will not start directly, and there is no `sleep` or `which`. Start them with `execCli`,
  `sleepSync` and `haveCli` from `scripts/platform.mjs`, and test "run directly" with `isMain`;
  `tests/platform.test.mjs` fails on anything else. On Windows, run install.sh from Git Bash and
  the tests with `npm test`.

- **Faster first paint exposes late CSS.** Removing render-blocking scripts lets the page paint
  before a section's own `<style>` (often at the end of the section) and before unsized images arrive,
  so it jumps (1 Oct 2026: collection 0 to 0.18, Safety 0.47). Put section styles before the
  markup, size images with width/height plus `height: auto; max-width: 100%`, and measure layout shift
  preview against live with the same headless method, never one against Lighthouse's other run.
  `sized-images-shrink.mjs`, `deferred-plugins-wait.mjs`.
### Store content

- **Images go in the store's Files and are set through the section's image picker.**
  Never ship photos in `assets/` as fallbacks, and never add a "default image file" text
  field beside a picker: it is a second image setting nobody asked for.
  `python3 scripts/upload-files.py --store <store> <files>` uploads and prints the
  `shopify://shop_images/...` value to put in the template (`shopify://files/videos/...` for a
  video, and the Files CDN url for anything else, such as audio or a PDF).
- **Turn on the cart drawer opening on add.** Horizon only opens the drawer when a product is
  added if Theme settings > Cart > "Open cart drawer when a product is added" is on
  (`auto_open_cart_drawer`), and it ships off. Without it the add looks like it did nothing.
- **Carry the favicon over.** It is a theme setting, not a store one, so a new theme starts with
  a blank browser tab icon. Copy the live theme's (Theme settings > Logo and favicon, the same
  file from Files) on day one. `seo-basics.mjs` fails while `config/settings_data.json` has none.
- **Never edit the live theme's menus.** Create new menus for the new theme
  (`menuCreate`) and point every menu setting at them: header, mobile drawer and each footer
  column. One footer column left on the store's old menu reads as "the old menu is still
  there".
- **Store writes need `shopify store auth`**, which installs Shopify's "CLI Connector
  App" on the store with the scopes you ask for (for example `write_files`,
  `write_online_store_navigation`, `write_content`). Tell the person approving it what it
  is. It can be removed under Settings, Apps when the build is done.
- **Blog embeds style themselves inline.** A post is rendered by whichever theme is live, so
  a video embed that relies on the new theme's CSS shows as a tiny box on the old one.
- **Copy that goes in the footer is brand copy too.** "Newsletter sign up" is a label, not a
  line; write it in the brand's voice, and never promise a send frequency nobody confirmed.
- **Content that goes public waits for a yes.** Blog posts, pages and menus for a new
  theme are created unpublished or unlinked, and published only on the client's go.

### Access and tooling

- **Open a client store from the Partner Dashboard** (Stores, the store, Log in) the first
  time. Typing `<store>.myshopify.com/admin` fails until that collaborator login exists.
- **A brand-new theme needs its JSON templates once.** `.shopifyignore` keeps
  `templates/*.json` and `config/settings_data.json` out of every push, so a new
  unpublished theme gets no pages and 404s. Push those files to that new theme only,
  once, from a copy of just those files, before anyone edits it in the editor. After that
  the normal rule applies: pull before you touch them.
- **Horizon scrolls inside `.page-wrapper`, not the window.** Measure overflow and scroll
  positions there.
- **That same scroller defeats `loading="lazy"`.** On Horizon every lazy image on the page
  downloaded before the hero painted (2.2 MB), costing about 10 mobile points. Put
  `content-visibility: auto; contain-intrinsic-size: auto 760px` on below-the-fold sections.
- **Horizon loads every product-page module on every page.** On a homepage with no Horizon
  product cards, skip them there (`unless template.name == 'index'` around variant-picker,
  product-form, media, slideshow and the rest in `snippets/scripts.liquid`), then test the
  menu, search and cart drawer still work.
- **Lighthouse on one machine swings by 15 to 30 points.** One live site scored 55 and 87 an
  hour apart. `npm run speed` takes the median of five; never report a single run, and re-run
  it after every round of changes, since each new section or image set moves it.
- **In zsh, an unquoted `$FILES` is one argument, not many.** `shopify theme push $FILES` with
  `FILES="--only a --only b"` pushed none of the files and reported success (1 Oct 2026).
  Build an array: `args=(); for f in ...; do args+=(--only "$f"); done; shopify theme push "${args[@]}"`.
  Then pull the theme and diff it against the repo before testing anything.
- **Test the code Shopify is serving, not the code you pushed.** After a push the storefront can render
  the previous layout for a few minutes. Before any browser check, fetch the page and confirm a string
  from the change is in the HTML; until then every test passes against the old code.
- **In zsh, `$var:path` is a modifier, not a string.** Write `"${var}:path"` in git
  commands, or `git show $c:file` runs something else entirely.

---

## Guards: `scripts/qa/` is the repo's memory

Every guard exists because that bug shipped, and its header says which. The fix
and the guard land in the same commit, proven by reverting the fix and watching
the guard fail.

Keep them narrow. A guard that fires on legitimate work gets deleted, which is
worse than no guard. Where proof needs a browser or a store, the guard checks the
authoring shape and welds to a `*-walk.mjs`, matching its assertion rather than a
word in a comment.

**A guard that cannot run must not report a pass.** Missing dependency means fail
loudly. A silent skip exiting 0 is the bug it exists to catch.

### Write these on day one

| Guard | Fails on |
| --- | --- |
| `no-live-push.mjs` | `--live`, `--allow-live`, `--publish`, their short forms (`push -l`, `-a`, `-p`) or `theme publish` in any script or workflow |
| `merchant-files-are-not-pushed.mjs` | a push not excluding `config/settings_data.json` and `templates/*.json` |
| `no-committed-secrets.mjs` | a token, a client secret, a committed `.env` |
| `one-api-version.mjs` | an API version outside the module that owns it |
| `money-is-not-a-float.mjs` | float arithmetic on a price, amount or total |
| `a-currency-is-formatted.mjs` | a hardcoded currency symbol |
| `a-metafield-is-guarded.mjs` | a metafield with no absent branch, or defaulted to 0 |
| `an-image-has-a-width.mjs` | `image_url` with no width, or a lazy image above the fold |
| `a-section-has-a-schema.mjs` | no valid schema, duplicate setting ids, settings with no default |
| `a-webhook-verifies-its-hmac.mjs` | a route reading the body before verifying, or verifying a parsed body |
| `a-webhook-is-idempotent.mjs` | a handler with no idempotency key |
| `a-mutation-reads-its-errors.mjs` | `userErrors` never checked |
| `theme-check-clean.mjs` | new offences above a baseline that may only fall |
| `translation-keys-exist.mjs` (in the kit) | a `'key' \| t` the default locale file lacks, which shows "Translation missing" |

For a rule arriving late, use the baseline pattern: commit the current violation
count per file and fail when one goes up. The backlog only falls.

---

## Shipping

This brand's own shape is in CLAUDE.md. The shape that works: a branch push builds a preview, a
person checks the review link and approves, `npm run release` puts it on the live theme, and the
branch merges into main.

`scripts/qa/ship-gate.mjs` enforces it as a `PreToolUse` hook on Bash, PowerShell, Write and Edit (wired in
`.claude/settings.json`) and denies the tool call for:

1. **Publishing.** `theme publish`, `theme delete`, `--live`, `--allow-live`, `--publish`, the
   short forms (`push -l`, `-a`, `-p`, `dev -a`) and an `--environment` whose
   `shopify.theme.toml` turns any of them on. No bypass, except publishing or a live push on a
   development store, which the gate confirms with Shopify (`scripts/dev-store.mjs`).
   `theme delete` has none. A pull from live (`theme pull --live` or `-l`) with nothing that
   writes in the same command is allowed when the theme folders have no uncommitted changes.
   Approved work goes live through `npm run release`, not through these.
   Quotes do not hide a command (`"shopify" theme publish`, `sh -c "..."`, `eval`), but in a
   command that only runs grep, rg, echo, printf, `git commit`/`log` or `gh pr`/`issue` (piped
   into head, tail or wc at most) quoted text is data.
2. **A push carrying merchant files.** Denied until `.shopifyignore` covers them
   or the push names its files with `--only`. No bypass. `shopify theme dev` never uploads
   locales, so the gate notes it: `npm run dev:locales -- --theme <id>` sends `locales/*.json` (only
   those) to a theme Shopify says is a development theme.
3. **A merge with no evidence.** It reads the PR and checks the three rules below.
4. **A push that is not green.** `npm run qa` first. Bypass `SKIP_QA=1`, and say
   so if you use it. The git pre-push hook takes the same bypass (`SKIP_QA=1 git push`);
   never `--no-verify`. A guard problem live already had passes; only problems the build adds
   fail. Live is the theme as first pulled (the repo's first commit, or the `from` commit in
   `hard-coded-text-baseline.json`), with each file a later commit whose subject starts
   `Live Sync` (not a merge) changed taken from that commit. A file the newest Live Sync left alone is
   live's when it is exactly as master (or main) had it where the branch left master: releases reach
   master through merges, and the pull found it the same as live. A file the branch changed before
   that sync, or a release not yet finished into master, is not. This trusts master (or main, or
   origin's) to hold only releases that went live: merge a release into master only once it is live.
   A `Staging Sync` is not live. Commit
   every pull of live as `Live Sync ...` and nothing else under that name: the task's own lines in
   a `Live Sync` commit, a hand merge with live's change included, pass as live's. A push in another repo (plain `cd` and git steps, a git step's
   output through `2>&1 | tail -N` or `| head -N` included) is that repo's to gate.
5. **An approval.** `npm run approve`, `scripts/approve.mjs`, or writing
   `.release-approval.json`. No bypass: an approval means a person looked.
6. **Accepting screenshots or faking a pass.** `npm run visual -- --approve`, copying into
   `design/visual-baseline/`, or writing `.qa-pass.json`. No bypass. Only a full `npm run deploy`
   (no `--skip-walks`, no `SKIP_QA`, every check green) writes the QA pass, and approve and
   release both refuse without one for this exact code.

### Approve, then release

A client's live theme id often has to stay the same (apps and integrations are tied to it), so
publishing the preview is not the way approved work goes live (Marcel, 21 Oct 2026: "we want the
team to be able to merge with main once it has been approved by them manually checking the
preview link").

1. `npm run deploy`. It ends with the review link.
2. Give the person the review link, pointed at the page the work changed, and this to paste in
   their own terminal once they have checked it:
   `npm run approve -- --by "Their name"`. It refuses unless the preview shows this repo's code,
   so nobody approves one thing and releases another, and unless the last full deploy passed every
   check on that code. If pictures changed, it lists them and they approve again with
   `--pictures-checked` once they have opened each one.
3. Once they say it is approved, `npm run release` is yours to run. It refuses if the code changed
   since the approval or its last full QA pass, or the reviews are not stamped. It pushes only the code that differs from
   live, plus templates live does not have yet. It never touches a template or settings file live
   already has, and it stops if live holds a file this repo has never seen, bringing that file
   into `.theme-incoming/` to merge. For a locale file live already has, it adds only the text
   keys live lacks, written into live's own text so its comments and translator notes stay, and
   leaves every value live has as it is (the client edits that wording in the editor). It lists any
   repo wording it did not send, and stops if a key the code prints would still be missing on live. The live
   theme keeps its id.
4. Merge the branch into main and commit `releases.log` (who approved what, when).

Check the live site after the release and say what customers now see.

If the gate blocks something legitimate, fix the gate and its test in the same
commit. Do not reword a command to slip past it.

### Push, then a PR

Two gates run on push: `npm run qa` plus typecheck, then a review of the outgoing
diff for correctness regressions, instance-not-class fixes, absent looking like
failed, and removed guards. Not style.

The PR says what changed, the issue it closes, the preview URL, and what was and
was not verified. "Not opened in a browser" is the honest sentence. "All guards
green" over a page nobody looked at is a lie in the PR body.

### Every PR gets a code review

Run `/code-review high <PR number>` before merging, `max` for anything touching a
live store, auth, tokens, money, or the gates. Fix what it confirms in the same
branch. A finding you reject gets a reason in the PR body. Record the review on
its own line, then merge. A fix bigger than a line or two gets reviewed again.

### What a merge requires

1. Every check green. Not amber, not still running.
2. Anything that renders was looked at below 768px and above, on a preview theme.
3. The PR body records the code review.

`mergeVerdict` checks all three before the merge runs. None of them routes
anything to a person: they send you to look, then you merge.

**Rule 2 must never decide the scope.** Dropping a template from a PR to avoid
the browser trip, or deferring the visible half to the next PR, is the rule
working backwards.

---

## How to work

**Spend subagents to protect the main context.** The main thread holds the plan
and the constraints. Send exploration and research out, keep the conclusion. One
question per subagent, independent ones in a single message so they run at once.
"Which templates render this snippet", "what does this app block inject", "where
else is this metafield read" are three subagents and three sentences back.

**Ask once whether the elegant version exists.** If the fix feels hacky, a special
case, a flag threaded through three snippets, build the version you would write
knowing what you now know. Ask once, and skip it for obvious fixes.

**Simplest change that works.** Impact as little code as possible.

**No band-aids.** Find the root cause. A temporary fix with no follow-up is a
permanent fix that is also wrong, and the next agency inherits it.

**Touch only what the task needs.** Every unrelated line is a bug you volunteered
for and a merge conflict for whoever is next to you. This is in tension with "fix
the class, not the instance", and the resolution is to sweep the class of the
reported bug and nothing else.

### Not taken from the circulated CLAUDE.md

- **`tasks/todo.md` and `tasks/lessons.md`.** Durable lessons go in `scripts/qa/`
  as a guard, in-flight steps go in the todo tool. A lesson as prose degrades
  silently; the same lesson as a guard fails the build.
- **"Check in before starting implementation."** The plan is a thinking tool, not
  a gate.
- **"Would a staff engineer approve this?"** Naming the states and the widths
  beats a rhetorical question that passes every defect here.

## Plan before you build

**Anything past a one line fix gets a written plan**, in the issue or the PR
description, and then you execute it. Plan when the change touches more than one
file, changes the data model, changes what the merchant maintains, or you have
not opened this theme before. Skip it for a typo or a padding fix.

Six questions, because getting one wrong means redoing the work:

1. **What is this theme built on.** A fork of Dawn or a paid theme, plus years of
   edits and app injections. Assuming Dawn's structure is the usual wrong turn.
2. **Does something already do this.** An installed app or a theme setting nobody
   has opened.
3. **Where does the data live.** Section setting, metafield, metaobject, line item
   property, or an app. The expensive one to reverse: once 400 products are
   filled in, changing a namespace or type is a migration. Write down what you
   chose. Every word a shopper sees lives in one of these or a locale key, never
   in the Liquid (see "Nothing Is Hard-Coded").
4. **Theme edit or app block.** A theme edit dies the day the client changes
   theme. An app block survives.
5. **Can Liquid do this.** Discounts, shipping and payment customisation are
   Functions. Finding that out after building it in Liquid wastes the build.
6. **What does the live theme do that this must keep.** On a new theme, `npm run carryover`
   answers it (see "Carry Over What the Live Theme Does"). Its report goes into the plan.

Write the plan, then start. "Here is my plan, shall I proceed?" is the round trip
this file exists to remove. The exception is question 3: if the data model
decision changes what gets built, ask it as one short question with a
recommendation, and keep building everything that does not depend on it.

**At the second failed attempt at the same thing, stop editing.** Name the
assumption that might be wrong and check it. Usual culprits: you are editing a
section the template does not use, an app block renders over your change, the
editor differs from the storefront, or the asset is cached.

## How work runs here

**The client or the account manager describes the problem. The rest is yours.**
Brief it, plan it, build it, verify it, PR, review, merge, next one. Keep going
until the queue is done or you are blocked.

Do not end a turn asking whether to continue. The open issue list is the plan.

Three things stop you:

1. **A credential only a person can issue.** A collaborator request, an API scope,
   a Partners invite. Say which and what it unblocks.
2. **A decision that changes what gets built**, where guessing wrong wastes the
   work. Not an ordering preference: pick one and say which.
3. **Anything on the never list.**

Finish everything that is not blocked first, then say in one line what is blocked.

## Reporting back

**One sentence when the work is done.** What works, where it landed, preview or
live.

> Preview is up: PR #41 merged, the size guide renders from the metafield and
> falls back to nothing when a product has none. Review it:
> [the size guide on a product](https://www.acme.com.au/products/tee?preview_theme_id=123)

**Every report on work that went to a preview gives the review link** (deploy prints it), as a
link a person can click, pointed at the page the work changed rather than the homepage. Several
pages changed means one link each. Marcel, 21 Oct 2026: "anytime you've done work on staging, you
provide a link for the person to review it".

Say **live** only once `npm run release` has run (or the theme is published) and you have
loaded the live URL. A merge is not a release.

**If something needs a person, a second line starting "Needs you:"**, naming the
one thing and what it unblocks. If nothing does, there is no second line.

> Needs you: check the review link, then run `npm run approve -- --by "Your name"` in your terminal.

Two lines maximum. What changed, which files, what was checked: all of it belongs
in the PR body.

A handover is not finished until `npm run parity` has run and every picture has been
looked at, `npm run speed` has passed, and `npm run seo` and `npm run a11y` have no FAIL. Its WARNs go in the
handover report as content for the merchant to write. If any of these did not happen, say so
in the line.

---

## Skills

`shopify-ai-toolkit@claude-plugins-official` is declared in
`.claude/settings.json` and installed by `install.sh`. Its skills read the
real documentation rather than recalling it, which matters because the APIs
change quarterly: `shopify-liquid`, `shopify-admin`, `shopify-use-shopify-cli`,
`shopify-functions`, `shopify-hydrogen`, `shopify-polaris-*`.

Use them before writing a query from memory.

`/code-review` is built into Claude Code, so there is nothing to install for the
review step in Shipping.
