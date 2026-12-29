/**
 * The one order in which a secret is handed to whoever asked for it, on
 * every road that hands one (a program, a field of a page, ssh):
 *
 * 1. the grant: without it nobody is asked;
 * 2. the person's approval (`Credentials`);
 * 3. the grant again: it may have been turned off while they were asked;
 * 4. only then what was approved is read. Reading may ask the person too (a
 *    locked keychain, 1Password), so the grant is asked once more (`still`),
 *    with nothing awaited between it and the use;
 * 5. it is used, and logged.
 *
 * The grants are different ones, and what stands beside each step (is the
 * page still the one approved for, which key) is its road's.
 */

import { CredentialRefused, type Credentials } from "./credentials.js";
import type { grantToggleName } from "../../model/commands.js";
import type { BrowserAgents } from "../browser/browserAgents.js";

/** What a road for programs (`devhub exec`, ssh) asks who may have a secret by. */
export interface HandOutPorts {
	readonly credentials: Credentials;
	/** The Agent's grants now (`BrowserAgents.grants`). */
	readonly grants: BrowserAgents["grants"];
	/** How the person checks a grant, as the command line labels it. */
	readonly toggle: typeof grantToggleName;
}

export interface HandingOut<Approved, Given> {
	/** Why the asker may not, as it reads it; undefined: it may, or needs no grant. */
	noGrant(): string | undefined;
	/** The person's approval; it throws why not. */
	approve(): Promise<Approved>;
	/**
	 * Read what was approved and use it, `still` between the two: it throws
	 * when the grant went as it was read. The outcome is this road's to log.
	 */
	give(approved: Approved, still: () => void): Promise<Given>;
	/** Refused before anything was read: logged. */
	refused(failure: unknown): void;
}

/** What may change under a hand-out while it is under way, as its refusals begin. */
export const WHILE = {
	asked: "承認を待つあいだに",
	read: "値を読むあいだに",
} as const;

/** Throws, in the words the asker reads, when its grant went `when`. */
export function checkStillGranted(
	noGrant: () => string | undefined,
	when: string,
): void {
	const gone = noGrant();
	if (gone !== undefined)
		throw new CredentialRefused(`${when}、マスターが許可を外しました。${gone}`);
}

export async function handOut<Approved, Given>(
	road: HandingOut<Approved, Given>,
): Promise<Given> {
	let approved: Approved;
	try {
		const none = road.noGrant();
		if (none !== undefined) throw new CredentialRefused(none);
		approved = await road.approve();
		checkStillGranted(() => road.noGrant(), WHILE.asked);
	} catch (failure: unknown) {
		road.refused(failure);
		throw failure;
	}
	return road.give(approved, () => {
		checkStillGranted(() => road.noGrant(), WHILE.read);
	});
}
