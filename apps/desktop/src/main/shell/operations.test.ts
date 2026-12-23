/**
 * The one queue of operations (`operations.ts`): what a round drained does,
 * asking a request again from the notice its failure was drawn as, and the
 * effects under way that a quit waits for.
 */

import { InvariantViolation } from "../../model/invariant.js";
import { Refusal } from "../../model/refusal.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
	AppCoordinator,
	CoordinatorEvent,
	Effect,
} from "../../model/coordinator.js";
import { agentId } from "../../model/ids.js";
import {
	StaleCompletion,
	operationId,
	type OperationId,
	type ProviderEvent,
} from "../../model/intents.js";
import { errorWireAt, NamedFailure } from "../../model/failure.js";
import { quietNotices } from "./notices.testKit.js";
import { Operations, type OperationsPorts } from "./operations.js";
import type { SecretsWiring } from "./secretsWiring.js";
import { fakeOf } from "../../model/fake.testKit.js";

const LAUNCHED = agentId("550e8400-e29b-41d4-a716-4466554400a0");

/** Operations over a coordinator that says only what a test has it say. */
function world(
	ports: Partial<OperationsPorts> = {},
	ownTime = true,
	refuse: () => void = () => undefined,
) {
	const emitted: CoordinatorEvent[] = [];
	const refusal = { of: undefined as unknown };
	const coordinator = fakeOf<AppCoordinator>("AppCoordinator", {
		take: () => emitted.splice(0),
		dispatchUser: (_intent: unknown, operationId: OperationId) => {
			refuse();
			return { kind: "deferred", operationId };
		},
		acceptProviderEvent: () => {
			throw refusal.of;
		},
		hasOwnTime: () => ownTime,
		agentOf: () => LAUNCHED,
		hasPending: () => true,
	});
	const notices = quietNotices();
	const operations = new Operations({
		coordinator,
		notices,
		secrets: {} as SecretsWiring,
		waitsForTrust: () => false,
		moved: () => undefined,
		perform: () => Promise.resolve(),
		...ports,
	});
	/** A request main carries out until `failure` ends it, drawn when main draws it. */
	const failing = (failure: unknown): Promise<unknown> => {
		let begun: OperationId | undefined;
		const asked = operations.dispatch(
			{ type: "note_interaction" },
			(operation) => {
				begun = operation;
			},
		);
		refusal.of = failure;
		operations.accept({
			type: "state_persisted",
			token: { operationId: begun },
		} as unknown as ProviderEvent);
		return asked;
	};
	const effect = (kind: Effect["kind"]) => {
		emitted.push({ kind: "effect", effect: { kind } as Effect });
	};
	return {
		operations,
		notices,
		board: notices.board,
		failing,
		emitted,
		effect,
	};
}

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("an intent the model refuses on the spot", () => {
	const refused = (refusal: Error = new Refusal("それはできません。")) =>
		world({}, true, () => {
			throw refusal;
		});

	it("of DevHub's own is thrown to whoever goes on from it, or said once", () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const { operations, board } = refused();
		expect(() => {
			operations.apply({ type: "note_interaction" });
		}).toThrow("それはできません。");
		expect(board.toasts()).toEqual([]);
		operations.dispatchOwn({ type: "note_interaction" });
		expect(board.toasts().map((one) => one.summary)).toEqual([
			"DevHub の内部処理はできませんでした。",
		]);
	});

	it("is a named failure to who waits, whatever it was and whenever it came", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const onTheSpot = refused(new InvariantViolation("no such operation"));
		await expect(
			onTheSpot.operations.dispatch({ type: "note_interaction" }),
		).rejects.toBeInstanceOf(NamedFailure);
		await expect(
			world().failing(
				new StaleCompletion(
					operationId("550e8400-e29b-41d4-a716-446655440001"),
				),
			),
		).rejects.toBeInstanceOf(NamedFailure);
	});

	it("that somebody waits for is drawn once: said again by who hands it on, it is not drawn again", async () => {
		const { operations, board, notices } = refused();
		await operations
			.dispatch({ type: "note_interaction" })
			.catch(notices.sayFailure("何かの処理"));
		expect(board.toasts().map((one) => one.detail)).toEqual([
			"それはできません。",
		]);
	});
});

describe("a launch that waits for the person's trust", () => {
	it("is given its time only once that Agent waits no more, whoever else does", async () => {
		vi.useFakeTimers();
		const waiting = new Set<string>([LAUNCHED]);
		const { operations } = world(
			{ waitsForTrust: (id) => waiting.has(id) },
			false,
		);
		let ended = false;
		const asked = operations
			.dispatch({ type: "note_interaction" })
			.catch((error: unknown) => {
				ended = true;
				return error;
			});
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(ended).toBe(false);
		waiting.delete(LAUNCHED);
		waiting.add("another");
		await vi.advanceTimersByTimeAsync(3_600_000);
		expect(ended).toBe(true);
		expect(await asked).toBeInstanceOf(NamedFailure);
	});
});

