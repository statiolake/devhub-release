/**
 * Saved passwords brought in from the person's Chrome or Edge, made DevHub
 * login entries (`docs/secrets.md`, "Importing from Chrome or Edge"): each
 * one an ordinary entry of `logins.json` whose password is in DevHub's
 * store, in the namespace `devhub://web` (`LOGINS_NAMESPACE`).
 * There is no other kind of login: once in, an imported entry is edited,
 * listed, matched and filled as one the person added by hand.
 *
 * - **A new one** is `devhub://web/<site>-<n>`: the site the sheet showed
 *   it under (`model/cookieSites.ts`), and the first number no entry and
 *   no stored value of the namespace has. Its record: the origin, the user
 *   id, and the hint `imported from <browser>（<profile>）`.
 * - **One already there** — an entry of `devhub://web` for the same origin
 *   and user id, from an earlier import or by hand — is told before
 *   anything is written (`planLoginImport`). With the same password there is
 *   nothing to do. With another, DevHub's may be the newer one, and is gone
 *   once replaced: the person says so of each. A replaced one keeps its
 *   reference and its other hints, and has the import's hint added when it
 *   lacks it. So importing again never doubles.
 *   Entries of another namespace are the person's own and never touched.
 *
 * No value is in what this returns or throws: which logins, that two
 * passwords differ, and the first failure's words (which name the entry,
 * never its password).
 */

import { siteOf } from "../../model/cookieSites.js";
import { failureText } from "../../model/failure.js";
import { Redactions } from "../../model/redactions.js";
import { devhubRef } from "../../model/secretRef.js";
import {
	nameWords,
	addLogin,
	type LoginBook,
	type LoginRecord,
	recordRef,
} from "./logins.js";
import type { SecretStore } from "./secretStore.js";

/** Whose saved password it is: what names a login to the person. */
export interface LoginName {
	/** The origin it is for: `https://console.example.test`. */
	readonly origin: string;
	readonly user: string;
}

/** What DevHub has of a login before it is brought in. */
export type LoginStanding =
	/** No password. `ref`: an entry of its is there, whose password is not. */
	| { readonly kind: "new"; readonly ref?: string }
	/** The same password. */
	| { readonly kind: "same"; readonly ref: string }
	/** Another password, or one that cannot be read, so not known to be the same. */
	| { readonly kind: "differs"; readonly ref: string };

/**
 * What DevHub has of each login to bring in, in their order. `unread`: why
 * its logins cannot be read, and what to do. Nothing is known of any then, so
 * none can be brought in.
 */
export interface LoginPlan<T> {
	readonly logins: readonly {
		readonly login: T;
		readonly standing: LoginStanding;
	}[];
	readonly unread: string | undefined;
}

/** One saved password to bring in, decrypted: a new one, or one the person had replaced. */
export interface ImportedLogin extends LoginName {
	readonly password: string;
	readonly standing: Exclude<LoginStanding, { readonly kind: "same" }>;
}

/** How saving went. */
export interface LoginImportTally {
	/** How many DevHub had no password of. */
	readonly added: number;
	/** The logins whose password in DevHub was replaced. */
	readonly replaced: readonly LoginName[];
	/** Logins not saved, with the first one's words. */
	readonly failed: number;
	readonly failure?: string;
}

/** How many of the store's passwords are read at once: each is a process of its own on a Mac. */
const READS_AT_ONCE = 8;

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
	return `${nameWords(site, 64 - suffix.length) || "site"}${suffix}`;
}

/** Those of `records` in `namespace`, each with where its password is. */
function entriesOf(records: readonly LoginRecord[], namespace: string) {
	return records.flatMap((record) => {
		const ref = recordRef(record);
		return ref?.namespace === namespace ? [{ record, ref }] : [];
	});
}

/**
 * What DevHub has of each of `logins` before any is brought in. The
 * passwords are compared here, in main; `passwordOf` is asked only
 * for a login DevHub has an entry of (undefined: it does not decrypt, which
 * is said as it is tried).
 *
 * An entry stands for one login: two saved passwords of one user on two
 * origins an entry lists both of are two entries, not one overwritten by the
 * other. Those that are the same find theirs first, so an entry whose
 * password a login has is never offered to be replaced by another's.
 */
