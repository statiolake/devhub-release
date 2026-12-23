/** The model a Claude session runs, against those the CLI offers. */

import { sessionId } from "../../../../model/ids.js";
import { describe, expect, it } from "vitest";
import { configure, init, json } from "./adapter.testKit.js";
import { ClaudeAdapter } from "./adapter.js";
import { RESTART_MARK, resumeMark } from "../journalMarks.js";

describe("the model a session reports, against the models the handshake listed", () => {
	const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
	function listed(
		value: string,
		resolvedModel: string,
		efforts?: readonly string[],
	) {
		return {
			value,
			displayName: `${value} (label)`,
			description: "",
			resolvedModel,
			...(efforts === undefined ? {} : { supportedEffortLevels: efforts }),
		};
	}
	/** A CLI whose `model` setting is `opus[1m]` lists the 1M variant. */
	const WITH_1M = [
		listed("default", "claude-opus-5-5[1m]", EFFORTS),
		listed("opus[1m]", "claude-opus-5-5[1m]", EFFORTS),
		listed("sonnet", "claude-sonnet-5", EFFORTS),
		listed("haiku", "claude-haiku-4-5-20251001"),
	];
	/** One whose setting is plain `opus` lists no 1M variant. */
	const WITHOUT_1M = [
		listed("default", "claude-opus-5-5", EFFORTS),
		listed("opus", "claude-opus-5-5", EFFORTS),
		listed("sonnet", "claude-sonnet-5", EFFORTS),
		listed("haiku", "claude-haiku-4-5-20251001"),
	];

	/** Answer the `initialize` DevHub wrote with this list. */
	function answer(
		adapter: ClaudeAdapter,
		written: readonly string[],
		models: readonly unknown[],
	): void {
		for (const line of written) adapter.sent(line);
		const request = written
			.map((line) => JSON.parse(line))
			.find((line) => line.request?.subtype === "initialize");
		adapter.received(
			json({
				type: "control_response",
				response: {
					subtype: "success",
					request_id: request.request_id,
					response: { commands: [], models },
				},
			}),
		);
	}

	function started(models: readonly unknown[], model: string): ClaudeAdapter {
		const adapter = new ClaudeAdapter("boot");
		answer(adapter, adapter.opening(), models);
		adapter.received(init({ model }));
		return adapter;
	}

	it("is the listed choice that resolves to it, [1m] included, on a fresh start", () => {
		const { session } = started(WITH_1M, "claude-opus-5-5[1m]").transcript;
		expect(session.model.current).toBe("opus[1m]");
		expect(session.model.choices.map((choice) => choice.id)).toEqual([
			"default",
			"opus[1m]",
			"sonnet",
			"haiku",
		]);
		expect(session.effort).toEqual({
			current: undefined,
			choices: EFFORTS.map((level) => ({ id: level, label: level })),
		});
	});

	it("is a choice of its own when a resumed session keeps a [1m] model the list does not offer, with that model's effort levels", () => {
		// Started on a resumed session (`--resume`): the
		// session keeps its transcript's model, whatever the setting is.
		const { session } = started(WITHOUT_1M, "claude-opus-5-5[1m]").transcript;
		expect(session.model.current).toBe("claude-opus-5-5[1m]");
		expect(session.model.choices[0]).toEqual({
			id: "claude-opus-5-5[1m]",
			label: "claude-opus-5-5[1m]",
		});
		expect(session.model.choices.slice(1).map((choice) => choice.id)).toEqual([
			"default",
			"opus",
			"sonnet",
			"haiku",
		]);
		expect(session.effort).toEqual({
			current: undefined,
			choices: EFFORTS.map((level) => ({ id: level, label: level })),
		});
	});

	it("reads the same after /resume switches the CLI to a session on a model the list does not offer", () => {
		const adapter = started(WITHOUT_1M, "claude-opus-5-5");
		expect(adapter.transcript.session.model.current).toBe("opus");
		const step = adapter.received(resumeMark(sessionId("other")));
		answer(adapter, step.replies, WITHOUT_1M);
		adapter.received(
			init({ model: "claude-opus-5-5[1m]", session_id: "other" }),
		);
		const { session } = adapter.transcript;
		expect(session.model.current).toBe("claude-opus-5-5[1m]");
		expect(session.effort.choices.map((choice) => choice.id)).toEqual(EFFORTS);
		expect(session.effort.unchangeable).toBeUndefined();
	});

	it("takes the session's own model back with set_model, and reads it as the resume did", () => {
		const adapter = started(WITHOUT_1M, "claude-opus-5-5[1m]");
		const request = (line: string) => JSON.parse(line).request_id as string;
		const agreed = (line: string) =>
			adapter.received(
				json({
					type: "control_response",
					response: { subtype: "success", request_id: request(line) },
				}),
			);
		agreed(configure(adapter, "model", "opus")[0]!);
		expect(adapter.transcript.session.model.current).toBe("opus");
		expect(adapter.transcript.session.model.choices[0]?.id).toBe("default");
		const [back] = configure(adapter, "model", "claude-opus-5-5[1m]");
		expect(JSON.parse(back!).request).toEqual({
			subtype: "set_model",
			model: "claude-opus-5-5[1m]",
		});
		agreed(back!);
		const { session } = adapter.transcript;
		expect(session.model.current).toBe("claude-opus-5-5[1m]");
		expect(session.effort.choices.map((choice) => choice.id)).toEqual(EFFORTS);
	});

	it("says why the effort can't be changed for a model the list names in no form", () => {
		const { session } = started(WITHOUT_1M, "claude-opus-4-1").transcript;
		expect(session.model.current).toBe("claude-opus-4-1");
		expect(session.model.choices[0]).toEqual({
			id: "claude-opus-4-1",
			label: "claude-opus-4-1",
		});
		expect(session.effort.choices).toEqual([]);
		expect(session.effort.unchangeable).toContain("claude-opus-4-1");
	});

	it("reads every choice, and so the current one, by the full model name it resolves to, the value /model takes beside it when that differs", () => {
		const { session } = started(WITH_1M, "claude-opus-5-5[1m]").transcript;
		expect(session.model.choices).toEqual([
			{
				id: "default",
				label: "claude-opus-5-5[1m] (default)",
				detail: "default (label)",
				resolved: "claude-opus-5-5[1m]",
			},
			{
				id: "opus[1m]",
				label: "claude-opus-5-5[1m] (opus[1m])",
				detail: "opus[1m] (label)",
				resolved: "claude-opus-5-5[1m]",
			},
			{
				id: "sonnet",
				label: "claude-sonnet-5 (sonnet)",
				detail: "sonnet (label)",
				resolved: "claude-sonnet-5",
			},
			{
				id: "haiku",
				label: "claude-haiku-4-5-20251001 (haiku)",
				detail: "haiku (label)",
				resolved: "claude-haiku-4-5-20251001",
			},
		]);
		expect(
			session.model.choices.find(
				(choice) => choice.id === session.model.current,
			)?.label,
		).toBe("claude-opus-5-5[1m] (opus[1m])");
	});

	it("is the effort system/init says the session runs at, when the CLI says it", () => {
		const adapter = started(WITH_1M, "claude-opus-5-5[1m]");
		expect(adapter.transcript.session.effort.current).toBeUndefined();
		adapter.received(init({ model: "claude-opus-5-5[1m]", effort: "xhigh" }));
		expect(adapter.transcript.session.effort.current).toBe("xhigh");
		// A later init that does not say keeps what is known.
		adapter.received(init({ model: "claude-opus-5-5[1m]" }));
		expect(adapter.transcript.session.effort.current).toBe("xhigh");
	});

	it("is forgotten by a CLI started again with no --effort, which keeps the model: -p sets /effort for its process only", () => {
		const adapter = started(WITH_1M, "claude-opus-5-5[1m]");
		adapter.received(init({ model: "claude-opus-5-5[1m]", effort: "xhigh" }));
		expect(adapter.transcript.session.effort.current).toBe("xhigh");
		adapter.received(RESTART_MARK);
		expect(adapter.transcript.session.model.current).toBe("opus[1m]");
		expect(adapter.transcript.session.effort.current).toBeUndefined();
	});

	it("is the model and effort its command line starts it on, before the CLI names them on a first turn", () => {
		const adapter = new ClaudeAdapter("boot", {
			model: "sonnet",
			effort: "high",
		});
		answer(adapter, adapter.opening(), WITH_1M);
		expect(adapter.transcript.session.model.current).toBe("sonnet");
		expect(adapter.transcript.session.effort.current).toBe("high");
		// What the session then says it runs at wins.
		adapter.received(init({ model: "claude-sonnet-5", effort: "low" }));
		expect(adapter.transcript.session.effort.current).toBe("low");
		// A CLI started again starts on its --effort again.
		adapter.received(RESTART_MARK);
		expect(adapter.transcript.session.effort.current).toBe("high");
	});

	it("offers no effort, and says nothing, for a listed model that takes none", () => {
		const { session } = started(
			WITH_1M,
			"claude-haiku-4-5-20251001",
		).transcript;
		expect(session.model.current).toBe("haiku");
		expect(session.effort).toEqual({ current: undefined, choices: [] });
	});
});
