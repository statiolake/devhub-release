/**
 * What to say where DevHub's own app has not the program it runs, or carries
 * it damaged: the programs are the app's (`docs/bundled-binaries.md`), so
 * what a person can do about one is to install DevHub again.
 */

import { type Reason, Refusal } from "../../model/refusal.js";

const INSTALL_AGAIN = "DevHub を入れ直してください。";

/** The app has no `tool`; `message` says where it should be and what builds it. */
export function appLacks(tool: string, message: string): Reason {
	return {
		message,
		shown: `DevHub のアプリに ${tool} が入っていません。${INSTALL_AGAIN}`,
	};
}

/** The app carries `tool` for other machines than `platform`; `message` lists them. */
export function appLacksFor(
	tool: string,
	platform: string,
	message: string,
): Refusal {
	return new Refusal(
		message,
		`DevHub には ${platform} のマシンで動く ${tool} がありません。`,
	);
}

/** The app's copy of `tool` at `path` is not the one the build put there. */
export function appCopyDamaged(
	tool: string,
	path: string,
	digest: string,
	pinned: string,
): Refusal {
	return new Refusal(
		`${path} hashes to ${digest}, and the build pinned ${pinned}: the app's own copy is damaged`,
		`DevHub のアプリに入っている ${tool} のファイルが壊れています。${INSTALL_AGAIN}`,
	);
}
