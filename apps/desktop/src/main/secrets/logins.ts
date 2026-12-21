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
 * `devhub --tell secrets logins add|edit|remove|list` is the person's.
 *
 * **Matching** is by the page's top frame's origin. Exact origin first, then
 * the registrable domain (eTLD+1, by the Public Suffix List with its private
 * part, as a password manager matches: `app.example.com` and
 * `example.com` match, `alice.github.io` and `bob.github.io` do not). A login
 * is never filled on an origin no item names that way. An `http:` page never
 * gets an `https:` item: it is said (`insecure`), never filled. An SSH
 * login's origin is `ssh://<host>` (`sshOrigin`), matched by the exact host
 * only.
 */

import { getDomain } from "tldts";

import { parseDevhubRef, type DevhubRef } from "../../model/secretRef.js";
import type { SecretStore } from "./secretStore.js";
import {
	JsonShapeRefused,
	readJsonFile,
	writeFileAtomic,
} from "../storage/jsonFile.js";

/** One entry of DevHub's own: nothing in it is secret. */
export interface LoginRecord {
	/** Where its password is: `devhub://<namespace>/<name>`. */
	readonly ref: string;
	/** The origins it is for: `https://console.example.test`. */
	readonly origins: readonly string[];
	/** The user id the form takes: `alice@example.test`. */
	readonly user: string;
	/** What the Agent chooses it by: `"admin test user"`. */
	readonly hints: readonly string[];
}

/**
 * An SSH login's origin, `ssh://<host>` (`docs/secrets.md`, "SSH"): the
 * host as ssh's password prompt names it, lower-cased; no user, port or
 * path. Undefined: not one.
 */
export function sshOrigin(text: string): string | undefined {
	const found = /^ssh:\/\/([A-Za-z0-9._-]+|\[[0-9A-Fa-f:.]+\])\/?$/u.exec(text);
	return found === null ? undefined : `ssh://${found[1]!.toLowerCase()}`;
}

