/**
 * DevHub's own login entries, and the one matcher of a login to a page
 * (`docs/secrets.md`, "Logins in the browser").
 *
 * An entry is the password in DevHub's store, under its reference
 * (`devhub://<namespace>/<name>`, `model/secretRef.ts`), and a record in
 * `<state>/logins.json` (0600): that reference, the origins it is for, the
 * **user id**, and free **hints** (`"admin test user"`). The record holds
 * nothing secret: an Agent reads the user id and the hints to choose among
 * the test ids of one site (`browser logins`), and never the password.
 * The Settings page (`secretDesk.ts`) and `devhub --tell secrets logins
 * add|edit|remove|list` are the person's.
 *
 * **Matching** is by the page's top frame's origin. Exact origin first, then
 * the registrable domain (eTLD+1, by the Public Suffix List with its private
 * part, as a password manager matches: `app.example.com` and
 * `example.com` match, `alice.github.io` and `bob.github.io` do not). A login
 * is never filled on an origin no item names that way. An `http:` page never
 * gets an `https:` item: it is said (`insecure`), never filled. An SSH
 * login's origin is `ssh://<host>` (`model/sshLogin.ts`), matched by the exact host
 * only.
 */

import { SETTINGS_FILE_NAME } from "../../model/workspaceSettings.js";
import { sha256Hex } from "../../model/sha256.js";
import type { Login } from "../../model/login.js";
import { isWebAddress } from "../../model/outsideLinks.js";
import { siteOf } from "../../model/site.js";
import { meantForSsh, sshLoginHost, sshOrigin } from "../../model/sshLogin.js";
import type { FileSaid } from "../storage/fileSaid.js";

import {
	devhubRef,
	namedStoredRef,
	nameWords,
	SECRETS_PAGE,
	type DevhubRef,
	namespaceOf,
	withRefUri,
} from "../../model/secretRef.js";
import { storeSecret, type SecretStore } from "./secretStore.js";
import { SecretRecords, FILE_LEFT_ALONE } from "./secretRecords.js";
import type { SecretValue } from "./secretValue.js";
import { Refusal } from "../../model/refusal.js";
import { oneAtATime } from "../../model/inTurn.js";
import { listed } from "../../model/cutText.js";

/** One entry of DevHub's own: nothing in it is secret. */
export interface LoginRecord extends Login {
	/** Where its password is: `devhub://<namespace>/<name>`. */
	readonly ref: DevhubRef;
}

/** Whether `login` is the one of `user` on exactly `origin`. */
export function isLoginOf(
	login: Login,
	{ user, origin }: { readonly user: string; readonly origin: string },
): boolean {
	return login.user === user && login.origins.includes(origin);
}

/** An entry as it is given to be kept, its reference still text (`checkRecord`). */
export type LoginEntry = Login & { readonly ref: string };

/** An origin as written, or why it is not one. */
export function parseLoginOrigin(
	text: string,
): { readonly origin: string } | { readonly problem: string } {
	if (meantForSsh(text)) {
		const host = sshLoginHost(text);
		return host === undefined
			? {
					problem: `${JSON.stringify(text)} は SSH のオリジンではありません。ssh://build.example.com のように、ssh:// とホスト名 (ssh がパスワードを聞くときに見せる名前) だけで書いてください (ユーザーは --user、ポートは書かない)。`,
				}
			: { origin: sshOrigin(host) };
	}
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		return {
			problem: `${JSON.stringify(text)} はオリジンではありません。https://console.example.test のように、スキームとホスト (と要るならポート) で書いてください。`,
		};
	}
	if (!isWebAddress(url))
		return {
			problem: `${JSON.stringify(text)} は http(s) のオリジンでも ssh://<ホスト> でもありません。ログイン情報を使うのは http と https のページと、SSH のパスワードだけです。`,
		};
	if (url.username !== "" || url.password !== "")
		return {
			problem: `${JSON.stringify(text)} にはユーザー名かパスワードが入っています。オリジンはスキームとホストとポートだけで書いてください。`,
		};
	return { origin: url.origin };
}

/** How an item's origin meets a page's URL. */
export type OriginMatch =
	/** The page's origin is the item's. */
	| "exact"
	/** Another origin of the same registrable domain, on a scheme the item allows. */
	| "domain"
	/** The same site, but an `http:` page for an `https:` item: never filled. */
	| "insecure";

