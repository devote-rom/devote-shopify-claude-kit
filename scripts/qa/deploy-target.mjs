// Guard: package.json's deploy script names the store, the preview theme and the store's real
// domain. Without the domain, deploy cannot run the SEO, accessibility and speed checks; without
// the store and theme it cannot push at all. Two brands ran for weeks with these missing and
// their checks never ran once (9 Oct 2026). Setup and new-brand must ask for them, and the
// SessionStart hook reminds every session until they are filled in.
//
// Theme repos only: an app (no sections/ and layout/) does not deploy a theme.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMain } from "../platform.mjs";

const FILLER = /fill-?in|example|acme|your-store|<|>/i;

function deployFlags(packageJson) {
  let deploy = "";
  try { deploy = JSON.parse(packageJson ?? "")?.scripts?.deploy || ""; } catch { deploy = ""; }
  const flag = (name) => deploy.match(new RegExp(`--${name}[=\\s]+['"]?([^\\s'"]+)`))?.[1] || "";
  const domain = flag("domain").replace(/^https?:\/\//i, "").replace(/\/$/, "");
  return { store: flag("store"), theme: flag("theme"), domain };
}

const validStore = (store) => /^[a-z0-9-]+\.myshopify\.com$/i.test(store) && !FILLER.test(store);
// A store with no custom domain yet (not launched) has only its own myshopify.com address.
const ownAddress = ({ store, domain }) => validStore(store) && domain.toLowerCase() === store.toLowerCase();

/**
 * What the deploy script is missing, as words to show a person. Empty means complete.
 * @param {string|null} packageJson the text of package.json, or null when there is none
 */
export function missingDeployTarget(packageJson) {
  const target = deployFlags(packageJson);
  const { store, theme, domain } = target;
  const missing = [];
  if (!validStore(store)) missing.push("the store's .myshopify.com address (--store)");
  if (!/^\d+$/.test(theme)) missing.push("the preview theme id (--theme)");
  const realDomain = domain && !FILLER.test(domain) && !/myshopify\.com/i.test(domain) && domain.includes(".");
  if (!realDomain && !ownAddress(target)) missing.push("the store's real website domain, e.g. www.acme.com.au, or the store's own .myshopify.com address while it has no custom domain (--domain)");
  return missing;
}

/** A line to show a person when the deploy target passes but needs changing later; "" when not. */
export function deployTargetNote(packageJson) {
  if (!ownAddress(deployFlags(packageJson))) return "";
  return "  NOTE --domain is the store's own .myshopify.com address: no custom domain yet, so the walks and the review link use the myshopify.com preview. Set --domain to the real domain at launch.";
}

export function isThemeRepo(root) {
  return existsSync(join(root, "sections")) && existsSync(join(root, "layout"));
}

/** A Shopify app: shopify.app.toml and no layout/. install.sh gives it the app profile. */
export function isAppRepo(root) {
  return existsSync(join(root, "shopify.app.toml")) && !existsSync(join(root, "layout"));
}

if (isMain(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
  if (!isThemeRepo(root)) process.exit(0);
  const pkg = join(root, "package.json");
  const missing = missingDeployTarget(existsSync(pkg) ? readFileSync(pkg, "utf8") : null);
  if (missing.length) {
    console.log(`  FAIL package.json's deploy script is missing ${missing.join(", ")}.`);
    console.log("       Without them deploy cannot push, or pushes without the SEO, accessibility and speed checks.");
    console.log('       Ask the person for anything you cannot read off CLAUDE.md or the live site, then set: "deploy": "node scripts/deploy.mjs --store <x>.myshopify.com --theme <preview id> --domain <www.site.com.au>"');
    process.exit(1);
  }
  const note = deployTargetNote(existsSync(pkg) ? readFileSync(pkg, "utf8") : null);
  if (note) console.log(note);
}
