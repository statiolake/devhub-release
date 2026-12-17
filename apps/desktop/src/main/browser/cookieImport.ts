/**
 * Importing cookies from the person's Chrome or Edge into DevHub's browser
 * (`docs/browser.md`, "Importing cookies from Chrome or Edge"): the one
 * command `import_browser_cookies`, the person's only — the command line
 * offers it, the `devhub` CLI refuses it, and nothing runs it on its own.
 *
 * 1. The person picks a profile of Chrome or Edge.
 * 2. Its cookie store is read from a copy deleted at once
 *    (`chromiumStore.ts`); the values stay encrypted.
 * 3. The person picks the sites (`model/cookieSites.ts`): banking, mail and
 *    sign-in sites start unchecked. Only the site names and counts reach
 *    the window.
 * 4. The key is fetched (`cookieKeys.ts`), the chosen sites' values are
 *    decrypted here in main, and each cookie is set in the kept profile
 *    (`persist:devhub-browser`) — the decrypted value goes nowhere else.
 * 5. What came in, what did not and why, is said in one notice, with the
 *    reminder that Agents with the browser at Full use them.
 */

import {
	type CookieSiteRow,
	cookieSiteRows,
	FULL_MODE_NOTE,
	siteOf,
} from "../../model/cookieSites.js";
import {
	type ChromiumProfile,
	type CookieStore,
	type ImportPlatform,
	type StoredCookie,
} from "./chromiumStore.js";
import { decryptCookieValue, type DecryptFailure } from "./cookieCrypto.js";
import { KeyUnavailable, type ObtainedKeys } from "./cookieKeys.js";

/** What the person is told, as a notice. */
export interface ImportNotice {
	readonly level: "info" | "error";
	readonly summary: string;
	readonly detail?: string;
	/** The program's own words: never a value or a key. */
	readonly technical?: string;
}

export interface CookieImportPorts {
	readonly platform: ImportPlatform;
	profiles(): Promise<readonly ChromiumProfile[]>;
	/** The profile chosen, or undefined when the person cancelled. */
	chooseProfile(
		profiles: readonly ChromiumProfile[],
	): Promise<ChromiumProfile | undefined>;
	readStore(file: string): Promise<CookieStore>;
	/** The sites chosen, or undefined when the person cancelled. */
	chooseSites(
		source: string,
		rows: readonly CookieSiteRow[],
	): Promise<readonly string[] | undefined>;
	keys(profile: ChromiumProfile): Promise<ObtainedKeys>;
	setCookie(details: Electron.CookiesSetDetails): Promise<void>;
	flush(): Promise<void>;
	nowSeconds(): number;
	say(notice: ImportNotice): void;
}

/** Whose words a store's profile is called by: `Google Chrome（仕事）`. */
export function sourceLabel(profile: ChromiumProfile): string {
	return `${profile.browser.label}（${profile.name}）`;
}

export async function importBrowserCookies(
	ports: CookieImportPorts,
): Promise<void> {
	let profile: ChromiumProfile | undefined;
	// What was being done, for what a failure says to do.
	let doing = "Chrome と Edge のプロファイルを探せませんでした。";
	try {
		const profiles = await ports.profiles();
		if (profiles.length === 0) {
			ports.say({
				level: "error",
				summary:
					"Google Chrome と Microsoft Edge のプロファイルが見つかりませんでした。",
				detail:
					"このコンピュータで Chrome か Edge を一度起動してから、もう一度実行してください。",
			});
			return;
		}
		profile = await ports.chooseProfile(profiles);
		if (profile === undefined) return;
		const source = sourceLabel(profile);
		doing =
			"Cookie データベースを読めませんでした。ブラウザを終了してから、もう一度実行してください。";
		const store = await ports.readStore(profile.cookies);
		doing = "取り込むサイトの選択を表示できませんでした。";
		const sites = await ports.chooseSites(
			source,
			cookieSiteRows(store.cookies.map((cookie) => cookie.hostKey)),
		);
		if (sites === undefined || sites.length === 0) return;
		const chosen = new Set(sites);
		doing = "暗号化の鍵を取得できませんでした。";
		const keys = await ports.keys(profile);
		doing = "DevHub のブラウザに Cookie を保存できませんでした。";
		const tally = await setChosen(
			ports,
			store,
			keys,
			store.cookies.filter((cookie) => chosen.has(siteOf(cookie.hostKey))),
		);
		await ports.flush();
		ports.say(resultNotice(source, tally, keys.keyringProblem));
	} catch (error) {
		const from = profile === undefined ? "" : `${sourceLabel(profile)} の `;
		ports.say(
			error instanceof KeyUnavailable
				? {
						level: "error",
						summary: `${from}Cookie を取り込めませんでした。`,
						detail: error.message,
					}
				: {
						level: "error",
						summary: `${from}Cookie を取り込めませんでした。`,
						detail: doing,
						technical: error instanceof Error ? error.message : String(error),
					},
		);
	}
}

/** How an import went, counted. */
export interface ImportTally {
	readonly imported: number;
	readonly sites: number;
	readonly expired: number;
	readonly partitioned: number;
	readonly undecrypted: Readonly<Record<DecryptFailure, number>>;
	/** Cookies the profile refused, with the first refusal's words. */
	readonly refused: number;
	readonly refusal?: string;
}

