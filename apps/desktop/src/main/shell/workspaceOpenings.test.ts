/**
 * The two moments of a Workspace asked for (`workspaceOpenings.ts`): in the
 * model, and open. Against the coordinator itself; what answers for the
 * machine is this file.
 */

import { describe, expect, it, vi } from "vitest";
import { sidebarWorkspaces } from "../../model/sidebarOrder.js";
import type { Effect } from "../../model/coordinator.js";
import { agentId, workspaceId } from "../../model/ids.js";
import { workspaceLocation } from "../../model/location.js";
import {
	confirmationId,
	operationId,
	requestedLocation,
	type IntentOutcome,
	type OperationId,
	type ProviderEvent,
	type UserIntent,
} from "../../model/intents.js";
import { errorWire, namedFailureAt } from "../../model/failure.js";
import {
	coordinatorFor,
	localWorkspace,
	scratchModel,
	wireOf,
} from "../../model/workspaces.testKit.js";
import { PortFailure } from "../terminal/ports.js";
import type { BoardNotice } from "./noticeBoard.js";
import { WorkspaceOpenings } from "./workspaceOpenings.js";

const WS_A = workspaceId("550e8400-e29b-41d4-a716-446655440000");
const WS_B = workspaceId("550e8400-e29b-41d4-a716-446655440001");
const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400a0");
const at = (path: string) =>
	requestedLocation({ kind: "ssh", host: "build.example.com", path });

const operationAt = (count: number) =>
	operationId(
		`550e8400-e29b-41d4-a716-${count.toString(16).padStart(12, "0")}`,
	);

function setup() {
	const ids = [WS_A, WS_B];
	const coordinator = coordinatorFor(scratchModel(), {
		workspaceId: () => ids.shift() ?? WS_B,
		agentId: () => AGENT,
		confirmationId: () =>
			confirmationId("550e8400-e29b-41d4-a716-4466554400c0"),
	});
	let operations = 0;
	const waiting = new Map<OperationId, PromiseWithResolvers<IntentOutcome>>();
	const effects: Effect[] = [];
	const take = () => {
		for (const event of coordinator.take())
			if (event.kind === "effect") effects.push(event.effect);
	};
	const accept = (id: OperationId, event: ProviderEvent) => {
		const waiter = waiting.get(id);
		try {
			waiter?.resolve(coordinator.acceptProviderEvent(event));
		} catch (error) {
			waiter?.reject(error);
		}
		take();
	};
	const notices: BoardNotice[] = [];
	const snapshot = () => wireOf(coordinator.model, coordinator.readiness);
	const rows = () => sidebarWorkspaces(snapshot()).rows.map((row) => row.id);
	const dispatched: UserIntent[] = [];
	const openings = new WorkspaceOpenings({
		model: () => coordinator.model,
		dispatch: async (intent, began) => {
			dispatched.push(intent);
			operations += 1;
			const id = operationAt(operations);
			const outcome = coordinator.dispatchUser(intent, id);
			began?.(id);
			take();
			if (outcome.kind !== "deferred") return outcome;
			const waiter = Promise.withResolvers<IntentOutcome>();
			waiting.set(id, waiter);
			return waiter.promise;
		},
		rowOf: (operation) => coordinator.rowOf(operation),
		repositoryOf: () => undefined,
		directOf: () => false,
		keyboard: { inSidebar: false },
		dispatchOwn: (intent) => {
			operations += 1;
			coordinator.dispatchUser(intent, operationAt(operations));
			take();
		},
		labelOf: () => "api",
		report: (notice) => notices.push(notice),
	});
	/** The machine answers what it was last asked. */
	const answer = (path: string | undefined) => {
		const effect = effects.findLast(
			(one) => one.kind === "resolve_workspace_path",
		);
		if (effect?.kind !== "resolve_workspace_path") throw new Error("not asked");
		const { token } = effect;
		accept(
			token.operationId,
			path === undefined
				? {
						type: "workspace_path_unresolved",
						token,
						failure: namedFailureAt("workspace_unavailable", "no such folder")
							.wire,
						reason: "no such folder",
					}
				: {
						type: "workspace_path_resolved",
						token,
						location: workspaceLocation(at(path)),
					},
		);
	};
	const leave = () => {
		coordinator.model.selectContext({
			kind: "workspace",
			workspaceId: coordinator.model.scratchWorkspaceId,
		});
	};
	return {
		model: coordinator.model,
		openings,
		answer,
		leave,
		notices,
		rows,
		dispatched,
		effects,
	};
}