/** An origin as written, or why it is not one. */
export function parseOrigin(
	text: string,
): { readonly origin: string } | { readonly problem: string } {
	if (text.startsWith("ssh:")) {
		const origin = sshOrigin(text);
		return origin === undefined
			? {
					problem: `${JSON.stringify(text)} は SSH のオリジンではありません。ssh://build.example.com のように、ssh:// とホスト名 (ssh がパスワードを聞くときに見せる名前) だけで書いてください (ユーザーは --user、ポートは書かない)。`,
				}
			: { origin };
	}
	let url: URL;
	try {
		url = new URL(text);
	} catch {
		return {
			problem: `${JSON.stringify(text)} はオリジンではありません。https://console.example.test のように、スキームとホスト (と要るならポート) で書いてください。`,
		};
	}
	if (url.protocol !== "https:" && url.protocol !== "http:")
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

/** The registrable domain of a host; none for an IP address, `localhost` or a bare suffix. */
function registrable(hostname: string): string | undefined {
	return (
		getDomain(hostname, {
			allowPrivateDomains: true,
			validateHostname: false,
		}) ?? undefined
	);
}

/** Whether, and how, the item for `itemOrigin` is a login of the page at `pageUrl`. */
export function matchOrigin(
	itemOrigin: string,
	pageUrl: string,
): OriginMatch | undefined {
	// An SSH host is matched by its exact name only: a sibling of the same
	// domain is another machine, and DevHub's own connections use a match
	// without asking.
	if (pageUrl.startsWith("ssh:") || itemOrigin.startsWith("ssh:")) {
		const page = sshOrigin(pageUrl);
		return page !== undefined && page === sshOrigin(itemOrigin)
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
	if (page.protocol !== "https:" && page.protocol !== "http:") return undefined;
	if (page.origin === item.origin) return "exact";
	const pageDomain = registrable(page.hostname);
	const sameSite =
		page.hostname === item.hostname ||
		(pageDomain !== undefined && pageDomain === registrable(item.hostname));
	if (!sameSite) return undefined;
	if (item.protocol === "https:" && page.protocol === "http:")
		return "insecure";
	// An exact host on another port is another site: only the origin names it.
	if (page.hostname === item.hostname) return undefined;
	return "domain";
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
	readonly matches: readonly {
		readonly item: T;
		readonly origin: string;
		readonly exact: boolean;
	}[];
	readonly insecure: readonly T[];
} {
	const exact: { item: T; origin: string; exact: boolean }[] = [];
	const domain: { item: T; origin: string; exact: boolean }[] = [];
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

const FILE_VERSION = 1;

function decodeBook(value: unknown): LoginRecord[] {
	const book = value as { version?: unknown; logins?: unknown } | null;
	if (book?.version !== FILE_VERSION || !Array.isArray(book.logins))
		throw new JsonShapeRefused(
			`version ${String(FILE_VERSION)} の { logins: [...] } ではありません`,
		);
	return book.logins.map((raw: unknown) => {
		const one = raw as Record<string, unknown> | null;
		const strings = (key: string): string[] => {
			const list = one?.[key];
			if (
				!Array.isArray(list) ||
				!list.every((item): item is string => typeof item === "string")
			)
				throw new JsonShapeRefused(
					`項目の ${key} が文字列の配列ではありません`,
				);
			return list;
		};
		if (typeof one?.["ref"] !== "string" || typeof one["user"] !== "string")
			throw new JsonShapeRefused("項目に ref か user がありません");
		return {
			ref: one["ref"],
			origins: strings("origins"),
			user: one["user"],
			hints: strings("hints"),
		};
	});
}

/** A change of one entry (`secrets logins edit`): what is given replaces what was. */
export interface LoginChange {
	readonly origins?: readonly string[];
	readonly user?: string;
	readonly hints?: readonly string[];
}

/**
 * `<state>/logins.json`: DevHub's login records, read at each use (a file the
 * person may restore by hand is never held stale), written whole, 0600.
 */
export class LoginBook {
	/** Why the file was set aside when it was last read, for the person. */
	refused: string | undefined;

	constructor(readonly path: string) {}

	list(): readonly LoginRecord[] {
		const read = readJsonFile(
			this.path,
			decodeBook,
			"ログイン情報の記録は空から始めます (パスワードは保存先に残っています)",
		);
		this.refused = read.refused ?? this.refused;
		return read.value ?? [];
	}

	/** The record whose password is at `ref`. */
	find(ref: string): LoginRecord | undefined {
		return this.list().find((one) => one.ref === ref);
	}

	/** Add a record; refused when its reference already has one. The record as written. */
	add(record: LoginRecord): LoginRecord {
		const checked = checkRecord(record);
		const all = this.list();
		if (all.some((one) => one.ref === checked.ref))
			throw new Error(
				`${record.ref} のログイン情報はもうあります。変えるなら \`devhub --tell secrets logins edit ${record.ref}\` を使ってください。`,
			);
		this.write([...all, checked]);
		return checked;
	}

	/** Change a record; refused when there is none. The record as it is now. */
	edit(ref: string, change: LoginChange): LoginRecord {
		const all = this.list();
		const index = all.findIndex((one) => one.ref === ref);
		if (index < 0)
			throw new Error(
				`${ref} のログイン情報はありません。\`devhub --tell secrets logins list\` で一覧を見てください。`,
			);
		const changed = checkRecord({ ...all[index]!, ...change });
		this.write(all.map((one, at) => (at === index ? changed : one)));
		return changed;
	}

	/** Remove a record: whether there was one. */
	remove(ref: string): boolean {
		const all = this.list();
		const kept = all.filter((one) => one.ref !== ref);
		if (kept.length === all.length) return false;
		this.write(kept);
		return true;
	}

	private write(logins: readonly LoginRecord[]): void {
		writeFileAtomic(
			this.path,
			`${JSON.stringify({ version: FILE_VERSION, logins }, null, 2)}\n`,
			0o600,
		);
	}
}

/** A record's reference, origins and user id checked; its origins normalized. */
export function checkRecord(record: LoginRecord): LoginRecord {
	const ref = parseDevhubRef(record.ref);
	if ("problem" in ref) throw new Error(ref.problem);
	if (record.origins.length === 0)
		throw new Error(
			`${record.ref} にオリジンがありません。--origin https://console.example.test のように 1 つ以上付けてください。`,
		);
	const origins = record.origins.map((text) => {
		const parsed = parseOrigin(text);
		if ("problem" in parsed) throw new Error(parsed.problem);
		return parsed.origin;
	});
	if (record.user.trim() === "")
		throw new Error(
			`${record.ref} のユーザー ID が空です。--user alice@example.test のように付けてください。`,
		);
	return {
		ref: ref.uri,
		origins: [...new Set(origins)],
		user: record.user,
		hints: record.hints.filter((hint) => hint.trim() !== ""),
	};
}

/** The reference of a record, parsed (its records are checked as they are written). */
export function recordRef(record: LoginRecord): DevhubRef | undefined {
	const ref = parseDevhubRef(record.ref);
	return "problem" in ref ? undefined : ref;
}

/**
 * A new entry: its record, then its password in the store at its
 * reference; the record is taken back when the password could not be
 * stored, so there is never a record whose password is not there. The one
 * way an entry is added (`secrets logins add`, the import from Chrome or
 * Edge).
 */
export async function addLogin(
	book: LoginBook,
	store: Pick<SecretStore, "set">,
	record: LoginRecord,
	password: string,
): Promise<LoginRecord> {
	const added = book.add(record);
	const ref = recordRef(added)!;
	try {
		await store.set(ref, password);
	} catch (failure: unknown) {
		book.remove(ref.uri);
		throw failure;
	}
	return added;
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
		: `ただし ${source} は [credentials] sources (${sources.length === 0 ? "なし" : sources.join(", ")}) にないため、エージェントの fill-login の候補にはなりません。使うなら settings.toml の [credentials] sources に "${source}" を加えてください。`;
}
