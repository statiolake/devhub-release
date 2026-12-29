/**
 * How a question is asked of the folders the person trusts, for all that
 * runs or reads what is in one (`hostServers.ts`, `workspaceSettings.ts`):
 *
 * - an answer holds only for the trust it was asked under, so one during
 *   which trust changed is asked again; trust that changes each time is no
 *   trust (`TrustEpoch.settled`);
 * - what cannot be told of a program counts as one in a folder that is not
 *   trusted (`whyNotRun`).
 */

import { HELD_UNTRUSTED } from "../trust/folderTrust.js";
import { withoutStop } from "../../model/cutText.js";
import { climbsAboveRoot } from "../../model/pathNames.js";
import { failureReason } from "../failureReason.js";

/** How often a question is asked while trust changes, before it is taken as not trusted. */
const TRIES = 3;

/** The trust one asker was last told of. */
export class TrustEpoch {
	#now = 0;

	/** The trust now, as a number that changes with it. */
	get now(): number {
		return this.#now;
	}

	/** Which folders are trusted changed; the trust from now on. */
	changed(): number {
		return ++this.#now;
	}

	/**
	 * `ask`'s answer under a trust that held while it was asked, or
	 * (`unsettled`) why there is none. `overtaken`: after each answer that
	 * trust changed under.
	 */
	async settled<T>(
		ask: () => Promise<T>,
		overtaken?: () => void,
	): Promise<{ readonly value: T } | { readonly unsettled: string }> {
		for (let tries = 0; tries < TRIES; tries += 1) {
			const asked = this.#now;
			const value = await ask();
			if (asked === this.#now) return { value };
			overtaken?.();
		}
		return {
			unsettled: `確かめるたびに、信頼するフォルダが変わりました（${String(TRIES)} 回）`,
		};
	}
}

const CLIMBS =
	"パスの `..` がルート（/）より上を指していて、どのフォルダのものか決められません";

/**
 * Why each of `targets` may not run, as `ask` says, or `undefined` when it
 * may. One whose path climbs above `/` may not, whatever `ask` says: which
 * folder it is in is not to be guessed. An `ask` that throws, or answers for other than each, counts every
 * one as in a folder that is not trusted.
 */
export async function whyNotRun(
	targets: readonly string[],
	ask: () => Promise<readonly (string | undefined)[]>,
): Promise<readonly (string | undefined)[]> {
	if (targets.length === 0) return [];
	try {
		const covered = await ask();
		if (covered.length !== targets.length)
			throw new Error(
				`${String(covered.length)} answers came for ${String(targets.length)} programs`,
			);
		return covered.map((why, at) =>
			climbsAboveRoot(targets[at]!) ? CLIMBS : why,
		);
	} catch (failure: unknown) {
		const why = `場所を判断できなかったため、${HELD_UNTRUSTED}: ${withoutStop(failureReason(failure, "where the programs are was not told"))}`;
		return targets.map(() => why);
	}
}
