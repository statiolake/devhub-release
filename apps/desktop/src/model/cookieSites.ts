/**
 * The sites of a browser's cookie store and saved passwords, as the person
 * picks them when importing (`docs/browser.md`, "Importing cookies and
 * passwords from Chrome or Edge"): one row per site, with both counts, and
 * a choice of each kind apart — a site's cookies, its passwords, both or
 * neither.
 *
 * A **site** is a registrable domain, so `accounts.example.co.jp` and
 * `.example.co.jp` are one row, `example.co.jp`. DevHub carries no Public
 * Suffix List, so the site is found by a short rule: the last two labels,
 * or three under a country's generic second level (`co.jp`, `com.au`) or a
 * host that hands out subdomains to strangers (`github.io`). The rule only
 * groups rows; every cookie keeps its own domain when it is set.
 *
 * **What starts unchecked**: a site whose sign-in reaches the person's
 * money, mail, or every other sign-in (an identity provider), both kinds.
 * Everything else starts checked, each kind it has: the import is for "sign in once" (the dashboards,
 * consoles and code hosts Agents are asked to look at), and a list of
 * hundreds of sites the person had to tick one by one would be ticked
 * wholesale anyway. The sensitive ones are recognised by name (the lists
 * below) and, for banks, by `bank` in the name; the person sees the reason
 * on the row and can check it.
 */

export type SensitiveKind = "bank" | "mail" | "identity";

/** Why a row starts unchecked, as the row says it. */
export const SENSITIVE_LABELS: Readonly<Record<SensitiveKind, string>> = {
  bank: "銀行・金融",
  mail: "メール",
  identity: "ログイン・認証",
};

/**
 * What an import means for Agents, said on the sheet before it and in the
 * notice after it: the kept profile is what an Agent's grant フルセッション
 * gives (`model/browserAccess.ts`).
 */
export const FULL_MODE_NOTE =
  "ブラウザの「フルセッション」を許可したエージェントは、これらの Cookie（ログイン状態）も使えます。";

/**
 * The namespace of DevHub's store an import puts saved passwords in
 * (`devhub://web/<site>-<n>`): the one `[credentials] sources` lists by
 * default.
 */
export const IMPORTED_LOGINS_NAMESPACE = "web";

/**
 * What an import means for passwords: where they go, and that an Agent
 * never reads one (`docs/secrets.md`, "Logins in the browser").
 */
export const PASSWORD_NOTE = `パスワードは DevHub のログイン情報 (devhub://${IMPORTED_LOGINS_NAMESPACE}) になります。エージェントはその値を読めません。「ログイン情報を入力する」を許可したエージェントが頼んだときに、あなたの承認を得て DevHub が入力します。`;

/** One row of the import sheet: a site, and how many cookies and saved passwords it has. */
export interface CookieSiteRow {
  readonly site: string;
  readonly cookies: number;
  readonly passwords: number;
  readonly sensitive?: SensitiveKind;
}

/** Second levels under a two-letter country code that are not registrable. */
const GENERIC_SECOND_LEVEL = new Set([
  "ac",
  "co",
  "com",
  "ed",
  "edu",
  "go",
  "gov",
  "gr",
  "lg",
  "ne",
  "net",
  "or",
  "org",
]);

/** Suffixes whose subdomains belong to different people. */
const SHARED_SUFFIXES = new Set([
  "github.io",
  "gitlab.io",
  "pages.dev",
  "workers.dev",
  "vercel.app",
  "netlify.app",
  "web.app",
  "firebaseapp.com",
  "herokuapp.com",
  "appspot.com",
  "azurewebsites.net",
  "cloudfront.net",
  "blogspot.com",
]);

