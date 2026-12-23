/**
 * The one order in which a secret is handed to whoever asked for it, on
 * every road that hands one (a program, a field of a page, ssh):
 *
 * 1. the grant: without it nobody is asked;
 * 2. the person's approval (`Credentials`);
 * 3. the grant again: it may have been turned off while they were asked;
 * 4. only then what was approved is read, used, and logged.
 *
 * The grants are different ones, and what stands beside each step (is the
 * page still the one approved for, which key) is its road's.
 */

import { CredentialRefused } from "./credentials.js";

export interface HandingOut<Approved, Given> {
	/** Why the asker may not, as it reads it; undefined: it may, or needs no grant. */
	noGrant(): string | undefined;
	/** The person's approval; it throws why not. */
	approve(): Promise<Approved>;
	/** Read what was approved and use it; its outcome is this road's to log. */
	give(approved: Approved): Promise<Given>;
	/** Refused before anything was read: logged. */
	refused(failure: unknown): void;
}

export async function handOut<Approved, Given>(
	road: HandingOut<Approved, Given>,
): Promise<Given> {
	let approved: Approved;
	try {
		const none = road.noGrant();
		if (none !== undefined) throw new CredentialRefused(none);
		approved = await road.approve();
		const gone = road.noGrant();
		if (gone !== undefined)
			throw new CredentialRefused(
				`承認を待つあいだに、マスターが許可を外しました。${gone}`,
			);
	} catch (failure: unknown) {
		road.refused(failure);
		throw failure;
	}
	return road.give(approved);
}
