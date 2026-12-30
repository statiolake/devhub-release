/**
 * What to say where DevHub's own app has not the program it runs, or carries it
 * damaged: what a person can do about one is to install DevHub again.
 */

import { type Reason, Refusal } from "../../model/refusal.js";
import { readFile } from "node:fs/promises";
import { sha256Hex } from "../../model/sha256.js";

export const INSTALL_AGAIN = "DevHub を入れ直してください。";

/** `message` says where the tool should be and what builds it. */
export function appLacks(tool: string, message: string): Reason {
	return {
		message,
		shown: `DevHub のアプリに ${tool} が入っていません。${INSTALL_AGAIN}`,
	};
}

export const buildStep = (
	step: "build:binaries" | "build:devhub-cli" | "build:extension-host",
): string => `\`pnpm --filter @devhub/desktop ${step}\``;

export const BUILT_WITH = `A packaged DevHub carries one; in a checkout, ${buildStep("build:binaries")} builds it.`;

/** `use`: what runs the tool, and never one from the PATH. */
export function appLacksBuilt(tool: string, path: string, use = ""): Reason {
	return appLacks(
		tool,
		`This build of DevHub has no ${tool} (${path} is missing)${use}. ${BUILT_WITH}`,
	);
}

/** `message` lists the platforms the app carries `tool` for. */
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