export async function planLoginImport<T extends LoginName>(
	book: LoginBook,
	store: Pick<SecretStore, "get">,
	namespace: string,
	logins: readonly T[],
	passwordOf: (login: T) => Promise<string | undefined>,
): Promise<LoginPlan<T>> {
	// Nothing is kept out where there is no saved password.
	if (logins.length === 0) return { logins: [], unread: undefined };
	const { records, unread } = book.look();
	if (unread !== undefined) return { logins: [], unread };
	const ours = entriesOf(records, namespace);
	const entriesFor = (login: LoginName) =>
		ours.filter(
			({ record }) =>
				record.user === login.user && record.origins.includes(login.origin),
		);
	const wanted = new Map(
		logins.flatMap(entriesFor).map(({ ref }) => [ref.uri, ref]),
	);
	/** Each password DevHub has; none: nothing is there, or it cannot be read. */
	const kept = new Map<string, string>();
	const unreadable = new Set<string>();
	const toRead = [...wanted.values()];
	await Promise.all(
		Array.from({ length: READS_AT_ONCE }, async () => {
			for (let ref = toRead.shift(); ref !== undefined; ref = toRead.shift()) {
				try {
					const value = await store.get(ref);
					if (value !== undefined) kept.set(ref.uri, value);
				} catch {
					// Not known to be the same: the person is asked, as for one
					// that differs. Replacing it says why it could not be.
					unreadable.add(ref.uri);
				}
			}
		}),
	);
	const standings = new Map<T, LoginStanding>();
	const used = new Set<string>();
	const left: T[] = [];
	for (const login of logins) {
		const entries = entriesFor(login);
		const password = entries.length === 0 ? undefined : await passwordOf(login);
		if (password === undefined) {
			standings.set(login, { kind: "new" });
			continue;
		}
		const same = entries.find(({ ref }) => kept.get(ref.uri) === password);
		if (same === undefined) {
			left.push(login);
			continue;
		}
		used.add(same.ref.uri);
		standings.set(login, { kind: "same", ref: same.ref.uri });
	}
	for (const login of left) {
		const ref = entriesFor(login).find((entry) => !used.has(entry.ref.uri))?.ref
			.uri;
		if (ref !== undefined) used.add(ref);
		standings.set(
			login,
			ref === undefined
				? { kind: "new" }
				: {
						kind: kept.has(ref) || unreadable.has(ref) ? "differs" : "new",
						ref,
					},
		);
	}
	return {
		logins: logins.map((login) => ({
			login,
			standing: standings.get(login)!,
		})),
		unread: undefined,
	};
}

/**
 * Put `password` in place of the one `record` has. The record first, as an
 * entry is added (`addLogin`): one that cannot be written leaves the password
 * that is there. The store puts the new one whole over the old
 * (`SecretStore.set`), so there is never a moment with neither.
 */
async function replacePassword(
	book: LoginBook,
	store: Pick<SecretStore, "set">,
	record: LoginRecord,
	password: string,
	hint: string,
): Promise<void> {
	const { hints } = record;
	if (!hints.includes(hint)) book.edit(record.ref, { hints: [...hints, hint] });
	try {
		await store.set(recordRef(record)!, password);
	} catch (failure: unknown) {
		book.edit(record.ref, { hints });
		throw failure;
	}
}

export async function saveImportedLogins(
	book: LoginBook,
	store: Pick<SecretStore, "set" | "list">,
	namespace: string,
	logins: readonly ImportedLogin[],
	hint: string,
): Promise<LoginImportTally> {
	const taken = new Set([
		...entriesOf(book.list(), namespace).map(({ ref }) => ref.uri),
		...(await store.list(namespace)).map((ref) => ref.uri),
	]);
	const replaced: LoginName[] = [];
	let added = 0;
	let failed = 0;
	let failure: string | undefined;
	for (const login of logins) {
		try {
			// An entry deleted since it was planned has nothing to replace.
			const { ref: planned } = login.standing;
			const there = planned === undefined ? undefined : book.find(planned);
			if (there !== undefined) {
				await replacePassword(book, store, there, login.password, hint);
				if (login.standing.kind === "differs")
					replaced.push({ origin: login.origin, user: login.user });
				else added += 1;
				continue;
			}
			const site = siteOf(new URL(login.origin).hostname);
			let n = 1;
			while (taken.has(devhubRef(namespace, importedName(site, n)).uri)) n += 1;
			const ref = devhubRef(namespace, importedName(site, n));
			taken.add(ref.uri);
			await addLogin(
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
			added += 1;
		} catch (error) {
			failed += 1;
			// The entry is named, never the value, whatever the store quotes.
			const said = new Redactions();
			said.add(login.password);
			failure ??= `${login.origin} ${login.user}: ${said.masked(failureText(error))}`;
		}
	}
	return {
		added,
		replaced,
		failed,
		...(failure === undefined ? {} : { failure }),
	};
}