describe("a round drained", () => {
	it("tells the followers once that the model moved, before the effects begin", () => {
		const did: string[] = [];
		const { operations, emitted, effect } = world({
			moved: () => did.push("moved"),
			perform: (one) => {
				did.push(one.kind);
				return Promise.resolve();
			},
		});
		const moved = { kind: "snapshot" } as unknown as CoordinatorEvent;
		effect("persist_state");
		emitted.push(moved, moved);
		operations.apply({ type: "note_interaction" });
		expect(did).toEqual(["moved", "persist_state"]);
	});

	it("says an effect that fails once while it fails", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		let fails = true;
		const { operations, board, effect } = world({
			perform: () =>
				fails ? Promise.reject(new Error("no disk")) : Promise.resolve(),
		});
		const again = () => {
			effect("persist_state");
			operations.apply({ type: "note_interaction" });
		};
		again();
		again();
		await vi.waitFor(() => {
			expect(board.toasts()).toHaveLength(1);
		});
		fails = false;
		again();
		await vi.waitFor(() => {
			expect(board.toasts()).toEqual([]);
		});
	});
});

/**
 * 再試行 on an open from the picker: hung on the notice main drew its failure
 * as, and asking the same request again.
 */
describe("an open the person asked for, that failed", () => {
	const refused = () => new NamedFailure(errorWireAt("workspace_unavailable"));

	it("offers 再試行 on the notice its failure was drawn as, which asks it again", async () => {
		const { operations, board, failing } = world();
		const request = vi.fn((): Promise<unknown> => failing(refused()));
		await expect(operations.askedAgain(request)).rejects.toBeInstanceOf(
			NamedFailure,
		);
		const [toast] = board.toasts();
		expect(toast?.actions).toEqual([{ label: "再試行" }]);
		request.mockImplementation(() => Promise.resolve());
		board.act(toast?.id ?? -1, 0);
		expect(request).toHaveBeenCalledTimes(2);
		// The notice it was on went with the press.
		expect(board.toasts()).toEqual([]);
	});

	it("draws a retry's failure like the first, with a 再試行 of its own", async () => {
		const { operations, board, failing } = world();
		const request = vi.fn(() => failing(refused()));
		await expect(operations.askedAgain(request)).rejects.toBeInstanceOf(
			NamedFailure,
		);
		board.act(board.toasts()[0]?.id ?? -1, 0);
		await vi.waitFor(() => {
			expect(board.toasts().map((toast) => toast.actions)).toEqual([
				[{ label: "再試行" }],
			]);
		});
		expect(request).toHaveBeenCalledTimes(2);
	});

	it("says a retry's failure nothing drew, so it never fails in silence", async () => {
		const { operations, board, failing } = world();
		const request = vi.fn(() => failing(refused()));
		await expect(operations.askedAgain(request)).rejects.toBeInstanceOf(
			NamedFailure,
		);
		request.mockImplementation(() =>
			Promise.reject(new Error("the host is gone")),
		);
		board.act(board.toasts()[0]?.id ?? -1, 0);
		await vi.waitFor(() => {
			// The cause is the program's own words: copied, not drawn.
			expect(
				board.toasts().map((toast) => [toast.summary, toast.actions]),
			).toEqual([
				[
					"開く操作の再試行に失敗しました。",
					[{ label: "詳細をコピー", copies: true }],
				],
			]);
		});
	});

	it("offers nothing for a failure main did not draw: that is the page's to say", async () => {
		const { operations, board } = world();
		await expect(
			operations.askedAgain(() => Promise.reject(new Error("refused"))),
		).rejects.toThrow("refused");
		expect(board.history()).toEqual([]);
	});
});

describe("the effects under way at the quit", () => {
	it("are waited for until none is, including one an ending effect started", async () => {
		vi.useFakeTimers();
		const lasts: Partial<Record<Effect["kind"], number>> = {
			launch_agent: 100,
			persist_state: 300,
		};
		const { operations, effect } = world({
			perform: ({ kind }) =>
				new Promise((resolve) => {
					setTimeout(() => {
						// The first, ending, moves the model: its save starts as it ends.
						if (kind === "launch_agent") {
							effect("persist_state");
							operations.apply({ type: "note_interaction" });
						}
						resolve();
					}, lasts[kind]);
				}),
		});
		effect("launch_agent");
		operations.apply({ type: "note_interaction" });
		let ended = false;
		const waiting = operations.effectsEnded(1_000).then(() => {
			ended = true;
		});
		await vi.advanceTimersByTimeAsync(150);
		expect(ended).toBe(false);
		await vi.advanceTimersByTimeAsync(300);
		await waiting;
		expect(ended).toBe(true);
	});

	it("are named when they outlast the wait, and left running", async () => {
		vi.useFakeTimers();
		const warned = vi
			.spyOn(console, "warn")
			.mockImplementation(() => undefined);
		const { operations, effect } = world({
			perform: () => new Promise(() => undefined),
		});
		effect("launch_agent");
		operations.apply({ type: "note_interaction" });
		const waiting = operations.effectsEnded(1_000);
		await vi.advanceTimersByTimeAsync(1_000);
		await waiting;
		expect(String(warned.mock.calls[0]?.[0])).toBe(
			"[devhub] quit: launch_agent ×1 still under way after 1000 ms; left to end with the runtimes",
		);
	});
});
