/**
 * Going on with a turn a failure stopped (`turnStop`), once its CLI was
 * started again for what the person mended (`AgentConversation.restart`). It
 * decides nothing by itself and keeps nothing: a restart has it go on, once,
 * while the conversation stands stopped there still.
 */

import {
	resumeAfterStopMessage,
	type TurnStop,
} from "../../../model/conversationReadings.js";
import { ConversationRefused } from "./failures.js";
import { HostLinkFailure } from "./hostFailure.js";
import { Keeper } from "./keeper.js";
import { wordsWhileStopped } from "./limitResume.js";

export class AfterStop extends Keeper {
	protected readonly origin = "after-stop";
	protected readonly shows = undefined;

	look(): void {}

	protected halt(): void {}

	/**
	 * Have the words said that go on with `stopped`. `now` settles once they
	 * would have been written, were it their turn: whoever restarted the CLI is
	 * told of a write that failed at once, and does not wait for a turn to come.
	 */
	async goOn(stopped: TurnStop, now: () => Promise<void>): Promise<void> {
		// A CLI that stopped again at its start (Codex reads its account first)
		// takes none: its stop stands, said as before.
		if (this.ports.transcript().state.phase === "broken") return;
		let waits = false;
		const over = this.say(
			wordsWhileStopped(
				this.ports.transcript,
				resumeAfterStopMessage(stopped.kind),
			),
		).catch((error: unknown) => {
			// Nothing was written, so the stop stands, and is still said.
			if (error instanceof ConversationRefused) return;
			if (!waits || !(error instanceof HostLinkFailure)) throw error;
			console.error(
				"[devhub] the words that go on after a stop were not sent:",
				error.message,
			);
		});
		await Promise.race([over, now()]);
		waits = true;
	}
}
