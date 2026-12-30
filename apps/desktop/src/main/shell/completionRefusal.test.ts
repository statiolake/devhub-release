import { anAgentId, anOperationId } from "../../model/ids.testKit.js";
import { agentRefusal } from "../../model/requestRefusals.js";
import { describe, expect, it } from "vitest";
import { InvariantViolation } from "../../model/invariant.js";
import {
	StaleCompletion,
	operationToken,
	type ProviderEvent,
} from "../../model/intents.js";
import {
	errorWire,
	errorWireAt,
	NamedFailure,
	withDetail,
} from "../../model/failure.js";
import { completionRefusal } from "./completionRefusal.js";
import { bothRead } from "../../model/refusal.js";

const token = operationToken(
	anOperationId("550e8400-e29b-41d4-a716-000000000001"),
	1,
);

const words = withDetail(
	errorWireAt("workspace_unavailable"),
	"/src/api could not be opened as a workspace: not a directory",
);

const failed: ProviderEvent = {
	kind: "operation_failed",
	token,
	failure: words,
};

const launched: ProviderEvent = {
	kind: "agent_launch_completed",
	token,
	agentId: anAgentId("550e8400-e29b-41d4-a716-000000000003"),
	result: {
		kind: "failed",
		code: "tmux_command_failed",
		reason: bothRead("no tmux"),
	},
};

const launchRefusal = agentRefusal({
	code: "tmux_command_failed",
	reason: bothRead("no tmux"),
});

function rejectionWire(refusal: ReturnType<typeof completionRefusal>) {
	if (refusal.kind !== "answer") throw new Error("expected an answer");
	return errorWire(refusal.rejection);
}

describe("a completion the coordinator refused", () => {
	it("is not drawn again when failOperation already drew it at its subject", () => {
		const refusal = completionRefusal(failed, new NamedFailure(words));
		expect(refusal).toMatchObject({ kind: "answer" });
		expect(refusal).not.toHaveProperty("publish");
		// The request reads the words that were drawn, marked as drawn.
		expect(rejectionWire(refusal)).toEqual({ ...words, reported: true });
	});

	it("is drawn once when nothing has drawn it, and the request is told so", () => {
		const refusal = completionRefusal(launched, launchRefusal);
		const drawn = errorWire(launchRefusal);
		expect(refusal).toMatchObject({ kind: "answer", publish: drawn });
		expect(rejectionWire(refusal)).toEqual({ ...drawn, reported: true });
	});

	it("is not drawn again when the coordinator says it is said already", () => {
		const said = { ...errorWire(launchRefusal), reported: true as const };
		const refusal = completionRefusal(launched, new NamedFailure(said));
		expect(refusal).not.toHaveProperty("publish");
		expect(rejectionWire(refusal)).toEqual(said);
	});

	it("is whoever asked for the worktree's to say, in the words it was refused in", () => {
		const refused = {
			kind: "workspace_path_unresolved",
			token,
			failure: errorWire(launchRefusal),
			reason: "not to be had",
		} as const;
		expect(
			completionRefusal({ ...refused, askerSays: true }, launchRefusal),
		).toEqual({ kind: "answer", rejection: launchRefusal });
		expect(completionRefusal(refused, launchRefusal)).toHaveProperty("publish");
	});

	it("is only refused, undrawn, when it answers an operation something newer settled", () => {
		const stale = new StaleCompletion(token.operationId);
		expect(completionRefusal(launched, stale)).toEqual({
			kind: "answer",
			rejection: stale,
		});
	});

	it("stops the process when it answers an operation never started", () => {
		expect(
			completionRefusal(
				failed,
				new InvariantViolation("an operation never started was completed"),
			),
		).toEqual({ kind: "crash" });
	});
});