/** Whether, and how, the item for `itemOrigin` is a login of the page at `pageUrl`. */
export function matchOrigin(
	itemOrigin: string,
	pageUrl: string,
): OriginMatch | undefined {
	// An SSH host is matched by its exact name only: a sibling of the same
	// domain is another machine, and DevHub's own connections use a match
	// without asking.
	if (meantForSsh(pageUrl) || meantForSsh(itemOrigin)) {
		const page = sshLoginHost(pageUrl);
		return page !== undefined && page === sshLoginHost(itemOrigin)
			? "exact"
			: undefined;
	}
	let page: URL;
	let item: URL;
	try {
		page = new URL(pageUrl);
		item = new URL(itemOrigin);
	} catch {
		return undefined;
	}
	if (!isWebAddress(page)) return undefined;
	if (page.origin === item.origin) return "exact";
	if (siteOf(page.hostname) !== siteOf(item.hostname)) return undefined;
	if (item.protocol === "https:" && page.protocol === "http:")
		return "insecure";
	// An exact host on another port is another site: only the origin names it.
	if (page.hostname === item.hostname) return undefined;
	return "domain";
}

/** A login of a page's site, by which of its origins, and whether that is the page's own. */
export interface LoginMatch<T> {
	readonly item: T;
	readonly origin: string;
	readonly exact: boolean;
}

/**
 * The records that are logins of the page at `pageUrl`: exact origins
 * first, then the registrable domain's, in the book's order; and those of
 * the same site refused for an `http:` page.
 */
export function matchLogins<T extends { readonly origins: readonly string[] }>(
	items: readonly T[],
	pageUrl: string,
): {
	readonly matches: readonly LoginMatch<T>[];
	readonly insecure: readonly T[];
} {
	const exact: LoginMatch<T>[] = [];
	const domain: LoginMatch<T>[] = [];
	const insecure: T[] = [];
	for (const item of items) {
		const found = item.origins
			.map((origin) => ({ origin, match: matchOrigin(origin, pageUrl) }))
			.filter((one) => one.match !== undefined);
		const best =
			found.find((one) => one.match === "exact") ??
			found.find((one) => one.match === "domain");
		if (best !== undefined)
			(best.match === "exact" ? exact : domain).push({
				item,
				origin: best.origin,
				exact: best.match === "exact",
			});
		else if (found.length > 0) insecure.push(item);
	}
	return { matches: [...exact, ...domain], insecure };
}

/** A change of one entry (`secrets logins edit`): what is given replaces what was. */
export type LoginChange = Partial<Login>;

/** `<state>/logins.json`: DevHub's login records (`secretRecords.ts`). */
export class LoginBook extends SecretRecords<LoginRecord> {
	/**
	 * An entry is two writes, its record and its password, so what changes one
	 * is over before the next begins: else the record of one and the password
	 * of another are left, or one taken back takes the other's record.
	 */
	readonly inTurn = oneAtATime();

	constructor(path: string, onUnread?: (said: FileSaid) => void) {
		super(
			path,
			{
				under: "logins",
				decode: (fields) => ({
					ref: fields.devhubRef("ref"),
					origins: fields.texts("origins"),
					user: fields.text("user"),
					hints: fields.texts("hints"),
				}),
				unread: `これは、DevHub に登録したログイン情報がどのサイトのどのユーザーのものかの記録です。${FILE_LEFT_ALONE}読めるようになるまで、登録したログイン情報は使えず、追加も変更も削除もできません。パスワードは保存先に残っています。`,
				anew: `${SECRETS_PAGE}でログインを登録し直してください。`,
				encode: withRefUri,
			},
			onUnread,
		);
	}

	/** The record whose password is at `uri`. */
	find(uri: string): LoginRecord | undefined {
		return this.list().find((one) => one.ref.uri === uri);
	}

	/** Add a record; refused when its reference already has one. The record as written. */
	add(entry: LoginEntry): LoginRecord {
		const checked = checkRecord(entry);
		this.change((all) => {
			if (all.some((one) => one.ref.uri === checked.ref.uri))
				throw new Refusal(
					`${entry.ref} のログイン情報はもうあります。変えるなら \`devhub --tell secrets logins edit ${entry.ref} …\` を使ってください。`,
				);
			return [...all, checked];
		});
		return checked;
	}

	/** Change a record; refused when there is none. The record as it is now. */
	edit(uri: string, change: LoginChange): LoginRecord {
		const there = this.find(uri);
		if (there === undefined)
			throw new Refusal(
				`${uri} のログイン情報はありません。\`devhub --tell secrets logins list\` で一覧を見てください。`,
			);
		const changed = checkRecord({ ...there, ...change, ref: uri });
		this.change((all) =>
			all.map((one) => (one.ref.uri === uri ? changed : one)),
		);
		return changed;
	}

	/** Remove a record: whether there was one. */
	remove(uri: string): boolean {
		if (this.find(uri) === undefined) return false;
		this.change((all) => all.filter((one) => one.ref.uri !== uri));
		return true;
	}
}

