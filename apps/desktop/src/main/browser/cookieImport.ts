/**
 * Importing cookies and saved passwords from the person's Chrome or Edge
 * into DevHub (`docs/browser.md`, "Importing cookies and passwords from
 * Chrome or Edge"; `docs/secrets.md`, "Importing from Chrome or Edge"):
 * the one command `import_from_browser` (`model/commands.ts`), the
 * person's only: the `devhub` CLI refuses it, and nothing runs it on its
 * own.
 *
 * 1. The person picks a profile of Chrome or Edge, told there what the
 *    operating system will ask for its key.
 * 2. Its cookie store and its password stores (`Login Data`, `Login Data
 *    For Account`) are read from copies deleted at once
 *    (`chromiumStore.ts`); the values stay encrypted.
 * 3. The saved passwords DevHub has a login of are compared with DevHub's,
 *    here in main (`secrets/loginImport.ts`): one that is the same is not
 *    offered, and one that differs is offered as what it is, a replacement.
 *    While DevHub's logins cannot be read, no password is offered, and the
 *    sheet and the notice say why.
 * 4. The person picks, on one sheet of one row per site with a box for
 *    each kind (`model/cookieSites.ts`), which sites' cookies and which
 *    sites' passwords to bring in, and which passwords of DevHub's to
 *    replace: banking, mail and sign-in sites start with neither, and nothing
 *    starts replaced. The site names, the counts and the users of the logins
 *    to replace reach the window, and nothing of a value.
 * 5. The chosen values are decrypted here. Each cookie
 *    is set in the kept profile (`persist:devhub-browser`); each password
 *    becomes a DevHub login entry in `devhub://web`
 *    (`secrets/loginImport.ts`) — the decrypted value goes nowhere else. A
 *    kind chosen for no site is not touched.
 * 6. What came in, what was replaced, what did not come in and why, is said
 *    in one notice, each kind
 *    apart, with what Agents may do with it, and the `[credentials]
 *    sources` line to add when `devhub://web` is not listed.
 *
 * The key is fetched where a value is first decrypted (`cookieKeys.ts`; on
 * macOS, macOS asks the person first): to compare, else once the person has
 * chosen.
 */

import { SECURITY } from "../secrets/secretStore.js";
import { siteHost } from "../../model/browserAddress.js";
import { joined } from "../../model/japaneseSpacing.js";
import { grouped } from "../../model/amounts.js";
import { siteAt } from "./documentGuard.js";
import { saysMore } from "../../model/refusal.js";
import {
	cookiePath,
	cookieUrl,
	SAME_SITE,
	type SameSite,
} from "./cookieShapes.js";
import { LOGINS_NAMESPACE } from "../../model/configTables/credentials.js";
import {
	broughtWords,
	FULL_MODE_NOTE,
	type ImportChoice,
	PASSWORD_NOTE,
	type PasswordsKeptOut,
	IMPORT_KIND_LABELS,
} from "../../model/cookieSites.js";
import { cookieSiteRows } from "../../model/cookieSiteRows.js";
import { isWebUrl } from "../../model/outsideLinks.js";
import { siteOf } from "../../model/site.js";
import { failureText, technicalOf } from "../../model/failure.js";
import { bothRead, type Reason, Refusal } from "../../model/refusal.js";
import {
	type ImportedLogin,
	importHint,
	type LoginImportTally,
	type LoginName,
	type LoginPlan,
	type LoginStanding,
} from "../secrets/loginImport.js";
import { parseLoginOrigin, unlistedSourceWords } from "../secrets/logins.js";
import { SecretValue } from "../secrets/secretValue.js";
import {
	type ChromiumProfile,
	type CookieStore,
	type ImportPlatform,
	type ProfilesFound,
	type StoredCookie,
	type StoredLogin,
	safeStorageOf,
	CHROMIUM_BROWSERS,
} from "./chromiumStore.js";
import {
	decryptCookieValue,
	decryptPasswordValue,
	type DecryptFailure,
} from "./cookieCrypto.js";
import type { ObtainedKeys } from "./cookieKeys.js";
import { because, type Wording } from "../../model/notice.js";
import { devhubSource } from "../../model/secretRef.js";
import type { ModalShows } from "../../ipc/modals.js";

