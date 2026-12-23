/**
 * The lines DevHub writes for itself among those it writes to a CLI: what a
 * conversation holds that is DevHub's own and no CLI's, so that a replay has
 * it back where it was.
 *
 * They are in `in.log`, which DevHub alone writes, at the journal offset the
 * conversation had read, like every line written to the CLI
 * (`HostLink.keep`), and the CLI is never handed one. Not in `out`: a line
 * put there from outside can land inside one the CLI is printing, and what
 * the journal says last is how a host that is over is known
 * (`OVER_SCRIPT`). Written with no CLI running as well as with one.
 *
 * Each kind is one case of `OwnLine` here, and one of the conversation's
 * `#ownTake`, which is where it is taken in, live and replayed alike.
 */

import type { Aside, AsideOutcome } from "../../../model/aside.js";
import type { GoalRecord } from "./goalKeeper.js";
import type { LimitResumeRecord } from "./limitResume.js";
import type { LoopRecord } from "./loopKeeper.js";

export type OwnLine =
	/** A side question as it is now (in the place of the one with its id), or all of them taken away. */
	| { readonly type: "devhub_aside"; readonly aside: Aside | null }
	/** The goal DevHub keeps, as it is now (`goalKeeper.ts`): the newest stands, whatever order they are in. */
	| { readonly type: "devhub_goal"; readonly record: GoalRecord }
	/** The Agent's loop as it is now, or none. */
	| { readonly type: "devhub_loop"; readonly record: LoopRecord }
	/** What was decided about going on after a usage limit (`limitResume.ts`): the newest stands. */
	| { readonly type: "devhub_limit"; readonly record: LimitResumeRecord };

/** The kinds there are: a line of another `devhub_` type is a protocol's own mark. */
const TYPES: Readonly<Record<OwnLine["type"], true>> = {
	devhub_aside: true,
	devhub_goal: true,
	devhub_loop: true,
	devhub_limit: true,
};

/** A side question as its line holds it: why it was not answered is under `why`. */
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

const START = '{"type":"devhub_';

export function ownLineText(own: OwnLine): string {
	// The type first, whatever order it was made in: it is how one is known.
	const { type, ...body } =
		own.type === "devhub_aside" && own.aside !== null
			? { ...own, aside: keptAside(own.aside) }
			: own;
	return JSON.stringify({ type, ...body });
}

/** The line of DevHub's own that `line` is, or undefined for one written to the CLI. */
export function ownLineOf(line: string): OwnLine | undefined {
	if (!line.startsWith(START)) return undefined;
	const type = line.slice('{"type":"'.length, line.indexOf('"', START.length));
	if (!(type in TYPES)) return undefined;
	const kept = JSON.parse(line) as
		| Exclude<OwnLine, { readonly type: "devhub_aside" }>
		| { readonly type: "devhub_aside"; readonly aside: KeptAside | null };
	return kept.type === "devhub_aside" && kept.aside !== null
		? { ...kept, aside: asideKept(kept.aside) }
		: (kept as OwnLine);
}

/** `record` as the line that keeps it, none for none. */
export function ownLineFor<T extends "devhub_loop" | "devhub_goal">(
	type: T,
	record: Extract<OwnLine, { readonly type: T }>["record"] | undefined,
): readonly string[] {
	return record === undefined
		? []
		: [ownLineText({ type, record } as unknown as OwnLine)];
}
