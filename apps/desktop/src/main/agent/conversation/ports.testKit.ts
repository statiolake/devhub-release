/** What a conversation is made of in a test (`ConversationPorts`): of a port the test is not about, one that does nothing. */

import { SYSTEM_CLOCK } from "../../../model/clock.js";
import type { AsidePorts } from "./aside.js";
import {
	AgentConversation,
	type ConversationPorts,
	type ConversationSettings,
} from "./conversation.js";
import type { GoalJudge } from "./goalKeeper.js";
import type { HeldKeeping } from "./heldMessages.js";
import { RESUME_OFF } from "./limitResume.testKit.js";
import { SLEEP_OFF } from "./sleepPlan.js";
import { ClaudeAdapter } from "./claude/adapter.js";

/** A conversation that keeps its held messages nowhere but in memory: a test's. */
export const HELD_IN_MEMORY: HeldKeeping = {
	kept: [],
	keep: () => Promise.resolve(),
};

/** Where nothing can start one: a conversation made with no way to. */
export const NO_FORK: AsidePorts = {
	fork: () =>
		Promise.reject(new Error("this conversation was given no way to fork")),
};

/** For a conversation nothing asks for a goal: none can be started. */
export const NO_GOAL_JUDGE: GoalJudge = {
	ready: () =>
		Promise.reject(new Error("this conversation was given nobody to judge")),
	ask: () =>
		Promise.reject(new Error("this conversation was given nobody to judge")),
};

/** A conversation on `host`; `settings` are those that are not off. */
export function conversationWith(
	given: Pick<ConversationPorts, "host" | "adapter"> &
		Partial<Omit<ConversationPorts, "settings">> & {
			readonly settings?: () => Partial<ConversationSettings>;
		},
): AgentConversation {
	return new AgentConversation({
		host: given.host,
		adapter: given.adapter,
		publish: given.publish ?? (() => undefined),
		changed: given.changed ?? (() => undefined),
		used: given.used ?? (() => undefined),
		clock: given.clock ?? SYSTEM_CLOCK,
		held: given.held ?? HELD_IN_MEMORY,
		asides: given.asides ?? NO_FORK,
		judge: given.judge ?? NO_GOAL_JUDGE,
		orchestrators: given.orchestrators ?? (() => false),
		mayWrite: given.mayWrite ?? (async () => undefined),
		settings: () => ({
			limitResume: RESUME_OFF,
			sleep: SLEEP_OFF,
			goal: { maxChecks: 30 },
			loop: { maxRuns: 100, maxDays: 7 },
			...given.settings?.(),
		}),
	});
}

/** A Claude's conversation on `host`: `boot` names this start of DevHub in the ids it asks by. */
export const claudeOn = (
	host: ConversationPorts["host"],
	boot = "boot-a",
): AgentConversation =>
	conversationWith({ host, adapter: new ClaudeAdapter(boot) });
