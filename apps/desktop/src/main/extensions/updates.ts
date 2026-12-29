/**
 * "v1.3.0 available" in the settings window (`docs/extensions.md`,
 * "Packaging, versions, updates"). Nothing updates by itself: main lists each repository's
 * releases with `gh api` daily and when the settings window opens, and the
 * window's Update button writes `version` ([decision] 5).
 */

import { DAY_MS } from "../../model/clock.js";
import type { UpdateAsk } from "../../ipc/extensions.js";
import { failureText } from "../../model/failure.js";
import { EXTENSION_ASSET, type RunGh } from "./install.js";
import { programWhy } from "../../model/programSaid.js";

export type UpdateAnswer =
	| { readonly kind: "current" }
	| { readonly kind: "available"; readonly tag: string }
	| { readonly kind: "unknown"; readonly reason: string };

/**
 * The newest published release that carries the extension asset, or none:
 * none too where `installedTag` is listed before it (GitHub lists the newest
 * first), as a newer prerelease is.
 */
export function newestTag(
	releasesJson: string,
	installedTag?: string,
): string | undefined {
	const releases = JSON.parse(releasesJson) as unknown;
	if (!Array.isArray(releases))
		throw new Error("GitHub did not answer with a list");
	for (const release of releases as {
		tag_name?: unknown;
		draft?: unknown;
		prerelease?: unknown;
		assets?: { name?: unknown }[];
	}[]) {
		if (release.tag_name === installedTag) return installedTag;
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
			reason: programWhy(result.stderr) || "gh api が失敗しました",
		};
	}
	let tag: string | undefined;
	try {
		tag = newestTag(result.stdout, installedTag);
	} catch (error) {
		return { kind: "unknown", reason: failureText(error) };
	}
	if (tag === undefined || tag === installedTag) return { kind: "current" };
	return { kind: "available", tag };
}

/**
 * Asks each repository at most daily, unless told to now (the window
 * opening) or not at all (`known`: the window's first rows).
 */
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
		ask: UpdateAsk,
	): Promise<UpdateAnswer | undefined> {
		const known = this.#answers.get(repository);
		const had = known?.tag === installedTag ? known : undefined;
		if (ask === "known") return had?.answer;
		// A failure is what is known until it is asked again, but not for a day.
		if (
			ask === "daily" &&
			had !== undefined &&
			had.answer.kind !== "unknown" &&
			this.#now() - had.at < DAY_MS
		) {
			return had.answer;
		}
		const answer = await checkUpdate(this.#gh, repository, installedTag);
		this.#answers.set(repository, {
			at: this.#now(),
			tag: installedTag,
			answer,
		});
		return answer;
	}
}
