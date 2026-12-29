/** Past sessions as the command line goes on with them (`tell/sessions.ts`). */

import {
	aWorkspaceId,
	anAgentProfileId,
	aSessionId,
} from "../../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { workspaceId, sessionId } from "../../../model/ids.js";
import { scratchModel } from "../../../model/workspaces.testKit.js";
import { tellSessions, type TellSessionsParts } from "./sessions.js";
import { fakeOf } from "../../../model/fake.testKit.js";
import { THIS_MACHINE } from "../../../model/machineId.js";

const OPENED = workspaceId("550e8400-e29b-41d4-a716-4466554400c0");

function world() {
	const model = scratchModel();
	const did: string[] = [];
	const sessions = tellSessions(
		fakeOf<TellSessionsParts>("TellSessionsParts", {
			model: () => model,
			profiles: {
				configured: (id: string) =>
					id === "claude" ? { id, kind: "claude", args: [] } : undefined,
			},
			meta: {
				known: () => new Map([["s1", { meta: { role: "review" } }]]),
			},
			folderOpens: {
				ask: async ({
					location,
					to,
				}: {
					readonly location: { readonly path: string };
					readonly to: string;
				}) => {
					did.push(`open ${location.path}, going ${to}`);
					return { id: OPENED, opened: Promise.resolve(OPENED) };
				},
			},
			goOn: {
				resumeUnfocused: async (
					place: { readonly path: string },
					here: () => Promise<string>,
					_profile: string,
					session: { readonly id: string },
				) => {
					did.push(`resume ${session.id} at ${place.path}`);
					return here();
				},
			},
		}),
	);
	return { did, model, sessions };
}

describe("a session gone on with from the command line", () => {
	it("opens no folder for one of an open Workspace", async () => {
		const { did, model, sessions } = world();
		const scratch = model.workspace(model.scratchWorkspaceId)!;
		expect(
			await sessions.resumeSession(
				aWorkspaceId(String(scratch.id)),
				anAgentProfileId("claude"),
				{ id: aSessionId("s1"), title: "", resumableHere: true },
			),
		).toBe(scratch.id);
		expect(did).toEqual([`resume s1 at ${scratch.root}`]);
	});

	it("opens its folder, unfocused, when it is asked for there", async () => {
		const { did, sessions } = world();
		expect(
			await sessions.resumeSessionIn(
				{ machine: THIS_MACHINE, root: "/projects/app" },
				anAgentProfileId("claude"),
				{ id: aSessionId("s1"), title: "", resumableHere: true },
			),
		).toBe(OPENED);
		expect(did).toEqual([
			"resume s1 at /projects/app",
			"open /projects/app, going nowhere",
		]);
	});

	it("is known by what was kept of it, and by nothing under a profile nobody has", () => {
		const { sessions } = world();
		expect(
			sessions.knownSession(anAgentProfileId("claude"), sessionId("s1")),
		).toEqual({
			meta: { role: "review" },
		});
		expect(
			sessions.knownSession(anAgentProfileId("claude"), sessionId("s2")),
		).toEqual({});
		expect(
			sessions.knownSession(anAgentProfileId("gone"), sessionId("s1")),
		).toEqual({});
		expect(() =>
			sessions.setSessionMeta(
				anAgentProfileId("gone"),
				sessionId("s1"),
				"role",
				"x",
			),
		).toThrow("「gone」というエージェントプロファイルはありません");
	});
});
