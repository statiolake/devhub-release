/**
 * Importing cookies and saved passwords from the person's Chrome or Edge
 * into DevHub (`docs/browser.md`, "Importing cookies and passwords from
 * Chrome or Edge"; `docs/secrets.md`, "Importing from Chrome or Edge"):
 * the one command `import_from_browser`, the person's only — the
 * command line offers it, the `devhub` CLI refuses it, and nothing runs it
 * on its own.
 *
 * 1. The person picks a profile of Chrome or Edge.
 * 2. Its cookie store and its password stores (`Login Data`, `Login Data
 *    For Account`) are read from copies deleted at once
 *    (`chromiumStore.ts`); the values stay encrypted.
 * 3. The person picks, on one sheet of one row per site with a box for
 *    each kind (`model/cookieSites.ts`), which sites' cookies and which
 *    sites' passwords to bring in: banking, mail and sign-in sites start
 *    with neither. Only the site names and counts reach the window.
 * 4. The key is fetched (`cookieKeys.ts`; on macOS, macOS asks the person
 *    first), and the chosen values are decrypted here in main. Each cookie
 *    is set in the kept profile (`persist:devhub-browser`); each password
 *    becomes a DevHub login entry in `devhub://web`
 *    (`secrets/loginImport.ts`) — the decrypted value goes nowhere else. A
 *    kind chosen for no site is not touched.
 * 5. What came in, what did not and why, is said in one notice, each kind
 *    apart, with what Agents may do with it, and the `[credentials]
 *    sources` line to add when `devhub://web` is not listed.
 */

import {
	type CookieSiteRow,
	cookieSiteRows,
	FULL_MODE_NOTE,
	type ImportChoice,
	IMPORTED_LOGINS_NAMESPACE,
	PASSWORD_NOTE,
	siteOf,
} from "../../model/cookieSites.js";
import {
	type ImportedLogin,
	importHint,
	type LoginImportTally,
} from "../secrets/loginImport.js";
import { parseOrigin, unlistedSourceWords } from "../secrets/logins.js";
import {
	type ChromiumProfile,
	type CookieStore,
	type ImportPlatform,
	type StoredCookie,
	type StoredLogin,
} from "./chromiumStore.js";
import {
	decryptCookieValue,
	decryptPasswordValue,
	type DecryptFailure,
} from "./cookieCrypto.js";
import { KeyUnavailable, type ObtainedKeys } from "./cookieKeys.js";

/** What the person is told, as a notice. */
export interface ImportNotice {
	readonly level: "info" | "error";
	readonly summary: string;
	readonly detail?: string;
	/** The program's own words: never a value or a key. */
	readonly technical?: string;
}

/** What the site sheet shows. */
export interface ImportSheet {
	/** The browser and profile read: `Microsoft Edge（仕事）`. */
	readonly source: string;
	readonly rows: readonly CookieSiteRow[];
	/** What the operating system will ask before the values can be read. */
	readonly keyNote: string;
}

export interface CookieImportPorts {
	readonly platform: ImportPlatform;
	profiles(): Promise<readonly ChromiumProfile[]>;
	/** The profile chosen, or undefined when the person cancelled. */
	chooseProfile(
		profiles: readonly ChromiumProfile[],
	): Promise<ChromiumProfile | undefined>;
	readStore(file: string): Promise<CookieStore>;
	readLogins(file: string): Promise<readonly StoredLogin[]>;
	/** The sites chosen for each kind, or undefined when the person cancelled. */
	chooseSites(sheet: ImportSheet): Promise<ImportChoice | undefined>;
	keys(profile: ChromiumProfile): Promise<ObtainedKeys>;
	setCookie(details: Electron.CookiesSetDetails): Promise<void>;
	flush(): Promise<void>;
	/** The passwords as DevHub login entries of `namespace` (`saveImportedLogins`). */
	saveLogins(
		namespace: string,
		logins: readonly ImportedLogin[],
		hint: string,
	): Promise<LoginImportTally>;
	/** `[credentials] sources`, as the settings have them now. */
	credentialSources(): readonly string[];
	nowSeconds(): number;
	say(notice: ImportNotice): void;
}

/** Whose words a store's profile is called by: `Google Chrome（仕事）`. */
export function sourceLabel(profile: ChromiumProfile): string {
	return `${profile.browser.label}（${profile.name}）`;
}

