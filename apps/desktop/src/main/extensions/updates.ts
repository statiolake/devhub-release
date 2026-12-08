/**
 * "v1.3.0 available" in the settings window (`docs/editor-extensions.md`,
 * "Updates"). Nothing updates by itself: main lists each repository's
 * releases with `gh api` daily and when the settings window opens, and the
 * window's Update button writes `version` ([decision] 5).
 */

import { EXTENSION_ASSET, type RunGh } from "./install.js";

export type UpdateAnswer =
	| { readonly kind: "current" }
	| { readonly kind: "available"; readonly tag: string }
	| { readonly kind: "unknown"; readonly reason: string };

/** The newest published release that carries the extension asset, or none. */
export function newestTag(releasesJson: string): string | undefined {
	const releases = JSON.parse(releasesJson) as unknown;
	if (!Array.isArray(releases))
		throw new Error("GitHub did not answer with a list");
	for (const release of releases as {
		tag_name?: unknown;
		draft?: unknown;
		prerelease?: unknown;
		assets?: { name?: unknown }[];
	}[]) {
		if (release.draft === true || release.prerelease === true) continue;
		if (typeof release.tag_name !== "string") continue;
		if (
			release.assets?.some((asset) => asset.name === EXTENSION_ASSET) === true
		) {
			return release.tag_name;
		}
	}
	return undefined;
}

export async function checkUpdate(
	gh: RunGh,
	repository: string,
	installedTag: string,
): Promise<UpdateAnswer> {
	const result = await gh(["api", `repos/${repository}/releases?per_page=30`]);
	if (result.code !== 0) {
		return {
			kind: "unknown",
			reason: result.stderr.trim().split("\n").pop() ?? "gh api が失敗しました",
		};
	}
	let tag: string | undefined;
	try {
		tag = newestTag(result.stdout);
	} catch (error) {
		return { kind: "unknown", reason: (error as Error).message };
	}
	if (tag === undefined || tag === installedTag) return { kind: "current" };
	return { kind: "available", tag };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Asks each repository at most daily, unless told (the window opening). */
export class UpdateChecker {
	readonly #gh: RunGh;
	readonly #now: () => number;
	readonly #answers = new Map<
		string,
		{ at: number; tag: string; answer: UpdateAnswer }
	>();

	constructor(gh: RunGh, now: () => number = Date.now) {
		this.#gh = gh;
		this.#now = now;
	}

	async check(
		repository: string,
		installedTag: string,
		force: boolean,
	): Promise<UpdateAnswer> {
		const known = this.#answers.get(repository);
		if (
			!force &&
			known !== undefined &&
			known.tag === installedTag &&
			this.#now() - known.at < DAY_MS
		) {
			return known.answer;
		}
		const answer = await checkUpdate(this.#gh, repository, installedTag);
		// A failure is not remembered for a day.
		if (answer.kind !== "unknown") {
			this.#answers.set(repository, {
				at: this.#now(),
				tag: installedTag,
				answer,
			});
		}
		return answer;
	}
}
