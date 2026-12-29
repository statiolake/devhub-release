/** Events, and a dispatcher with what it sent, for the tests of both. */

import { type AgentId } from "../../model/ids.js";
import { anAgentId } from "../../model/ids.testKit.js";
import { taskId, type GateId } from "../../model/orchestrationIds.js";
import { dispatcherIn } from "./events.fixture.js";
import { DEFAULT_ORCHESTRATOR } from "../../model/config.testKit.js";
import { subjectKey } from "../../model/subject.js";
import type { OrchestratorEvent, StateEvent } from "./events.js";

export const AGENT = {
	id: anAgentId("a1b2c3d4-0000-4000-8000-000000000000"),
	name: "API fix",
};
export const ORCH = anAgentId("0rc4e57r-0000");

export function needsActionIssue(): OrchestratorEvent {
	return {
		type: "agent.untasked",
		agent: AGENT,
		text: "どのタスクにも紐づいていない",
		conditions: [],
	};
}

export function needsActionTask(): OrchestratorEvent {
	return {
		type: "gate.check",
		text: "満たされていますか？",
		conditions: [],
	};
}

export const TASK = { id: taskId(7), title: "ログイン修正" };

export function world(
	options: {
		events?: readonly string[];
		event_prompt?: string;
		init_prompt?: string;
		interval?: string;
		/** `state_resend`; absent: off. */
		resend?: string;
		orchestrator?: () => AgentId | undefined;
		mode?: "full" | "saving" | "off";
		/** Offered each delivery first (a fork); true: it took it. */
		forward?: (texts: readonly string[]) => boolean;
		/** Which events are about a pinned task. */
		pinned?: (event: OrchestratorEvent) => boolean;
	} = {},
) {
	const sent: string[] = [];
	/** The events handed to the leader's turns (`forward`), in order. */
	const handed: OrchestratorEvent[] = [];
	const state = { now: 1_000_000 };
	const dispatcher = dispatcherIn({
		orchestrator: options.orchestrator ?? (() => ORCH),
		settings: () => ({
			event_prompt: options.event_prompt ?? "handle: {EVENT}",
			init_prompt: options.init_prompt,
			permissions: [],
			events: options.events ?? DEFAULT_ORCHESTRATOR.events,
			...(options.resend === undefined ? {} : { state_resend: options.resend }),
		}),
		deliver: (_agent, text) => {
			sent.push(text);
			return { kind: "written", written: 0 };
		},
		...(options.mode === undefined ? {} : { mode: options.mode }),
		forward: (_agent, texts, events) => {
			handed.push(...events);
			if (options.forward?.(texts) !== true) sent.push(...texts);
		},
		...(options.pinned === undefined ? {} : { pinned: options.pinned }),
		now: () => state.now,
	});
	/** Move the clock: nothing is armed, there is nothing to run. */
	const advance = (ms: number) => {
		state.now += ms;
	};
	return { dispatcher, sent, handed, state, advance };
}

/** The gates due a check, each row's text its line. */
export function gateCheck(
	gates: readonly { readonly id: GateId; readonly line?: string }[],
	text = "満たされていますか？",
): StateEvent {
	return {
		type: "gate.check",
		text,
		conditions: gates.map(({ id, line = `gate=${String(id)}` }) => ({
			subject: subjectKey({ kind: "gate", id }),
			kind: "gate_check",
			marks: "slot 0",
			text: line,
		})),
	};
}