/** What the person is asked before the key is read, said on the sheet. */
export function keyNote(
	profile: ChromiumProfile,
	platform: ImportPlatform,
): string {
	return platform === "darwin"
		? `取り込むとき、macOS がキーチェーンの「${profile.browser.macKeyName} Safe Storage」を使ってよいか尋ねます (DevHub はこの鍵を /usr/bin/security で読むので、尋ねる画面には security と出て、ログインのパスワードを求められることがあります)。${profile.browser.label} が Cookie とパスワードを暗号化している鍵なので、許可してください。拒否すると何も取り込みません。`
		: `取り込むとき、鍵リング (GNOME Keyring や KWallet) が「${profile.browser.linuxKeyName} Safe Storage」を読む許可やロックの解除を尋ねることがあります。`;
}

/** A saved password that can become a login entry, still encrypted. */
interface Candidate {
	readonly origin: string;
	readonly site: string;
	readonly user: string;
	readonly encrypted: Uint8Array;
}

/** Saved passwords left out before the sheet, counted by why. */
interface LoginsLeftOut {
	/** For an app (`android://`) or a federated sign-in: no web origin to fill on. */
	readonly notWeb: number;
	/** No user id: DevHub's entries are chosen by one. */
	readonly noUser: number;
	/** No password stored (a federated sign-in). */
	readonly noPassword: number;
}

/**
 * The saved passwords that can become entries, each origin and user id
 * once (the profile's store first, then the account's), and what was left
 * out.
 */
export function loginCandidates(stores: readonly (readonly StoredLogin[])[]): {
	readonly candidates: readonly Candidate[];
	readonly leftOut: LoginsLeftOut;
} {
	const seen = new Set<string>();
	const candidates: Candidate[] = [];
	let notWeb = 0;
	let noUser = 0;
	let noPassword = 0;
	for (const login of stores.flat()) {
		const parsed = /^https?:\/\//iu.test(login.signonRealm)
			? parseOrigin(login.signonRealm)
			: undefined;
		if (parsed === undefined || "problem" in parsed) {
			notWeb += 1;
			continue;
		}
		if (login.username.trim() === "") {
			noUser += 1;
			continue;
		}
		if (login.encrypted.length === 0) {
			noPassword += 1;
			continue;
		}
		const key = `${parsed.origin}\n${login.username}`;
		if (seen.has(key)) continue;
		seen.add(key);
		candidates.push({
			origin: parsed.origin,
			site: siteOf(new URL(parsed.origin).hostname),
			user: login.username,
			encrypted: login.encrypted,
		});
	}
	return { candidates, leftOut: { notWeb, noUser, noPassword } };
}

export async function importFromBrowser(
	ports: CookieImportPorts,
): Promise<void> {
	let profile: ChromiumProfile | undefined;
	// What was to come in, for what a failure says: both until the person has chosen.
	let what = kindsWords(true, true);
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
		const store: CookieStore =
			profile.cookies === undefined
				? { metaVersion: 0, cookies: [] }
				: await ports.readStore(profile.cookies);
		doing =
			"パスワードのデータベース (Login Data) を読めませんでした。ブラウザを終了してから、もう一度実行してください。";
		const stores: (readonly StoredLogin[])[] = [];
		for (const file of profile.logins)
			stores.push(await ports.readLogins(file));
		const { candidates, leftOut } = loginCandidates(stores);
		doing = "取り込むサイトの選択を表示できませんでした。";
		const choice = await ports.chooseSites({
			source,
			rows: cookieSiteRows(
				store.cookies.map((cookie) => cookie.hostKey),
				candidates.map((candidate) => new URL(candidate.origin).hostname),
			),
			keyNote: keyNote(profile, ports.platform),
		});
		if (choice === undefined) return;
		const cookieSites = new Set(choice.cookies);
		const passwordSites = new Set(choice.passwords);
		if (cookieSites.size === 0 && passwordSites.size === 0) return;
		what = kindsWords(cookieSites.size > 0, passwordSites.size > 0);
		doing = "暗号化の鍵を取得できませんでした。";
		const keys = await ports.keys(profile);
		let cookies: ImportTally | undefined;
		if (cookieSites.size > 0) {
			doing = "DevHub のブラウザに Cookie を保存できませんでした。";
			cookies = await setChosen(
				ports,
				store,
				keys,
				store.cookies.filter((cookie) =>
					cookieSites.has(siteOf(cookie.hostKey)),
				),
			);
			await ports.flush();
		}
		let passwords: PasswordTally | undefined;
		if (passwordSites.size > 0) {
			doing = "パスワードを DevHub のログイン情報に保存できませんでした。";
			const saved = await saveChosen(
				ports,
				keys,
				candidates.filter((candidate) => passwordSites.has(candidate.site)),
				source,
			);
			passwords = { ...saved, leftOut };
		}
		ports.say(
			resultNotice(
				source,
				cookies,
				passwords,
				keys.keyringProblem,
				ports.credentialSources(),
			),
		);
	} catch (error) {
		const from = profile === undefined ? "" : `${sourceLabel(profile)} の `;
		ports.say(
			error instanceof KeyUnavailable
				? {
						level: "error",
						summary: `${from}${what}を取り込めませんでした。`,
						detail: error.message,
					}
				: {
						level: "error",
						summary: `${from}${what}を取り込めませんでした。`,
						detail: doing,
						technical: error instanceof Error ? error.message : String(error),
					},
		);
	}
}

