/** Keys for the tests, each made when the test runs. */

import { generateKeyPairSync } from "node:crypto";
import { writeFileSync } from "node:fs";
import { type HeldKey, opensshKeyText, parsePrivateKey } from "./sshKeys.js";

/** A new key's file, as `ssh-keygen` writes it. */
export const newKeyText = (comment: string, passphrase?: string): string =>
	opensshKeyText(
		generateKeyPairSync("ed25519").privateKey,
		comment,
		passphrase,
	);

/** A key held without a file. */
export const newKey = (comment: string): HeldKey =>
	parsePrivateKey(newKeyText(comment), undefined);

/** A host's key. */
export const hostKey = (): HeldKey => newKey("host");

/** Write a new key at `path`, the person's alone: ssh takes no other. */
export function writeKey(
	path: string,
	comment: string,
	passphrase?: string,
): void {
	writeFileSync(path, newKeyText(comment, passphrase), { mode: 0o600 });
}