/** What became of passwords that were not kept, after what they are. */
const NOT_KEPT = "DevHub のログイン情報に保存できませんでした。";

const QUIT_THE_BROWSER = "ブラウザを終了してから、もう一度実行してください。";

/** What the site sheet shows. */
export type ImportSheet = Omit<ModalShows<"cookie-import">, "importId">;

export interface CookieImportPorts {
	readonly platform: ImportPlatform;
	profiles(): Promise<ProfilesFound>;
	/**
	 * The profile chosen, or undefined when the person cancelled. `keyNote`:
	 * what the operating system will ask before a value is read.
	 */
	chooseProfile(
		profiles: readonly ChromiumProfile[],
		keyNote: string,
	): Promise<ChromiumProfile | undefined>;
	readStore(file: string): Promise<CookieStore>;
	readLogins(file: string): Promise<readonly StoredLogin[]>;
	/** What DevHub has in `namespace` of each saved password (`planLoginImport`). */
	planLogins<T extends LoginName>(
		namespace: string,
		logins: readonly T[],
		passwordOf: (login: T) => Promise<SecretValue | undefined>,
	): Promise<LoginPlan<T>>;
	/** What was chosen, or undefined when the person cancelled. */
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
	/** Tell the person; never a value or a key, in `technical` either. */
	say(notice: Wording): void;
}

/** Whose words a store's profile is called by: `Google Chrome（仕事）`. */
export function sourceLabel(profile: ChromiumProfile): string {
	return `${profile.browser.label}（${profile.name}）`;
}

/** What the person is asked before the key is read, said as they choose of `profiles`. */
export function keyNote(
	profiles: readonly ChromiumProfile[],
	platform: ImportPlatform,
): string {
	const keys = [
		...new Set(
			profiles.map(({ browser }) => `「${safeStorageOf(browser, platform)}」`),
		),
	].join("か");
	return platform === "darwin"
		? `このあと、macOS がキーチェーンの${keys}を使ってよいか尋ねます（DevHub はこの鍵を ${SECURITY} で読むので、尋ねる画面には security と出て、ログインのパスワードを求められることがあります）。ブラウザが Cookie とパスワードを暗号化している鍵なので、許可してください。拒否すると何も取り込みません。`
		: `このあと、鍵リング（GNOME Keyring や KWallet）が${keys}を読む許可やロックの解除を尋ねることがあります。`;
}

/** A saved password that can become a login entry, still encrypted. */
interface Candidate extends LoginName {
	readonly site: string;
	readonly encrypted: Uint8Array;
}

/** One the person chose, new or in place of DevHub's. */
type ChosenLogin = Candidate & Pick<ImportedLogin, "standing">;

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
		// A realm says what kind of sign-in it is (`android://` is an app's):
		// only the web's are read, its origin by `parseLoginOrigin`.
		const parsed = isWebUrl(login.signonRealm)
			? parseLoginOrigin(login.signonRealm)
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
			site: siteAt(parsed.origin),
			user: login.username,
			encrypted: login.encrypted,
		});
	}
	return { candidates, leftOut: { notWeb, noUser, noPassword } };
}

/** The browsers it reads, as the person knows them. */
const BROWSERS_READ = CHROMIUM_BROWSERS.map((one) => one.label);