/** The kinds an import brings in, in words: `Cookie とパスワード`. */
function kindsWords(cookies: boolean, passwords: boolean): string {
	return [cookies ? "Cookie " : undefined, passwords ? "パスワード" : undefined]
		.filter((word) => word !== undefined)
		.join("と");
}

/** How an import's cookies went, counted. */
export interface ImportTally {
	readonly imported: number;
	/** The sites of the cookies set. */
	readonly sites: ReadonlySet<string>;
	readonly expired: number;
	readonly partitioned: number;
	readonly undecrypted: Readonly<Record<DecryptFailure, number>>;
	/** Cookies the profile refused, with the first refusal's words. */
	readonly refused: number;
	readonly refusal?: string;
}

/** How an import's saved passwords went, counted. */
export interface PasswordTally extends LoginImportTally {
	/** The sites of the passwords saved. */
	readonly sites: ReadonlySet<string>;
	readonly undecrypted: Readonly<Record<DecryptFailure, number>>;
	readonly leftOut: LoginsLeftOut;
}

const noFailures = (): Record<DecryptFailure, number> => ({
	"no-key": 0,
	"wrong-key": 0,
	"unknown-format": 0,
});

async function saveChosen(
	ports: CookieImportPorts,
	{ keys }: ObtainedKeys,
	candidates: readonly Candidate[],
	source: string,
): Promise<Omit<PasswordTally, "leftOut">> {
	const undecrypted = noFailures();
	const opened: ImportedLogin[] = [];
	const sites = new Set<string>();
	for (const candidate of candidates) {
		const value = decryptPasswordValue(candidate.encrypted, keys);
		if (!value.ok) {
			undecrypted[value.failure] += 1;
			continue;
		}
		opened.push({
			origin: candidate.origin,
			user: candidate.user,
			password: value.value,
		});
		sites.add(candidate.site);
	}
	const saved =
		opened.length === 0
			? { added: 0, replaced: 0, failed: 0 }
			: await ports.saveLogins(
					IMPORTED_LOGINS_NAMESPACE,
					opened,
					importHint(source),
				);
	return { ...saved, sites, undecrypted };
}

