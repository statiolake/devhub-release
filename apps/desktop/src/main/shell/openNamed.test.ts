/** The open Agent or Workspace of a name (`openNamed.ts`), and what is said when there is none. */

import { aWorkspaceId, anAgentId } from "../../model/ids.testKit.js";
import { describe, expect, it } from "vitest";
import { workspaceLocation } from "../../model/location.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import {
	openAgent,
	openWorkspace,
	openWorkspaceAt,
	rootsOn,
} from "./openNamed.js";
import { THIS_MACHINE, machineOfHost } from "../../model/machineId.js";

const model = scratchModel();
const scratch = model.workspace(model.scratchWorkspaceId)!;

describe("what is named", () => {
	it("is the model's own, by its id or by its folder on its machine", () => {
		expect(openWorkspace(model, aWorkspaceId(String(scratch.id)))).toBe(
			scratch,
		);
		expect(
			openWorkspaceAt(model, { machine: THIS_MACHINE, root: scratch.root }),
		).toBe(scratch);
		expect(rootsOn(model, THIS_MACHINE)).toEqual([scratch.root]);
	});

	it("is another folder on another machine, though the path is the same", () => {
		const { host } = workspaceLocation({
			kind: "ssh",
			host: "example.com",
			path: scratch.root,
		}) as { readonly host: string };
		expect(rootsOn(model, machineOfHost(host))).toEqual([]);
		expect(() =>
			openWorkspaceAt(model, {
				machine: machineOfHost(host),
				root: scratch.root,
			}),
		).toThrow("をルートとするワークスペースはありません");
	});

	it("is refused when none is open", () => {
		const gone = anAgentId("550e8400-e29b-41d4-a716-4466554400ff");
		const closed = aWorkspaceId("550e8400-e29b-41d4-a716-4466554400ff");
		expect(() => openAgent(model, gone)).toThrow(
			`エージェント ${gone} はもう開いていません`,
		);
		expect(() => openWorkspace(model, closed)).toThrow(
			`ワークスペース ${closed} はもう開いていません`,
		);
	});
});
