/**
 * "Over here" — said by the window, not by a page inside it.
 *
 * An Agent that has said something the person has not read is worth an
 * interruption, and the interruption has to be visible from across a desk and
 * from outside the app, which nothing drawn in the page is.
 *
 * So the signal is on the window, as the one standing mark every other
 * application uses:
 *
 * - **A Dock badge** while anything is waiting. It is visible whether or not
 *   DevHub is the front application and whether or not its window is on
 *   screen at all. On Linux it is the launcher
 *   count (`app.setBadgeCount`), where the desktop shows one.
 *
 * Nothing moves or flashes: neither a critical Dock bounce nor Linux's urgency
 * hint (`flashFrame`), which are too noisy for an Agent that has simply
 * finished. The event itself — a
 * notification and a sound — is `agentNotifications.ts` for the person's own
 * Agents and `escalationNotifications.ts` for what the orchestrator asks.
 *
 * The retract rule is unchanged and is still one rule computed in one place:
 * the signal holds while some Agent is unread. Coming to it reads it, which
 * clears the flag, which takes the signal away — so there is nothing to keep in step and no way for it to outlive its
 * reason.
 */

import type { DirectOf } from "../../model/drawnOrder.js";
import { electron } from "../electron.js";
import type { AppModel } from "../../model/appModel.js";
import { unreadByPerson } from "../../model/sidebarOrder.js";

/**
 * Whether anything is waiting for the person: an Agent of theirs is unread.
 * One they are looking at is not (`AppModel.isAgentVisible`), so nothing here
 * asks where they are.
 */
export function owedLook(
	model: Pick<AppModel, "agents">,
	directOf: DirectOf,
): boolean {
	return model.agents.some(
		(agent) => unreadByPerson(agent, directOf(agent.id)) !== undefined,
	);
}

/** As much of the Dock as this needs, so a test can be the other half. */
export interface AttentionDock {
	setBadge(text: string): void;
}

/**
 * The mark on the Dock icon.
 *
 * A bullet rather than a count. A number would have to mean something — unread
 * Agents? unread messages? — and DevHub knows only that at least one Agent has
 * something the person has not read, which is exactly one fact and is what the
 * glow said too.
 */
const BADGE = "●";

/**
 * The signal, as a state rather than as a pair of events.
 *
 * Told everything that can change the answer, and idempotent, so nothing has
 * to work out whether it is the call that turns it on. That is the same shape
 * `PickerView.reposition` has, and for the same reason: an attention signal
 * raised by an event and retracted by a different event is two rules that can
 * disagree, and the one that survives a disagreement is the one that leaves
 * a badge on nothing.
 */
export class WindowAttention {
	private wanted = false;
	private badged = false;

	constructor(private readonly dock: AttentionDock) {}

	/** The model moved: something may now be waiting (`owedLook`), or may not be. */
	observe(owed: boolean): void {
		this.wanted = owed;
		this.apply();
	}

	private apply(): void {
		if (this.wanted === this.badged) return;
		this.dock.setBadge(this.wanted ? BADGE : "");
		this.badged = this.wanted;
	}
}

/**
 * The real Dock, or the Linux launcher's count.
 *
 * `app.dock` is macOS only, and takes the bullet. Elsewhere the badge is a
 * count, and Electron sets it where the desktop has a launcher that shows one
 * (Unity's protocol); one Agent or more waiting is `1`, as the bullet is one
 * fact. Nothing here bounces or flashes the window.
 */
export function platformDock(): AttentionDock {
	const dock = electron.app.dock;
	if (dock) return { setBadge: (text) => dock.setBadge(text) };
	return {
		setBadge: (text) => {
			electron.app.setBadgeCount(text === "" ? 0 : 1);
		},
	};
}
