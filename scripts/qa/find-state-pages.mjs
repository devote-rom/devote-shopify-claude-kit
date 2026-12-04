// npm run pages: find the brand's state pages (sold out, on sale, most variants, longest title, an
// empty collection) from the store's catalogue and write design/state-pages.json. See page-list.mjs.
//   SHOP_DOMAIN=www.acme.com.au npm run pages     (deploy passes its --domain)
// The catalogue is the one every walk shares (scripts/qa/catalogue.mjs): the Admin API, or the
// storefront's products.json and collections.json without store auth. A store that refuses both
// gets the fixed pages only, and the run says so: it never claims it found what it could not look for.
//
// A refused products.json limits product data reads only, never the pages the walks open (pace.mjs):
// on 25 Nov 2026 one refused read here stopped every walk after it while the store's pages loaded fine.
// A failed look keeps the list already there; with none, the fixed pages are written and marked
// incomplete so the next deploy looks again instead of waiting a month.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { FIXED_STATE_PAGES, STATE_FILE, pickStatePages } from "./page-list.mjs";
import { deployTarget } from "../approval.mjs";
import { isMain } from "../platform.mjs";
import { catalogueNote, readCatalogue } from "./catalogue.mjs";

/** opts go to readCatalogue (store, run, fetchJson, file), so a test can stand in for the store. */
export async function findStatePages(domain, opts = {}) {
  const base = `https://${domain.replace(/^https?:\/\//, "").replace(/\/$/, "")}`;
  const store = opts.store ?? process.env.SHOPIFY_STORE ?? deployTarget().store;
  const cat = await readCatalogue({ store, bases: [{ base }], ...opts });
  return { pages: pickStatePages(cat.products || [], cat.collections || []), problems: cat.ok ? [] : [cat.miss], note: catalogueNote(cat, store) };
}

if (isMain(import.meta.url)) {
  const domain = process.env.SHOP_DOMAIN || deployTarget().domain;
  if (!domain) { console.log("NOT CHECKED: no domain. Set SHOP_DOMAIN or --domain in package.json's deploy script."); process.exit(1); }
  const { pages, problems, note } = await findStatePages(domain);
  if (note) console.log(note);
  if (problems.length && existsSync(STATE_FILE)) {
    console.log(`\nCould not look for sold-out, sale and other product states: ${problems.join("; ")}. Kept the list already in design/state-pages.json.`);
    process.exit(1);
  }
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify({ found: new Date().toISOString().slice(0, 10), from: domain, ...(problems.length ? { incomplete: true } : {}), pages }, null, 2) + "\n");
  for (const p of pages) console.log(`  ${p.path}  (${p.why})`);
  const found = pages.length - FIXED_STATE_PAGES.length;
  if (problems.length) {
    console.log(`\nCould not look for sold-out, sale and other product states: ${problems.join("; ")}. Only the fixed pages were written; the next deploy looks again.`);
    process.exit(1);
  }
  console.log(`\n${found} product or collection state page(s) found, plus ${FIXED_STATE_PAGES.length} fixed ones, in design/state-pages.json. Commit it.`);
}