const SENSITIVE_SITES: ReadonlyMap<string, SensitiveKind> = new Map([
  // Identity providers: a session here signs the person in everywhere else.
  ...(
    [
      "google.com",
      "google.co.jp",
      "microsoftonline.com",
      "microsoft.com",
      "live.com",
      "apple.com",
      "yahoo.com",
      "yahoo.co.jp",
      "facebook.com",
      "line.me",
      "okta.com",
      "oktapreview.com",
      "okta-emea.com",
      "auth0.com",
      "onelogin.com",
      "duosecurity.com",
      "pingidentity.com",
      "jumpcloud.com",
      "1password.com",
      "bitwarden.com",
      "lastpass.com",
    ] as const
  ).map((site) => [site, "identity"] as const),
  // Mail.
  ...(
    [
      "gmail.com",
      "outlook.com",
      "office.com",
      "office365.com",
      "hotmail.com",
      "icloud.com",
      "proton.me",
      "protonmail.com",
      "fastmail.com",
      "zoho.com",
      "hey.com",
      "aol.com",
      "mail.ru",
    ] as const
  ).map((site) => [site, "mail"] as const),
  // Banks, cards, brokers and payments whose name has no `bank` in it.
  ...(
    [
      "paypal.com",
      "stripe.com",
      "wise.com",
      "revolut.com",
      "chase.com",
      "wellsfargo.com",
      "citi.com",
      "capitalone.com",
      "americanexpress.com",
      "hsbc.com",
      "hsbc.co.uk",
      "barclays.co.uk",
      "schwab.com",
      "fidelity.com",
      "vanguard.com",
      "robinhood.com",
      "coinbase.com",
      "mufg.jp",
      "smbc.co.jp",
      "smbc-card.com",
      "smbcnikko.co.jp",
      "japanpost.jp",
      "resona-gr.co.jp",
      "netbk.co.jp",
      "sbisec.co.jp",
      "rakuten-sec.co.jp",
      "rakuten-card.co.jp",
      "monex.co.jp",
      "matsui.co.jp",
      "nomura.co.jp",
      "daiwa.jp",
      "saisoncard.co.jp",
      "jcb.co.jp",
      "paypay.ne.jp",
      "bitflyer.com",
      "moneyforward.com",
    ] as const
  ).map((site) => [site, "bank"] as const),
]);

/** The site a cookie's `host_key` belongs to. */
export function siteOf(hostKey: string): string {
  const host = hostKey
    .trim()
    .toLowerCase()
    .replace(/^\./u, "")
    .replace(/\.$/u, "");
  // An address or a single label (`localhost`) is its own site.
  if (host.includes(":") || /^[\d.]+$/u.test(host) || !host.includes(".")) {
    return host;
  }
  const labels = host.split(".");
  const lastTwo = labels.slice(-2).join(".");
  const [secondLevel, topLevel] = labels.slice(-2) as [string, string];
  const threeLabels =
    SHARED_SUFFIXES.has(lastTwo) ||
    (topLevel.length === 2 && GENERIC_SECOND_LEVEL.has(secondLevel));
  if (threeLabels && labels.length >= 3) return labels.slice(-3).join(".");
  return lastTwo;
}

/** Whether a site starts unchecked, and why. */
export function sensitiveKindOf(site: string): SensitiveKind | undefined {
  const listed = SENSITIVE_SITES.get(site);
  if (listed !== undefined) return listed;
  const name = site.split(".")[0] ?? "";
  return name.includes("bank") ? "bank" : undefined;
}

/**
 * The sheet's rows: each site once, with its cookies (by `host_key`) and
 * saved passwords (by the host of the origin they are for) counted, by name.
 */
export function cookieSiteRows(
  cookieHosts: Iterable<string>,
  passwordHosts: Iterable<string> = [],
): readonly CookieSiteRow[] {
  const counts = new Map<string, { cookies: number; passwords: number }>();
  const count = (host: string, kind: "cookies" | "passwords") => {
    const site = siteOf(host);
    const row = counts.get(site) ?? { cookies: 0, passwords: 0 };
    row[kind] += 1;
    counts.set(site, row);
  };
  for (const host of cookieHosts) count(host, "cookies");
  for (const host of passwordHosts) count(host, "passwords");
  return [...counts]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([site, { cookies, passwords }]) => {
      const sensitive = sensitiveKindOf(site);
      return sensitive === undefined
        ? { site, cookies, passwords }
        : { site, cookies, passwords, sensitive };
    });
}

/** What an import brings in: a site's cookies, its saved passwords, or both. */
export type ImportKind = "cookies" | "passwords";

export const IMPORT_KINDS: readonly ImportKind[] = ["cookies", "passwords"];

/** What the sheet calls each kind. */
export const IMPORT_KIND_LABELS: Readonly<Record<ImportKind, string>> = {
  cookies: "Cookie",
  passwords: "パスワード",
};

/** The sites chosen, for each kind apart. */
export type ImportChoice = Readonly<Record<ImportKind, readonly string[]>>;

/**
 * What is checked when the sheet opens: each kind a site has, unless the
 * site is sensitive. A kind a site has none of is never checked.
 */
export function initiallyChecked(
  rows: readonly CookieSiteRow[],
): Readonly<Record<ImportKind, ReadonlySet<string>>> {
  const of = (kind: ImportKind) =>
    new Set(
      rows
        .filter((row) => row.sensitive === undefined && row[kind] > 0)
        .map((row) => row.site),
    );
  return { cookies: of("cookies"), passwords: of("passwords") };
}