export async function importFromBrowser(
	ports: CookieImportPorts,
): Promise<void> {
	let profile: ChromiumProfile | undefined;
	// What was to come in, for what a failure says: both until the person has chosen.
	let what = kindsWords(true, true);
	// What was being done, for what a failure says to do.
	let doing = `${BROWSERS_READ.join(" と ")} のプロファイルを探せませんでした。`;
	try {
		const { profiles, unread: unlisted } = await ports.profiles();
		if (profiles.length === 0) {
			if (unlisted[0] !== undefined) throw unlisted[0].failure;
			ports.say({
				level: "error",
				summary: `${BROWSERS_READ.join(" と ")} のプロファイルが見つかりませんでした。`,
				detail: `このマシンで ${BROWSERS_READ.join(" か ")} を一度起動してから、もう一度実行してください。`,
			});
			return;
		}
		const from = await ports.chooseProfile(
			profiles,
			[
				keyNote(profiles, ports.platform),
				...unlisted.map(
					({ browser, failure }) =>
						`${browser.label} のプロファイルは読めなかったため、ここにはありません: ${failureText(failure)}`,
				),
			].join("\n"),
		);
		if (from === undefined) return;
		profile = from;
		const source = sourceLabel(from);
		let obtained: Promise<ObtainedKeys> | undefined;
		const keys = () => (obtained ??= ports.keys(from));
		doing = `Cookie データベースを読めませんでした。${QUIT_THE_BROWSER}`;
		const store: CookieStore =
			profile.cookies === undefined
				? { metaVersion: 0, cookies: [] }
				: await ports.readStore(profile.cookies);
		doing = `パスワードのデータベース（Login Data）を読めませんでした。${QUIT_THE_BROWSER}`;
		const stores: (readonly StoredLogin[])[] = [];
		for (const file of profile.logins)
			stores.push(await ports.readLogins(file));
		const { candidates, leftOut } = loginCandidates(stores);
		doing = "保存されたパスワードを DevHub にあるものと比べられませんでした。";
		const { logins: planned, unread } = await ports.planLogins(
			LOGINS_NAMESPACE,
			candidates,
			async ({ encrypted }) => {
				const value = decryptPasswordValue(encrypted, (await keys()).keys);
				return value.ok && value.value !== ""
					? new SecretValue(value.value)
					: undefined;
			},
		);
		const hosts = (kind: LoginStanding["kind"]) =>
			planned
				.filter(({ standing }) => standing.kind === kind)
				.map(({ login }) => new URL(login.origin).hostname);
		const same = hosts("same").length;
		const sites = cookieSiteRows(
			store.cookies.map((cookie) => cookie.hostKey),
			hosts("new"),
			planned.flatMap(({ login, standing }) =>
				standing.kind === "differs"
					? [
							{
								ref: standing.ref,
								host: new URL(login.origin).hostname,
								user: login.user,
							},
						]
					: [],
			),
		);
		const keptOut =
			unread === undefined
				? undefined
				: { count: candidates.length, reason: bothRead(unread) };
		if (sites.length === 0 && keptOut !== undefined) {
			what = kindsWords(false, true);
			throw new Refusal(keptOut.reason.shown);
		}
		if (sites.length === 0) {
			ports.say({
				level: "info",
				summary: `${source} に新しく取り込むものはありません。`,
				...(same === 0 ? {} : { detail: sameWords(same) }),
			});
			return;
		}
		doing = "取り込むサイトの選択を表示できませんでした。";
		const choice = await ports.chooseSites({ source, sites, same, keptOut });
		if (choice === undefined) return;
		const cookieSites = new Set(choice.cookies);
		const passwordSites = new Set(choice.passwords);
		const toReplace = new Set(choice.replace);
		const passwordsChosen = passwordSites.size + toReplace.size > 0;
		if (cookieSites.size === 0 && !passwordsChosen) return;
		what = kindsWords(cookieSites.size > 0, passwordsChosen);
		doing = "暗号化の鍵を取得できませんでした。";
		const { keyringProblem } = await keys();
		let cookies: ImportTally | undefined;
		if (cookieSites.size > 0) {
			doing = "DevHub のブラウザに Cookie を保存できませんでした。";
			cookies = await setChosen(
				ports,
				store,
				await keys(),
				store.cookies.filter((cookie) =>
					cookieSites.has(siteOf(cookie.hostKey)),
				),
			);
			await ports.flush();
		}
		let passwords: PasswordTally | undefined;
		let notSaved: PasswordsKeptOut | undefined = keptOut;
		if (passwordsChosen) {
			doing = `パスワードを ${NOT_KEPT}`;
			const chosen: ChosenLogin[] = [];
			const kept: LoginName[] = [];
			for (const { login, standing } of planned) {
				if (standing.kind === "same") continue;
				if (standing.kind === "differs" && !toReplace.has(standing.ref))
					kept.push(login);
				else if (standing.kind === "differs" || passwordSites.has(login.site))
					chosen.push({ ...login, standing });
			}
			try {
				const saved = await saveChosen(ports, await keys(), chosen, source);
				passwords = { ...saved, leftOut, same, kept };
			} catch (error) {
				// None of them is in. The cookies are, when some were chosen.
				if (cookies === undefined) throw error;
				notSaved = { count: chosen.length, reason: whyNot(error, doing) };
			}
		}
		ports.say(
			resultNotice(
				source,
				cookies,
				passwords,
				notSaved,
				keyringProblem,
				ports.credentialSources(),
			),
		);
	} catch (error) {
		const from = profile === undefined ? "" : `${sourceLabel(profile)} の `;
		ports.say(
			because(`${from}${what}を取り込めませんでした。`, whyNot(error, doing)),
		);
	}
}

