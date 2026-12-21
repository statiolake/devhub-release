/**
 * Saved passwords brought in from the person's Chrome or Edge, made DevHub
 * login entries (`docs/secrets.md`, "Importing from Chrome or Edge"): each
 * one an ordinary entry of `logins.json` whose password is in DevHub's
 * store, in the namespace `devhub://web` (`IMPORTED_LOGINS_NAMESPACE`).
 * There is no other kind of login: once in, an imported entry is edited,
 * listed, matched and filled as one the person added by hand.
 *
 * - **A new one** is `devhub://web/<site>-<n>`: the site the sheet showed
 *   it under (`model/cookieSites.ts`), and the first number no entry and
 *   no stored value of the namespace has. Its record: the origin, the user
 *   id, and the hint `imported from <browser>（<profile>）`.
 * - **One already there** — an entry of `devhub://web` for the same origin
 *   and user id, from an earlier import or by hand — keeps its reference:
 *   its password is replaced, its other hints stay, and the import's hint
 *   is added when it lacks it. So importing again updates, never doubles.
 *   An entry is updated at most once a run: a second saved password of
 *   the same user for another origin that entry lists is a new entry.
 *   Entries of another namespace are the person's own and never touched.
 *
 * No value is in what this returns or throws: counts, and the first
 * failure's words (which name the entry, never its password).
 */

import { siteOf } from "../../model/cookieSites.js";
import { devhubRef, parseDevhubRef } from "../../model/secretRef.js";
import { addLogin, type LoginBook } from "./logins.js";
import type { SecretStore } from "./secretStore.js";

/** One saved password to bring in, decrypted. */
export interface ImportedLogin {
	/** The origin it is for: `https://console.example.test`. */
	readonly origin: string;
	readonly user: string;
	readonly password: string;
}

/** How saving went, counted. */
export interface LoginImportTally {
	/** New entries. */
	readonly added: number;
	/** Entries already there whose password was replaced. */
	readonly replaced: number;
	/** Logins not saved, with the first one's words. */
	readonly failed: number;
	readonly failure?: string;
}

/** The hint an imported entry carries: where it came from. */
export function importHint(source: string): string {
	return `imported from ${source}`;
}

/**
 * A store name of `site` with the number `n`: always a `SECRET_NAME` (lower
 * case, digits, `. _ -`, starting with a letter or digit, at most 64).
 */
export function importedName(site: string, n: number): string {
	const suffix = `-${String(n)}`;
	const base =
		site
			.toLowerCase()
			.replace(/[^a-z0-9._-]+/gu, "-")
			.replace(/^[^a-z0-9]+/u, "")
			.slice(0, 64 - suffix.length) || "site";
	return `${base}${suffix}`;
}

export async function saveImportedLogins(
	book: LoginBook,
	store: Pick<SecretStore, "set" | "list">,
	namespace: string,
	logins: readonly ImportedLogin[],
	hint: string,
): Promise<LoginImportTally> {
	const ours = book.list().filter((record) => {
		const ref = parseDevhubRef(record.ref);
		return !("problem" in ref) && ref.namespace === namespace;
	});
	const taken = new Set([
		...ours.map((record) => record.ref),
		...(await store.list(namespace)).map((ref) => ref.uri),
	]);
	const written = new Set<string>();
	let added = 0;
	let replaced = 0;
	let failed = 0;
	let failure: string | undefined;
	for (const login of logins) {
		try {
			// An entry written once this run is not written again: two saved
			// passwords of one user on two origins an entry lists both of are
			// two entries, not one overwritten by the other.
			const there = ours.find(
				(record) =>
					!written.has(record.ref) &&
					record.user === login.user &&
					record.origins.includes(login.origin),
			);
			if (there !== undefined) {
				const ref = parseDevhubRef(there.ref);
				if ("problem" in ref) throw new Error(ref.problem);
				await store.set(ref, login.password);
				written.add(there.ref);
				if (!there.hints.includes(hint))
					book.edit(there.ref, { hints: [...there.hints, hint] });
				replaced += 1;
				continue;
			}
			const site = siteOf(new URL(login.origin).hostname);
			let n = 1;
			while (taken.has(devhubRef(namespace, importedName(site, n)).uri)) n += 1;
			const ref = devhubRef(namespace, importedName(site, n));
			taken.add(ref.uri);
			const record = await addLogin(
				book,
				store,
				{
					ref: ref.uri,
					origins: [login.origin],
					user: login.user,
					hints: [hint],
				},
				login.password,
			);
			ours.push(record);
			written.add(record.ref);
			added += 1;
		} catch (error) {
			failed += 1;
			// The store's and the book's words name the entry, never the value.
			failure ??= `${login.origin} ${login.user}: ${error instanceof Error ? error.message : String(error)}`;
		}
	}
	return {
		added,
		replaced,
		failed,
		...(failure === undefined ? {} : { failure }),
	};
}
