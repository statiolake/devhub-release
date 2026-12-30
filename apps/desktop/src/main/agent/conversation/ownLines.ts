/**
 * The lines DevHub writes for itself among those it writes to a CLI
 * (`HostLink.keep`): what a conversation holds that is DevHub's own and no
 * CLI's, so that a replay has it back where it was.
 *
 * They are in `in.log`, which DevHub alone writes, and not in `out`: a line put
 * there from outside can land inside one the CLI is printing, and what the
 * journal says last is how a host that is over is known (`OVER_SCRIPT`).
 *
 * Each kind is taken in by the conversation's `#ownTake`, live and replayed
 * alike.
 */

import { devhubLine, lineTypeOf } from "./devhubLines.js";
import type { Aside, AsideOutcome } from "../../../model/aside.js";
import type { GoalRecord } from "./goalKeeper.js";
import type { LimitResumeRecord } from "./limitResume.js";
import type { LoopRecord } from "./loopKeeper.js";

export type OwnLine =
	/** A side question as it is now (in the place of the one with its id), or all of them taken away. */
	| { readonly type: "devhub_aside"; readonly aside: Aside | null }
	| { readonly type: "devhub_goal"; readonly record: GoalRecord }
	| { readonly type: "devhub_loop"; readonly record: LoopRecord }
	| { readonly type: "devhub_limit"; readonly record: LimitResumeRecord };

/** Why it was not answered is under `why`. */
type KeptAside = Omit<Aside, "outcome"> & {
	readonly outcome?:
		| Exclude<AsideOutcome, { readonly kind: "failed" }>
		| { readonly kind: "failed"; readonly why: string };
};

function keptAside({ outcome, ...aside }: Aside): KeptAside {
	return {
		...aside,
		...(outcome === undefined
			? {}
			: {
					outcome:
						outcome.kind === "failed"
							? { kind: "failed", why: outcome.reason }
							: outcome,
				}),
	};
}

function asideKept({ outcome, ...aside }: KeptAside): Aside {
	return {
		...aside,
		outcome:
			outcome?.kind === "failed"
				? { kind: "failed", reason: outcome.why }
				: outcome,
	};
}

export function ownLineText(own: OwnLine): string {
	return devhubLine(
		own.type === "devhub_aside" && own.aside !== null
			? { ...own, aside: keptAside(own.aside) }
			: own,
	);
}

/** One cut short too. */
export function isOwnLine(line: string): boolean {
	return lineTypeOf("own", line) !== undefined;
}

/** Undefined for a line written to the CLI; throws for one cut short. */
export function ownLineOf(line: string): OwnLine | undefined {
	if (!isOwnLine(line)) return undefined;
	const kept = JSON.parse(line) as
		| Exclude<OwnLine, { readonly type: "devhub_aside" }>
		| { readonly type: "devhub_aside"; readonly aside: KeptAside | null };
	return kept.type === "devhub_aside" && kept.aside !== null
		? { ...kept, aside: asideKept(kept.aside) }
		: (kept as OwnLine);
}

export function ownLineFor<T extends "devhub_loop" | "devhub_goal">(
	type: T,
	record: Extract<OwnLine, { readonly type: T }>["record"] | undefined,
): readonly string[] {
	return record === undefined
		? []
		: [ownLineText({ type, record } as unknown as OwnLine)];
}