/** A record's reference, origins and user id checked; its origins normalized. */
export function checkRecord(record: LoginEntry): LoginRecord {
	const ref = namedStoredRef(record.ref);
	if (record.origins.length === 0)
		throw new Refusal(
			`${record.ref} にオリジンがありません。--origin https://console.example.test のように 1 つ以上付けてください。`,
		);
	const origins = record.origins.map((text) => {
		const parsed = parseLoginOrigin(text);
		if ("problem" in parsed) throw new Refusal(parsed.problem);
		return parsed.origin;
	});
	if (record.user.trim() === "")
		throw new Refusal(
			`${record.ref} のユーザー ID が空です。--user alice@example.test のように付けてください。`,
		);
	return {
		ref,
		origins: [...new Set(origins)],
		user: record.user,
		hints: record.hints.filter((hint) => hint.trim() !== ""),
	};
}

/**
 * A new entry: its record, then its password in the store at its
 * reference; the record is taken back when the password could not be
 * stored, so there is never a record whose password is not there. The one
 * way an entry is added (`secrets logins add`, the import from Chrome or
 * Edge).
 */
export function addLogin(
	book: LoginBook,
	store: Pick<SecretStore, "set">,
	entry: LoginEntry,
	password: SecretValue,
): Promise<LoginRecord> {
	return book.inTurn(() => added(book, store, entry, password));
}

/** `addLogin`, within its turn. */
async function added(
	book: LoginBook,
	store: Pick<SecretStore, "set">,
	entry: LoginEntry,
	password: SecretValue,
): Promise<LoginRecord> {
	const record = book.add(entry);
	try {
		await storeSecret(store, book, record.ref, password);
	} catch (failure: unknown) {
		book.remove(record.ref.uri);
		throw failure;
	}
	return record;
}

/**
 * An entry changed: what is given of its record, and its password when one is
 * (`secrets logins edit`). The record is put back as it was when the password
 * could not be stored: an entry is changed whole or not at all.
 */
export function editLogin(
	book: LoginBook,
	store: Pick<SecretStore, "set">,
	ref: DevhubRef,
	change: LoginChange,
	password: SecretValue | undefined,
): Promise<LoginRecord> {
	return book.inTurn(async () => {
		const before = book.find(ref.uri);
		const edited = book.edit(ref.uri, change);
		if (password === undefined || before === undefined) return edited;
		try {
			await storeSecret(store, book, ref, password);
		} catch (failure: unknown) {
			book.edit(ref.uri, before);
			throw failure;
		}
		return edited;
	});
}

/**
 * Take an entry away: its password, then its record, which stays when the
 * password could not be taken away. Whether there was either.
 */
export function removeLogin(
	book: LoginBook,
	store: Pick<SecretStore, "delete">,
	ref: DevhubRef,
): Promise<{ readonly removed: boolean; readonly deleted: boolean }> {
	return book.inTurn(async () => {
		// Read first: nothing is taken away while the record cannot be written.
		book.list();
		const deleted = await store.delete(ref);
		return { removed: book.remove(ref.uri), deleted };
	});
}

/**
 * Keep a password the person typed for `user` at `origin` (an ssh
 * password prompt's, `ssh/sshSecrets.ts`) as an entry of `namespace`. One
 * entry per origin and user, named by them: typing again replaces its
 * password, so a mistyped one is not left beside the right one. The
 * entry's reference.
 */
export function keepTypedLogin(
	book: LoginBook,
	store: Pick<SecretStore, "set">,
	namespace: string,
	origin: string,
	user: string,
	password: SecretValue,
): Promise<string> {
	const ref = devhubRef(namespace, typedLoginName(origin, user));
	const entry = { ref: ref.uri, origins: [origin], user, hints: [] };
	return book.inTurn(async () => {
		if (book.find(ref.uri) !== undefined)
			await storeSecret(store, book, ref, password);
		else await added(book, store, entry, password);
		return ref.uri;
	});
}

/**
 * The namespace of DevHub's store a login typed in DevHub is kept in: the
 * first `devhub://` source of `[credentials] sources`, where it is looked
 * for next. Undefined: DevHub's own logins are looked for nowhere.
 */
export function keptLoginNamespace(
	sources: readonly string[],
): string | undefined {
	return sources.map(namespaceOf).find((one) => one !== undefined);
}

/**
 * The name of the entry a typed password is kept under: the origin and
 * the user as far as a name can say them, and a digest of both, so two
 * that read alike are two entries.
 */
export function typedLoginName(origin: string, user: string): string {
	const said = nameWords(`${origin.replace(/^[a-z]+:\/\//u, "")}-${user}`, 40);
	const digest = sha256Hex(`${origin}\n${user}`, 8);
	return `typed-${said}-${digest}`;
}

/**
 * What is said after an entry is written in a namespace `[credentials]
 * sources` does not list: that no Agent will find it, and the exact line to
 * add. Empty when it is listed.
 */
export function unlistedSourceWords(
	source: string,
	sources: readonly string[],
): string {
	return sources.includes(source)
		? ""
		: `ただし ${source} は [credentials] sources (${listed(sources)}) にないため、エージェントの fill-login の候補にはなりません。使うなら ${SETTINGS_FILE_NAME} の [credentials] sources に "${source}" を加えてください。`;
}
