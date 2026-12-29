/**
 * What a site is: a registrable domain, by the Public Suffix List with its
 * private part, so `accounts.example.co.jp` and `example.co.jp` are one site,
 * and `alice.github.io` and `bob.github.io`, which are different people's, are
 * two. The one rule for a login's page (`main/secrets/logins.ts`), a site an
 * Agent touched and the clearing of its data (`main/browser`), and the import
 * of cookies and passwords. No page loads this: it holds the whole list.
 */

import { getDomain } from "tldts";

export const ALL_A_SITE_LEFT =
  "（Cookie、保存したデータ、キャッシュ、サービスワーカー）";

/** Every site of a profile, where one is named to clear its data: no host is written so. */
export const EVERY_SITE = "*";

/** A site in a sentence about its data: put before Japanese by `joined`. */
export const siteCalled = (site: string): string =>
  site === EVERY_SITE ? "すべてのサイト" : site;

/**
 * The site of a host, or of a cookie's domain. An address, a single label
 * (`localhost`) and a public suffix itself are each their own.
 */
export function siteOf(host: string): string {
  const name = host
    .trim()
    .toLowerCase()
    .replace(/^\./u, "")
    .replace(/\.$/u, "");
  return (
    getDomain(name, { allowPrivateDomains: true, validateHostname: false }) ??
    name
  );
}
