/** Files dropped on an Agent's page: the person's choice, and the copy (`droppedFiles.ts`). */

import { workspaceId } from "../../model/ids.js";
import {
	sshHost,
	type WorkspaceLocation,
	workspaceRoot,
} from "../../model/location.js";
import { describe, expect, it } from "vitest";
import type { QuickPickRequestWire } from "../../ipc/quickPick.js";
import { questionsFor } from "../questions/questions.testKit.js";
import {
	NO_WORKSPACE,
	placeDroppedFiles,
	type DroppedFilesPorts,
} from "./droppedFiles.js";

const W1 = workspaceId("550e8400-e29b-41d4-a716-446655440001");

function ports(
	/** The row picked, by its number; -1 to close the question. */
	answer: number,
	location: WorkspaceLocation = { kind: "local", path: workspaceRoot("/w") },
): DroppedFilesPorts & {
	asked: readonly QuickPickRequestWire[];
	copied: (readonly string[])[];
} {
	const { questions, drawn } = questionsFor(() => Promise.resolve(answer));
	const copied: (readonly string[])[] = [];
	return {
		asked: drawn,
		copied,
		questions,
		location: (id) => (id === W1 ? location : undefined),
		copy: (_id, paths) => {
			copied.push(paths);
			return Promise.resolve({
				done: paths.map((from) => ({
					from,
					path: `/work/.devhub/dropped/${from.split("/").pop() ?? ""}`,
				})),
				failed: [],
			});
		},
	};
}

describe("files dropped on an Agent's page", () => {
	it("asks how they go in: as they are, or copied into the worktree", async () => {
		const p = ports(0);
		expect(await placeDroppedFiles(p, W1, ["/Users/me/a.png"], false)).toEqual({
			kind: "as-is",
		});
		expect(p.asked[0]?.rows.map((row) => row.label)).toEqual([
			"そのままのパスを挿入",
			"ワークツリーにコピーして挿入",
		]);
		expect(p.asked[0]?.question).toBe("a.png をどう入れますか？");
		expect(p.copied).toEqual([]);
	});

	it("copied: the copy is made, and what it made is answered", async () => {
		const p = ports(1);
		expect(await placeDroppedFiles(p, W1, ["/Users/me/a.png"], false)).toEqual({
			kind: "copied",
			done: [{ from: "/Users/me/a.png", path: "/work/.devhub/dropped/a.png" }],
			failed: [],
		});
		expect(p.copied).toEqual([["/Users/me/a.png"]]);
	});

	it("pictures a composer can attach: a third way", async () => {
		const p = ports(2);
		expect(await placeDroppedFiles(p, W1, ["/a.png", "/b.png"], true)).toEqual({
			kind: "attach",
		});
		expect(p.asked[0]?.rows[2]?.label).toBe("画像として添付");
		expect(p.asked[0]?.question).toBe("2 個のファイルをどう入れますか？");
	});

	it("a Workspace on another machine: the copy is there, unavailable, saying why", async () => {
		const p = ports(-1, {
			kind: "ssh",
			host: sshHost("nas"),
			path: workspaceRoot("/w"),
		});
		expect(await placeDroppedFiles(p, W1, ["/a.png"], false)).toEqual({
			kind: "cancelled",
		});
		expect(p.asked[0]?.rows[1]?.unavailable).toBe(
			"このワークスペースは nas にあるため、このマシンのファイルはコピーできません",
		);
	});

	it("words about no open Workspace (a task's composer): the copy is there, unavailable, saying why", async () => {
		const p = ports(-1);
		expect(await placeDroppedFiles(p, undefined, ["/a.png"], true)).toEqual({
			kind: "cancelled",
		});
		expect(p.asked[0]?.rows.map((row) => row.unavailable)).toEqual([
			undefined,
			NO_WORKSPACE,
			undefined,
		]);
		expect(p.copied).toEqual([]);
	});

	it("a Workspace no longer open is a failure", async () => {
		await expect(
			placeDroppedFiles(
				ports(0),
				workspaceId("550e8400-e29b-41d4-a716-4466554400ff"),
				["/a.png"],
				false,
			),
		).rejects.toThrow("もう開いていません");
	});
});
