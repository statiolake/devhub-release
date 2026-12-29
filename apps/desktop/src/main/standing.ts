/**
 * What an act was decided on, held across what the act waits for. While
 * DevHub asks the person, a CLI or GitHub, the Agent, the task or the leader
 * it was decided on may close, end or be replaced. So the act does not keep
 * what it read before: it keeps the look that reads it (`look`), which gives
 * the thing as it is now, and throws what becomes of the act where it no
 * longer stands:
 *
 * - asked for by somebody: a `Refusal` (a `ConversationRefused`), in the
 *   words they read;
 * - DevHub's own, which nobody waits for: `LetGo`, which ends it silently
 *   (`unlessLetGo`).
 */
export interface StandingAct<T> {
	/**
	 * `given`, what the act waited for, looked behind: `x.after(await …)`. The
	 * look is in the turn that goes on, with nothing between it and what the
	 * act does next, so of two that waited for the same only the first goes on
	 * where one alone may.
	 */
	readonly after: <R>(given: R) => R;
	/** The thing as it is now; throws where the act no longer stands. */
	readonly look: () => T;
}

/** The act stands from here on, by `look`: asked at once, and after every wait. */
export function standing<T>(look: () => T): StandingAct<T> {
	look();
	return {
		after: (given) => {
			look();
			return given;
		},
		look,
	};
}

/** What the act was for is over, and nobody waits to hear of it. */
export class LetGo extends Error {
	constructor() {
		super("let go: what it was for is over");
		this.name = "LetGo";
	}
}

/** `act`, ended silently where it was let go (`LetGo`); any other failure is its own. */
export async function unlessLetGo(act: () => Promise<void>): Promise<void> {
	try {
		await act();
	} catch (error: unknown) {
		if (!(error instanceof LetGo)) throw error;
	}
}
