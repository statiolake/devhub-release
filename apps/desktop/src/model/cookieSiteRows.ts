/** The import sheet's rows (`cookieSites.ts`), made in main: no page loads the list of sites. */

import { byCodeUnit } from "./nameOrder.js";
import {
  type CookieSiteRow,
  type ReplacedLogin,
  sensitiveKindOf,
  type ImportKind,
} from "./cookieSites.js";
import { siteOf } from "./site.js";

/**
 * Each password that would replace DevHub's is a row of its own, after its
 * site's.
 */
export function cookieSiteRows(
  cookieHosts: Iterable<string>,
  passwordHosts: Iterable<string> = [],
  replaced: Iterable<ReplacedLogin> = [],
): readonly CookieSiteRow[] {
  const counts = new Map<string, Record<ImportKind, number>>();
  const count = (host: string, kind: ImportKind) => {
    const site = siteOf(host);
    const row = counts.get(site) ?? { cookies: 0, passwords: 0 };
    row[kind] += 1;
    counts.set(site, row);
  };
  for (const host of cookieHosts) count(host, "cookies");
  for (const host of passwordHosts) count(host, "passwords");
  const sites = [...counts].map(
    ([site, { cookies, passwords }]): CookieSiteRow => {
      const sensitive = sensitiveKindOf(site);
      return sensitive === undefined
        ? { site, cookies, passwords }
        : { site, cookies, passwords, sensitive };
    },
  );
  const replacing = [...replaced].map(
    (login): CookieSiteRow => ({
      site: siteOf(login.host),
      cookies: 0,
      passwords: 1,
      replaces: login,
    }),
  );
  return [...sites, ...replacing].sort((a, b) => byCodeUnit(a.site, b.site));
}