/**
 * Why something did not come in: a refusal's own words, else what was being
 * done, with the program's words apart.
 */
function whyNot(error: unknown, doing: string): Reason {
	return error instanceof Refusal
		? bothRead(error.shown)
		: {
				shown: doing,
				message: failureText(error),
			};
}

/** The kinds an import brings in, in words: `Cookie とパスワード`. */
function kindsWords(cookies: boolean, passwords: boolean): string {
	return [
		cookies ? `${IMPORT_KIND_LABELS.cookies} ` : undefined,
		passwords ? IMPORT_KIND_LABELS.passwords : undefined,
	]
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
	/** The ones that differ from DevHub's, which the person did not have replaced. */
	readonly kept: readonly LoginName[];
	/** How many DevHub had already, the same. */
	readonly same: number;
}

const noFailures = (): Record<DecryptFailure, number> => ({
	"no-key": 0,
	"wrong-key": 0,
	"unknown-format": 0,
});

async function saveChosen(
	ports: CookieImportPorts,
	{ keys }: ObtainedKeys,
	candidates: readonly ChosenLogin[],
	source: string,
): Promise<Omit<PasswordTally, "leftOut" | "kept" | "same">> {
	const undecrypted = noFailures();
	const opened: ImportedLogin[] = [];
	const empty: ChosenLogin[] = [];
	const sites = new Set<string>();
	for (const candidate of candidates) {
		const value = decryptPasswordValue(candidate.encrypted, keys);
		if (!value.ok) {
			undecrypted[value.failure] += 1;
			continue;
		}
		if (value.value === "") {
			empty.push(candidate);
			continue;
		}
		opened.push({
			origin: candidate.origin,
			user: candidate.user,
			password: new SecretValue(value.value),
			standing: candidate.standing,
		});
		sites.add(candidate.site);
	}
	const saved: LoginImportTally =
		opened.length === 0
			? { added: 0, replaced: [], failed: 0 }
			: await ports.saveLogins(LOGINS_NAMESPACE, opened, importHint(source));
	const [first] = empty;
	return {
		...saved,
		failed: saved.failed + empty.length,
		...(first === undefined || saved.failure !== undefined
			? {}
			: { failure: `${first.origin} ${first.user}: パスワードが空です` }),
		sites,
		undecrypted,
	};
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
			refusal ??= `${cookie.hostKey} ${cookie.name}: ${failureText(error)}`;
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

/** SameSite as Chromium's store numbers it; any other number names none. */
const STORED_SAME_SITE: readonly (SameSite | undefined)[] = [
	"None",
	"Lax",
	"Strict",
];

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
	const sameSite = STORED_SAME_SITE[cookie.sameSite];
	const path = cookiePath(cookie.path);
	return {
		url: cookieUrl(cookie.secure, cookie.hostKey, path),
		name: cookie.name,
		value,
		path,
		secure: cookie.secure,
		httpOnly: cookie.httpOnly,
		sameSite: sameSite === undefined ? "unspecified" : SAME_SITE[sameSite],
		...(domainCookie ? { domain: cookie.hostKey } : {}),
		...(expires === undefined ? {} : { expirationDate: expires }),
	};
}

/** The logins by name, for a sentence: `alice（console.example.test）`. */
const named = (logins: readonly LoginName[]) =>
	logins.map(({ origin, user }) => `${user}（${siteHost(origin)}）`).join("、");

const sameWords = (n: number) =>
	`保存されたパスワードのうち ${grouped(n)} 件は、DevHub にあるものと同じです。`;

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
	return `${what} ${grouped(failed)} 件は復号できませんでした${
		undecrypted["unknown-format"] > 0
			? `（うち ${grouped(undecrypted["unknown-format"])} 件は対応していない暗号化形式）`
			: ""
	}。${keyringProblem === undefined ? "" : `鍵リングの鍵を取得できなかったためです: ${keyringProblem}`}`;
}

