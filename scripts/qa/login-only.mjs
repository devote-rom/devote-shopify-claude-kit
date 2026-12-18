// A store open to logged-in customers only.
//
// Exists because a B2B dealer store (Dec 2026), where every page needs a customer login, failed every
// handover deploy: the page walks run logged out, every page came back as the login page and was NOT
// CHECKED, each walk exited 1, and deploy said the handover failed, so the deploy could never pass.
// Now a walk that could check nothing more because the store sent it to its login page says so once
// and exits LOGIN_ONLY_EXIT. Deploy lists that walk as NOT CHECKED (never as passed), and the QA pass
// carries it to the person approving, who checks those pages by hand while logged in.
//
// The walks that see only the preview cannot tell a login-only store from a preview that sends every
// guest to login. The carry-over, forms, live comparison, journeys and speed walks open live too, and
// count a login page only when live sent them there, and deploy accepts a login-only walk only when one
// of those confirmed it, so a preview that gates pages live does not still fails the deploy.

export const LOGIN_ONLY_EXIT = 3;

const LOGIN = /login page came back/;
// A login-gated store can answer 404 for a page it hides from guests (an app that locks pages can).
// Only the walks' own status wording counts, never a 404 inside a URL.
const NOT_FOUND = /(^|\b(returned|gave) )404$/;
const isHome = (path) => String(path).replace(/[?#].*$/, "").replace(/\/+$/, "") === "";

/** Whether one miss ({ reason, login? }) is the store's login page standing in for the page. */
export const isLoginGate = (m) => m.login ?? LOGIN.test(String(m.reason));

/**
 * Whether a walk's misses are all the store's login gate: missed is [{ path, reason, login? }], one per
 * page (or page and size) the walk could not check; failed is how many it checked and failed; checked
 * is how many it did check. True when at least one page came back as the login page, nothing failed,
 * every other miss was the login page too (or a 404, once the homepage itself went to login), and
 * either the homepage went to login or nothing at all could be checked. A public store with one
 * customer-only page is not login-only. login: false says a login page is not the store's gate (the
 * preview alone went there).
 */
export function loginOnly(missed, { failed = 0, checked = 0 } = {}) {
  if (failed || !missed.some(isLoginGate)) return false;
  const homeGated = missed.some((m) => isLoginGate(m) && isHome(m.path));
  if (!homeGated && checked) return false;
  return missed.every((m) => isLoginGate(m) || (homeGated && NOT_FOUND.test(String(m.reason))));
}

/** The one line a walk prints for a login-only store. */
export function loginOnlyLine(walk, missed) {
  const pages = [...new Set(missed.map((m) => m.path))];
  return `NOT CHECKED: the store is login-only: the ${walk} walk cannot check it while logged out (${pages.length} page${pages.length === 1 ? "" : "s"} came back as the login page${missed.some((m) => NOT_FOUND.test(String(m.reason))) ? " or hidden with a 404" : ""}). Check ${pages.length === 1 ? "it" : "them"} by hand, logged in as a customer.`;
}
