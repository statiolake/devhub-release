/**
 * What to say where DevHub's own app has not the program it runs, or carries
 * it damaged: the programs are the app's (`docs/bundled-binaries.md`), so
 * what a person can do about one is to install DevHub again.
 */

import { type Reason, Refusal } from "../../model/refusal.js";
import { readFile } from "node:fs/promises";
import { sha256Hex } from "../../model/sha256.js";

/** What the person does about it. */
export const INSTALL_AGAIN = "DevHub を入れ直してください。";

/** The app has no `tool`; `message` says where it should be and what builds it. */
export function appLacks(tool: string, message: string): Reason {
	return {
		message,
		shown: `DevHub のアプリに ${tool} が入っていません。${INSTALL_AGAIN}`,
	};
}

/** `step` of the app build, as it is typed in a checkout. */
export const buildStep = (
	step: "build:binaries" | "build:devhub-cli" | "build:extension-host",
): string => `\`pnpm --filter @devhub/desktop ${step}\``;

/** Where a tool of the app's own comes from. */
export const BUILT_WITH = `A packaged DevHub carries one; in a checkout, ${buildStep("build:binaries")} builds it.`;

/** The app has no `tool`, which the build puts at `path`. `use`: what runs it, and never one from the PATH. */
export function appLacksBuilt(tool: string, path: string, use = ""): Reason {
	return appLacks(
		tool,
		`This build of DevHub has no ${tool} (${path} is missing)${use}. ${BUILT_WITH}`,
	);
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

/** The bytes of the app's own copy of `tool` at `path`, which the build pinned to `pinned`; refused when they are others. */
export async function appCopy(
	tool: string,
	path: string,
	pinned: string,
): Promise<Uint8Array> {
	const bytes = new Uint8Array(await readFile(path));
	const digest = sha256Hex(bytes);
	if (digest !== pinned) throw appCopyDamaged(tool, path, digest, pinned);
	return bytes;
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