async function setChosen(
	ports: CookieImportPorts,
	store: CookieStore,
	{ keys }: ObtainedKeys,
	cookies: readonly StoredCookie[],
): Promise<ImportTally> {
	const now = ports.nowSeconds();
	const undecrypted: Record<DecryptFailure, number> = {
		"no-key": 0,
		"wrong-key": 0,
		"unknown-format": 0,
	};
	const sites = new Set<string>();
	let imported = 0;
	let expired = 0;
	let partitioned = 0;
	let refused = 0;
	let refusal: string | undefined;
	for (const cookie of cookies) {
		if (cookie.partitioned) {
			partitioned += 1;
			continue;
		}
		const expires = expirationSeconds(cookie);
		if (expires !== undefined && expires <= now) {
			expired += 1;
			continue;
		}
		let value = cookie.value;
		if (value === "" && cookie.encrypted.length > 0) {
			const opened = decryptCookieValue(
				cookie.encrypted,
				cookie.hostKey,
				store.metaVersion,
				keys,
			);
			if (!opened.ok) {
				undecrypted[opened.failure] += 1;
				continue;
			}
			value = opened.value;
		}
		try {
			await ports.setCookie(setDetails(cookie, value, expires));
			imported += 1;
			sites.add(siteOf(cookie.hostKey));
		} catch (error) {
			refused += 1;
			// Electron's words name the attribute it refused, never the value.
			refusal ??= `${cookie.hostKey} ${cookie.name}: ${error instanceof Error ? error.message : String(error)}`;
		}
	}
	return {
		imported,
		sites: sites.size,
		expired,
		partitioned,
		undecrypted,
		refused,
		...(refusal === undefined ? {} : { refusal }),
	};
}

/** Chromium's 1601 epoch, in seconds before Unix's. */
const WINDOWS_EPOCH_OFFSET = 11_644_473_600n;

/** When a cookie expires, in Unix seconds; undefined for a session cookie. */
export function expirationSeconds(cookie: StoredCookie): number | undefined {
	if (!cookie.persistent || cookie.expiresUtc === 0n) return undefined;
	return Number(cookie.expiresUtc / 1_000_000n - WINDOWS_EPOCH_OFFSET);
}

const SAME_SITE: Readonly<
	Record<number, NonNullable<Electron.CookiesSetDetails["sameSite"]>>
> = { 0: "no_restriction", 1: "lax", 2: "strict" };

/**
 * What `cookies.set` takes for a stored cookie. A domain cookie
 * (`.example.com`) keeps its domain; a host-only one is set by its URL
 * alone, so it stays host-only (and a `__Host-` cookie stays valid).
 */
export function setDetails(
	cookie: StoredCookie,
	value: string,
	expires: number | undefined,
): Electron.CookiesSetDetails {
	const domainCookie = cookie.hostKey.startsWith(".");
	const host = domainCookie ? cookie.hostKey.slice(1) : cookie.hostKey;
	const path = cookie.path.startsWith("/") ? cookie.path : "/";
	return {
		url: `${cookie.secure ? "https" : "http"}://${host}${path}`,
		name: cookie.name,
		value,
		path,
		secure: cookie.secure,
		httpOnly: cookie.httpOnly,
		sameSite: SAME_SITE[cookie.sameSite] ?? "unspecified",
		...(domainCookie ? { domain: cookie.hostKey } : {}),
		...(expires === undefined ? {} : { expirationDate: expires }),
	};
}

const count = (n: number) => n.toLocaleString("en-US");

/** The one notice an import ends with. */
export function resultNotice(
	source: string,
	tally: ImportTally,
	keyringProblem: string | undefined,
): ImportNotice {
	const { undecrypted } = tally;
	const failedToDecrypt =
		undecrypted["no-key"] +
		undecrypted["wrong-key"] +
		undecrypted["unknown-format"];
	const skipped = [
		tally.expired > 0 ? `期限切れの ${count(tally.expired)} 件` : undefined,
		tally.partitioned > 0
			? `サイトごとに分けて保存された（Partitioned）${count(tally.partitioned)} 件`
			: undefined,
	].filter((part) => part !== undefined);
	const notes = [
		FULL_MODE_NOTE,
		skipped.length > 0
			? `${skipped.join("と")}は取り込んでいません。`
			: undefined,
	];
	const summary = `${source} から ${count(tally.sites)} サイトの Cookie ${count(tally.imported)} 件を取り込みました。`;
	if (failedToDecrypt === 0 && tally.refused === 0) {
		return {
			level: "info",
			summary,
			detail: notes.filter((note) => note !== undefined).join("\n"),
		};
	}
	const problems = [
		failedToDecrypt > 0
			? `${count(failedToDecrypt)} 件は復号できませんでした${
					undecrypted["unknown-format"] > 0
						? `（うち ${count(undecrypted["unknown-format"])} 件は対応していない暗号化形式）`
						: ""
				}。${keyringProblem === undefined ? "" : `鍵リングの鍵を取得できなかったためです: ${keyringProblem}`}`
			: undefined,
		tally.refused > 0
			? `${count(tally.refused)} 件は DevHub のブラウザが受け付けませんでした。`
			: undefined,
	];
	return {
		level: "error",
		summary: `${summary}一部は取り込めませんでした。`,
		detail: [...problems, ...notes]
			.filter((note) => note !== undefined)
			.join("\n"),
		...(tally.refusal === undefined ? {} : { technical: tally.refusal }),
	};
}
