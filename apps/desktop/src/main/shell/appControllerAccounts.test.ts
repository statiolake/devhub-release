/**
 * What `AppController` itself does for `[claude] accounts`. Its methods are
 * called on an object holding only what they read, over a real coordinator:
 * the whole controller needs Electron.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../ipc/appShell.js";
import type { Effect } from "../../model/coordinator.js";
import {
	AgentProfile,
	agentId,
	agentProfileId,
	workspaceId,
	workspaceLocation,
	displayPath,
} from "../../model/domain.js";
import {
	intentId,
	operationId,
	requestedAtPath,
	requestedLocation,
	type ProviderEvent,
	type UserIntent,
} from "../../model/intents.js";
import { coordinatorFor, scratchModel } from "../../model/testWorkspaces.js";
import { ClaudeAccounts } from "../agent/claudeAccounts.js";
import { AppController } from "./appController.js";

const WS = workspaceId("550e8400-e29b-41d4-a716-446655440000");
const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400a0");
const PROFILE = AgentProfile.create(
	agentProfileId("claude"),
	"Claude",
	"claude",
	"claude",
);

/** A coordinator with one Agent whose launch is under way, and its completion. */
function launching() {
	const coordinator = coordinatorFor(scratchModel());
	let ids = 0;
	let cursor = 0;
	const fresh = () =>
		`550e8400-e29b-41d4-a716-${(++ids).toString(16).padStart(12, "0")}`;
	const effects = (): Effect[] => {
		const read = coordinator.subscribeFrom(cursor);
		cursor = read.cursor;
		return read.events.flatMap(({ event }) =>
			event.kind === "effect" ? [event.effect] : [],
		);
	};
	const accept = (event: ProviderEvent) =>
		coordinator.acceptProviderEvent({ eventId: fresh() as never, event });
	const dispatch = (intent: UserIntent) =>
		coordinator.dispatchUser({
			intentId: intentId(fresh()),
			operationId: operationId(fresh()),
			intent,
		});
	let launch: Effect | undefined;
	const run = () => {
		for (let next = effects(); next.length > 0; next = effects())
			for (const effect of next) {
				const { kind } = effect;
				if (kind === "persist_state")
					accept({ type: "state_persisted", token: effect.token });
				else if (kind === "resolve_workspace_path")
					accept({
						type: "workspace_path_resolved",
						token: effect.token,
						location: workspaceLocation(
							requestedAtPath(effect.location, effect.location.path),
						),
						selectedPath: displayPath(effect.location.path),
					});
				else if (kind === "generate_workspace_id")
					accept({
						type: "workspace_id_generated",
						token: effect.token,
						workspaceId: WS,
					});
				else if (kind === "resolve_agent_profile")
					accept({
						type: "profile_resolution_completed",
						token: effect.token,
						workspaceId: WS,
						result: { kind: "resolved", profile: PROFILE },
					});
				else if (kind === "generate_agent_id")
					accept({
						type: "agent_id_generated",
						token: effect.token,
						workspaceId: WS,
						agentId: AGENT,
					});
				else if (kind === "launch_agent") launch = effect;
			}
	};
	dispatch({
		type: "open_folder",
		location: requestedLocation({ kind: "local", path: "/dev/project" }),
	});
	run();
	dispatch({
		type: "create_agent",
		workspaceId: WS,
		profileId: PROFILE.id,
		presentation: "full",
	});
	run();
	const finish = () => {
		if (launch?.kind !== "launch_agent") throw new Error("no launch");
		accept({
			type: "agent_launch_completed",
			token: launch.token,
			workspaceId: WS,
			agentId: AGENT,
			result: { kind: "started" },
		});
	};
	return {
		coordinator,
		finish,
		end: () => coordinator.subscribeFrom(cursor).cursor,
	};
}

/** An `AppController` that has only `fields`. */
function controller(fields: object) {
	return Object.assign(Object.create(AppController.prototype), fields);
}

describe("AppController and Claude accounts", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "devhub-accounts-"));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("keeps the account chosen while an Agent launches, and does not move it again", () => {
		const { coordinator, finish } = launching();
		const app = controller({ coordinator });
		const restart = vi.fn(async () => undefined);
		const notice = vi.fn();
		const accounts = new ClaudeAccounts({
			accounts: () =>
				["claude", "claude-b"].map((id) => ({
					id,
					name: id,
					configDir: join(dir, id),
				})),
			weeklyPercent: () => 100,
			records: app.loadAccountRecords(join(dir, "accounts.json")).records,
			files: { find: () => undefined, copy: () => undefined },
			restart,
			goOn: async () => undefined,
			now: () => 1000,
			log: () => undefined,
			notice,
			changed: () => undefined,
		});
		accounts.reading("claude", [
			{
				window: "5-hour",
				durationMinutes: 300,
				usedPercent: 100,
				resetsAt: 3_600_000,
			},
		]);
		expect(accounts.isOut("claude")).toBe(true);
		const agent = {
			agentId: AGENT,
			name: app.accountAgentName(AGENT),
			machine: "local",
			profile: "claude",
		};
		expect(agent.name).toBe("A new Agent");

		accounts.launchEnv(agent, undefined);
		finish();

		expect(accounts.movedTo(AGENT, "claude")).toBe("claude-b");
		accounts.observe({ ...agent, status: "idle", limitStop: undefined });
		expect(restart).not.toHaveBeenCalled();
		expect(notice).toHaveBeenCalledTimes(1);
	});

	it("sends the account and API billing with a snapshot a model event causes", () => {
		const { coordinator, finish, end } = launching();
		const cursor = end();
		finish();
		const sent: AppSnapshotWire[] = [];
		const app = controller({
			coordinator,
			cursor,
			draining: false,
			repositoryOf: () => undefined,
			homeOf: () => undefined,
			directOf: () => false,
			apiFallback: { onApi: () => true, askOf: () => undefined },
			claudeAccounts: { movedTo: () => "Claude (B)" },
			sendSnapshot: (snapshot: AppSnapshotWire) => sent.push(snapshot),
			projectionChanged: () => undefined,
			tellMemory: { observe: () => undefined },
			publishError: () => undefined,
			perform: async () => undefined,
			performEffect: async () => undefined,
			settle: () => undefined,
		});

		app.drain();

		const agents = sent.at(-1)?.workspaces.flatMap((one) => one.agents);
		expect(agents).toEqual([
			expect.objectContaining({ account: "Claude (B)", billing: "api" }),
		]);
	});
});
