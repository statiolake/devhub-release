/**
 * The window's opens that go on to an Agent (`openFolder`'s `for-agent`):
 * a closed place brought back (`Cmd+Q Shift+T`, Recently Closed, a link to a
 * closed Agent) and a session resumed in another worktree from the agent
 * picker or `/resume`. Each is the person's own open, so the Workspace is
 * one of their rows. Its methods are called
 * on an object holding only what they read, over a real coordinator and a
 * real folder: the whole controller needs Electron.
 */

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sidebarWorkspaces } from "../../ipc/appShell.js";
import type { Effect } from "../../model/coordinator.js";
import {
	displayPath,
	workspaceId,
	workspaceLocation,
} from "../../model/domain.js";
import {
	intentId,
	operationId,
	requestedAtPath,
	type ProviderEvent,
	type UserIntent,
} from "../../model/intents.js";
import type { ClosedPlaceRecord } from "../../model/recentlyClosed.js";
import { coordinatorFor, scratchModel } from "../../model/testWorkspaces.js";
import { snapshotWire } from "../../model/wire.js";
import { AppController } from "./appController.js";

const WS = workspaceId("550e8400-e29b-41d4-a716-4466554400c0");

/** A controller that dispatches on a real coordinator and answers its effects. */
function controller() {
	const coordinator = coordinatorFor(scratchModel());
	let ids = 0;
	let cursor = 0;
	const fresh = () =>
		`550e8400-e29b-41d4-a716-${(++ids).toString(16).padStart(12, "0")}`;
	const accept = (event: ProviderEvent) =>
		coordinator.acceptProviderEvent({ eventId: fresh() as never, event });
	const effects = (): Effect[] => {
		const read = coordinator.subscribeFrom(cursor);
		cursor = read.cursor;
		return read.events.flatMap(({ event }) =>
			event.kind === "effect" ? [event.effect] : [],
		);
	};
	const run = () => {
		for (let next = effects(); next.length > 0; next = effects())
			for (const effect of next) {
				if (effect.kind === "persist_state")
					accept({ type: "state_persisted", token: effect.token });
				else if (effect.kind === "resolve_workspace_path")
					accept({
						type: "workspace_path_resolved",
						token: effect.token,
						location: workspaceLocation(
							requestedAtPath(effect.location, effect.location.path),
						),
						selectedPath: displayPath(effect.location.path),
					});
				else if (effect.kind === "generate_workspace_id")
					accept({
						type: "workspace_id_generated",
						token: effect.token,
						workspaceId: WS,
					});
			}
	};
	const dispatchAwaiting = async (intent: UserIntent) => {
		coordinator.dispatchUser({
			intentId: intentId(fresh()),
			operationId: operationId(fresh()),
			intent,
		});
		run();
		return { kind: "updated", snapshot: coordinator.model.snapshot() };
	};
	const fields = {
		coordinator,
		// A worktree that is there is resumed in as it is; git is not asked.
		gitCommand: async (runtime: unknown) => ({ runtime }),
		sessionsProfile: async () => ({ profile: { kind: "codex" } }),
		keyboardInSidebar: false,
		dispatchAwaiting,
		repositoryOf: () => undefined,
		homeOf: () => undefined,
		directOf: () => false,
		// An outcome's snapshot carries the extensions' task entries: none.
		enabledExtensionsValue: [],
		// ...and the bell's count, from the notice board: nothing said.
		board: { unread: () => 0 },
	};
	const app = Object.assign(Object.create(AppController.prototype), fields);
	const rows = () =>
		sidebarWorkspaces(
			snapshotWire(
				coordinator.model.snapshot(),
				coordinator.readiness,
				fields.repositoryOf,
				fields.homeOf,
				fields.directOf,
			),
		).rows.map((workspace) => workspace.id);
	return { app, rows };
}

describe("reopening a closed Workspace", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "devhub-reopen-"));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("lists it among the person's rows again", async () => {
		const { app, rows } = controller();
		const place: ClosedPlaceRecord = { kind: "local", path: dir };
		const progress = { opened: false };

		const opened = await app.openClosedPlace(place, progress);

		expect(opened).toBe(WS);
		expect(progress.opened).toBe(true);
		expect(rows()).toContain(WS);
	});
});

describe("resuming a session of another worktree from the window", () => {
	let dir: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "devhub-resume-"));
	});
	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("lists the worktree's Workspace among the person's rows", async () => {
		const { app, rows } = controller();
		const root = join(dir, "worktree");
		mkdirSync(root);

		await app.resumeSessionElsewhere({
			place: { kind: "local", path: dir },
			profileId: "codex",
			session: "session-1",
			worktree: { root, branch: "topic" },
			presentation: "gui",
		});

		expect(rows()).toContain(WS);
	});
});