async function setChosen(
	ports: CookieImportPorts,
	store: CookieStore,
	{ keys }: ObtainedKeys,
	cookies: readonly StoredCookie[],
): Promise<ImportTally> {
	const now = ports.nowSeconds();
	const undecrypted = noFailures();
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
		sites,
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

const failedOf = (undecrypted: Readonly<Record<DecryptFailure, number>>) =>
	undecrypted["no-key"] +
	undecrypted["wrong-key"] +
	undecrypted["unknown-format"];

/** "N 件は復号できませんでした", with the unknown formats and the keyring's reason. */
function undecryptedWords(
	what: string,
	undecrypted: Readonly<Record<DecryptFailure, number>>,
	keyringProblem: string | undefined,
): string | undefined {
	const failed = failedOf(undecrypted);
	if (failed === 0) return undefined;
	return `${what} ${count(failed)} 件は復号できませんでした${
		undecrypted["unknown-format"] > 0
			? `（うち ${count(undecrypted["unknown-format"])} 件は対応していない暗号化形式）`
			: ""
	}。${keyringProblem === undefined ? "" : `鍵リングの鍵を取得できなかったためです: ${keyringProblem}`}`;
}

/**
 * The one notice an import ends with: never a value. Each kind is said
 * apart, and only a kind the person chose for some site (`undefined` is a
 * kind chosen for none).
 */
export function resultNotice(
	source: string,
	cookies: ImportTally | undefined,
	passwords: PasswordTally | undefined,
	keyringProblem: string | undefined,
	sources: readonly string[],
): ImportNotice {
	const savedPasswords =
		passwords === undefined ? 0 : passwords.added + passwords.replaced;
	const brought = [
		cookies === undefined
			? undefined
			: // Spaced from から as a Latin word is.
				` Cookie ${count(cookies.imported)} 件（${count(cookies.sites.size)} サイト）`,
		passwords === undefined
			? undefined
			: `パスワード ${count(savedPasswords)} 件（${count(passwords.sites.size)} サイト）`,
	].filter((part) => part !== undefined);
	const summary = `${source} から${brought.join("と")}を取り込みました。`;
	const namespace = `devhub://${IMPORTED_LOGINS_NAMESPACE}`;
	const skippedCookies =
		cookies === undefined
			? []
			: [
					cookies.expired > 0
						? `期限切れの ${count(cookies.expired)} 件`
						: undefined,
					cookies.partitioned > 0
						? `サイトごとに分けて保存された（Partitioned）${count(cookies.partitioned)} 件`
						: undefined,
				].filter((part) => part !== undefined);
	const leftOut = passwords?.leftOut;
	const skippedPasswords =
		leftOut === undefined
			? []
			: [
					leftOut.notWeb > 0
						? `アプリ用やフェデレーションなどウェブのオリジンのない ${count(leftOut.notWeb)} 件`
						: undefined,
					leftOut.noUser > 0
						? `ユーザー ID のない ${count(leftOut.noUser)} 件`
						: undefined,
					leftOut.noPassword > 0
						? `パスワードの保存されていない ${count(leftOut.noPassword)} 件`
						: undefined,
				].filter((part) => part !== undefined);
	const unlisted = unlistedSourceWords(namespace, sources);
	const notes = [
		passwords !== undefined && savedPasswords > 0
			? `パスワードは ${namespace} に保存しました（新しく ${count(passwords.added)} 件、前からあったものを更新 ${count(passwords.replaced)} 件）。一覧は devhub --tell secrets logins list で見られます。`
			: undefined,
		savedPasswords > 0 && unlisted !== "" ? unlisted : undefined,
		cookies !== undefined && cookies.imported > 0 ? FULL_MODE_NOTE : undefined,
		savedPasswords > 0 ? PASSWORD_NOTE : undefined,
		skippedCookies.length > 0
			? `Cookie のうち${skippedCookies.join("と")}は取り込んでいません。`
			: undefined,
		skippedPasswords.length > 0
			? `保存されたパスワードのうち${skippedPasswords.join("、")}は取り込んでいません。`
			: undefined,
	];
	const problems = [
		cookies === undefined
			? undefined
			: undecryptedWords("Cookie", cookies.undecrypted, keyringProblem),
		cookies !== undefined && cookies.refused > 0
			? `Cookie ${count(cookies.refused)} 件は DevHub のブラウザが受け付けませんでした。`
			: undefined,
		passwords === undefined
			? undefined
			: undecryptedWords("パスワード", passwords.undecrypted, keyringProblem),
		passwords !== undefined && passwords.failed > 0
			? `パスワード ${count(passwords.failed)} 件は DevHub のログイン情報に保存できませんでした。`
			: undefined,
	].filter((problem) => problem !== undefined);
	const technical = [cookies?.refusal, passwords?.failure].filter(
		(words) => words !== undefined,
	);
	const join = (lines: readonly (string | undefined)[]) =>
		lines.filter((line) => line !== undefined).join("\n");
	if (problems.length === 0) {
		return { level: "info", summary, detail: join(notes) };
	}
	return {
		level: "error",
		summary: `${summary}一部は取り込めませんでした。`,
		detail: join([...problems, ...notes]),
		...(technical.length === 0 ? {} : { technical: technical.join("\n") }),
	};
}