describe("a Workspace asked for", () => {
	it("is in the model before its machine answers, and open once it has", async () => {
		const { openings, answer, model, rows } = setup();
		// Where its name would put it (`api`) is above both.
		const [first, second] = ["/dev/first", "/dev/second"].map((path) => {
			const workspace = localWorkspace(path);
			model.addWorkspace(workspace);
			return workspace.id;
		});
		model.selectContext({ kind: "workspace", workspaceId: first! });
		const asked = await openings.ask(
			{ location: at("/srv/api"), byPerson: true },
			"below-selection",
		);
		expect(asked.id).toBe(WS_A);
		expect(model.workspace(WS_A)?.opened).toBe(false);
		// Under the row it was asked for from.
		expect(rows()).toEqual([first, WS_A, second]);
		const place = openings.launchPlace(WS_A);
		answer("/srv/api");
		expect(await asked.opened).toBe(WS_A);
		expect(await place).toMatchObject({ id: WS_A, root: "/srv/api" });
	});

	it("asked for twice opens once, for both", async () => {
		const { openings, answer, effects } = setup();
		const one = await openings.ask({ location: at("/srv/api") });
		const two = await openings.ask({ location: at("/srv/api") });
		expect(two.id).toBe(one.id);
		answer("/srv/api");
		expect(await Promise.all([one.opened, two.opened])).toEqual([WS_A, WS_A]);
		expect(
			effects.filter((effect) => effect.kind === "resolve_workspace_path"),
		).toHaveLength(1);
	});

	it("that turns out to be another gives that one, to an Agent of it too", async () => {
		const { openings, answer } = setup();
		await openings.ask({ location: at("/srv/api") });
		answer("/srv/api");
		const link = await openings.ask({ location: at("/srv/link") });
		expect(link.id).toBe(WS_B);
		const place = openings.launchPlace(WS_B);
		answer("/srv/api");
		expect(await link.opened).toBe(WS_A);
		expect(await place).toMatchObject({ id: WS_A, root: "/srv/api" });
	});

	it("that could not be opened refuses whoever waits, and an Agent's launch with the reason", async () => {
		const { openings, answer, model } = setup();
		const asked = await openings.ask({ location: at("/srv/api") });
		const launch = openings.launchPlace(WS_A).catch((error: unknown) => error);
		answer(undefined);
		const refusal = await asked.opened.catch((error: unknown) => error);
		expect(errorWire(refusal)).toMatchObject({
			code: "workspace_unavailable",
			detail: "no such folder",
			reported: true,
		});
		expect(await launch).toBeInstanceOf(PortFailure);
		expect(model.workspace(WS_A)?.state).toEqual({
			kind: "failed",
			detail: "no such folder",
		});
		// Asked of it later, the same.
		await expect(openings.whenOpened(WS_A)).rejects.toMatchObject({
			wire: { detail: "no such folder" },
		});
	});
});

describe("how a Workspace asked for ends", () => {
	it("is said by a notice only to a person who is somewhere else, once", async () => {
		const { openings, answer, leave, notices } = setup();
		const here = await openings.ask({ location: at("/srv/api") });
		openings.sayEnd(here);
		answer("/srv/api");
		await here.opened;
		expect(notices).toEqual([]);

		const away = await openings.ask({ location: at("/srv/web") });
		openings.sayEnd(away);
		openings.sayEnd(away);
		leave();
		answer("/srv/web");
		await away.opened;
		await vi.waitFor(() => {
			expect(notices).toMatchObject([
				{ level: "info", summary: "api を開きました。" },
			]);
		});
	});

	it("says why it is not open, and tries it again with the Agents that waited for it", async () => {
		const { openings, answer, leave, notices, dispatched, model } = setup();
		const asked = await openings.ask({ location: at("/srv/api") });
		openings.sayEnd(asked);
		leave();
		answer(undefined);
		await asked.opened.catch(() => undefined);
		await vi.waitFor(() => {
			expect(notices).toMatchObject([
				{ summary: "api を開けませんでした。", detail: "no such folder" },
			]);
		});
		dispatched.length = 0;
		openings.again(WS_A);
		expect(dispatched).toEqual([
			{ type: "retry_workspace", workspaceId: WS_A },
		]);
		expect(model.workspace(WS_A)?.state).toEqual({ kind: "under_way" });
		// Pressed twice, it is tried once.
		openings.again(WS_A);
		expect(dispatched).toHaveLength(1);
	});
});
