/**
 * The ids of the requests a side question is asked with on the Agent's own
 * CLI (`codex/asideThreads.ts`, `acp/asideSessions.ts`): each says whose
 * question it is about and which step of it, so a journal read back folds to
 * the same answers.
 */

/** A question's fork is asked for, then its one turn, then the fork is let go of. */
const STEPS = ["fork", "turn", "leave"] as const;
export type AsideStep = (typeof STEPS)[number];
/** The steps whose refusal the person is told: leaving goes on without an answer. */
export type AnsweredStep = Exclude<AsideStep, "leave">;

const REQUEST = new RegExp(`^aside/(.+)/(${STEPS.join("|")})$`, "u");

export function asideRequestId(question: string, step: AsideStep): string {
	return `aside/${question}/${step}`;
}

/** Whose question a request of DevHub's is about, and which of its requests; undefined for any other. */
export function asideRequestOf(
	id: unknown,
): { readonly question: string; readonly step: AsideStep } | undefined {
	const found = typeof id === "string" ? REQUEST.exec(id) : null;
	return found === null
		? undefined
		: { question: found[1]!, step: found[2] as AsideStep };
}