/**
 * The one notice an import ends with: never a value. Each kind is said
 * apart, and only a kind the person chose for some site (`undefined` is a
 * kind chosen for none); and the passwords that were there and could not be
 * brought in (`notSaved`).
 */
export function resultNotice(
	source: string,
	cookies: ImportTally | undefined,
	passwords: PasswordTally | undefined,
	notSaved: PasswordsKeptOut | undefined,
	keyringProblem: string | undefined,
	sources: readonly string[],
): Wording {
	const savedPasswords =
		passwords === undefined ? 0 : passwords.added + passwords.replaced.length;
	const brought = [
		cookies === undefined
			? undefined
			: broughtWords("cookies", cookies.imported, cookies.sites.size),
		passwords === undefined
			? undefined
			: broughtWords("passwords", savedPasswords, passwords.sites.size),
	].filter((part) => part !== undefined);
	const summary = joined(
		`${source} から`,
		`${brought.join("と")}を取り込みました。`,
	);
	const namespace = devhubSource(LOGINS_NAMESPACE);
	const skippedCookies =
		cookies === undefined
			? []
			: [
					cookies.expired > 0
						? `期限切れの ${grouped(cookies.expired)} 件`
						: undefined,
					cookies.partitioned > 0
						? `サイトごとに分けて保存された（Partitioned）${grouped(cookies.partitioned)} 件`
						: undefined,
				].filter((part) => part !== undefined);
	const leftOut = passwords?.leftOut;
	const skippedPasswords =
		leftOut === undefined
			? []
			: [
					leftOut.notWeb > 0
						? `アプリ用やフェデレーションなど Web のオリジンのない ${grouped(leftOut.notWeb)} 件`
						: undefined,
					leftOut.noUser > 0
						? `ユーザー ID のない ${grouped(leftOut.noUser)} 件`
						: undefined,
					leftOut.noPassword > 0
						? `パスワードの保存されていない ${grouped(leftOut.noPassword)} 件`
						: undefined,
				].filter((part) => part !== undefined);
	const unlisted = unlistedSourceWords(namespace, sources);
	const notes = [
		passwords !== undefined && savedPasswords > 0
			? `パスワードは ${namespace} に保存しました（新しく ${grouped(passwords.added)} 件、置き換え ${grouped(passwords.replaced.length)} 件）。一覧は devhub --tell secrets logins list で見られます。`
			: undefined,
		passwords !== undefined && passwords.replaced.length > 0
			? `DevHub にあったパスワードを置き換えたもの: ${named(passwords.replaced)}`
			: undefined,
		passwords !== undefined && passwords.kept.length > 0
			? `ブラウザのものと違いますが、DevHub のパスワードをそのまま残したもの: ${named(passwords.kept)}`
			: undefined,
		passwords !== undefined && passwords.same > 0
			? sameWords(passwords.same)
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
		notSaved === undefined
			? undefined
			: `保存されたパスワード ${grouped(notSaved.count)} 件は取り込んでいません。${notSaved.reason.shown}`,
		cookies === undefined
			? undefined
			: undecryptedWords("Cookie", cookies.undecrypted, keyringProblem),
		cookies !== undefined && cookies.refused > 0
			? `Cookie ${grouped(cookies.refused)} 件は DevHub のブラウザが受け付けませんでした。`
			: undefined,
		passwords === undefined
			? undefined
			: undecryptedWords("パスワード", passwords.undecrypted, keyringProblem),
		passwords !== undefined && passwords.failed > 0
			? `パスワード ${grouped(passwords.failed)} 件は ${NOT_KEPT}`
			: undefined,
	].filter((problem) => problem !== undefined);
	const technical = [
		cookies?.refusal,
		passwords?.failure,
		notSaved && saysMore(notSaved.reason),
	].filter((words) => words !== undefined);
	const join = (lines: readonly (string | undefined)[]) =>
		lines.filter((line) => line !== undefined).join("\n");
	if (problems.length === 0) {
		return { level: "info", summary, detail: join(notes) };
	}
	return {
		level: "error",
		summary: `${summary}一部は取り込めませんでした。`,
		detail: join([...problems, ...notes]),
		...technicalOf(technical),
	};
}
