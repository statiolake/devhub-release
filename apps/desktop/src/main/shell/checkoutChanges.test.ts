/** The one reader of a checkout's changes, on a real repository. */

import { aWorkspaceId } from "../../model/ids.testKit.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { until } from "../../model/waiting.testKit.js";
import type { Workspace } from "../../model/workspace.js";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it, vi } from "vitest";
import type { GitReading } from "../../model/gitChanges.js";
import { DETECT } from "../editorHost/files.js";
import { encodeText } from "../editorHost/textEncoding.js";
import { CheckoutChanges } from "./checkoutChanges.js";
import { runGit } from "./git.js";
import {
	command,
	eachWithARepository,
	parent,
	repository,
} from "./gitRepository.testKit.js";

eachWithARepository();

function reader(root = repository) {
	const gitCommand = vi.fn(() => Promise.resolve(command));
	const workspace = fakeOf<Workspace>("Workspace", { id: "w", root });
	let selected = aWorkspaceId("w");
	const changes = new CheckoutChanges({
		gitCommand,
		workspaces: () => [workspace],
		runtimeOf: () => command.runtime,
		selected: () => selected,
	});
	const heard: GitReading[] = [];
	return {
		changes,
		workspace,
		gitCommand,
		heard,
		follow: () =>
			changes.follow(aWorkspaceId("w"), (reading) => heard.push(reading)),
		select: (id: string) => {
			selected = aWorkspaceId(id);
		},
		files: () => {
			const last = heard.at(-1);
			return last?.kind === "changes"
				? last.files.map((one) => one.path)
				: last?.kind;
		},
	};
}

describe("what is changed in a checkout", () => {
	it("is told to who follows it, again as it is touched, and read for nobody else", async () => {
		const r = reader();
		r.changes.touched(aWorkspaceId("w"));
		const stop = r.follow();
		await until("no change told", () => isDeepStrictEqual(r.files(), []));
		await writeFile(join(repository, "README"), "changed\n");
		r.changes.touched(aWorkspaceId("w"));
		r.changes.touched(aWorkspaceId("w"));
		await until("README told", () => isDeepStrictEqual(r.files(), ["README"]));
		expect(r.heard).toHaveLength(2);
		stop();
		r.changes.touched(aWorkspaceId("w"));
		await new Promise((resolve) => setTimeout(resolve, 400));
		expect(r.gitCommand).toHaveBeenCalledTimes(2);
	});

	it("is what a round read too: one reading for the row and the Editor", async () => {
		const r = reader();
		await writeFile(join(repository, "new"), "");
		await r.changes.read(command, r.workspace);
		const stop = r.follow();
		expect(r.files()).toEqual(["new"]);
		stop();
	});

	it("waits, for a Workspace nobody sees, until it is come to", async () => {
		const r = reader();
		r.select("another");
		const stop = r.follow();
		await new Promise((resolve) => setTimeout(resolve, 400));
		expect(r.heard).toEqual([]);
		r.select("w");
		r.changes.arrived(aWorkspaceId("w"));
		await until("no change told", () => isDeepStrictEqual(r.files(), []));
		stop();
	});

	it("says a folder in no repository", async () => {
		const r = reader(parent);
		const stop = r.follow();
		await until("no repository told", () => r.files() === "none");
		stop();
	});

	it("gives a file as the index has it, and says why there is none", async () => {
		const { changes } = reader();
		await writeFile(join(repository, "README"), "changed\n");
		const path = join(repository, "README");
		const base = { kind: "text", text: "widget\n" };
		expect(await changes.base(aWorkspaceId("w"), path, DETECT)).toEqual(base);
		expect(await changes.base(aWorkspaceId("w"), path, DETECT)).toEqual(base);
		expect(
			await changes.base(aWorkspaceId("w"), join(repository, "new"), DETECT),
		).toMatchObject({
			kind: "none",
		});
	});

	it("reads the index's bytes as the Editor reads the file's", async () => {
		const { changes } = reader();
		const path = join(repository, "legacy");
		const staged = async (bytes: Uint8Array) => {
			await writeFile(path, bytes);
			await runGit(command, ["add", "legacy"], { cwd: repository });
			return changes.base(aWorkspaceId("w"), path, DETECT);
		};
		for (const [encoding, bom] of [
			["shift_jis", false],
			["utf-8", true],
			["utf-16le", true],
		] as const) {
			const written = encodeText("日本語\n", encoding, bom);
			if (written.kind === "refused") throw new Error(written.reason);
			expect(await staged(written.bytes)).toEqual({
				kind: "text",
				text: "日本語\n",
			});
		}
		expect(await staged(new Uint8Array([0, 1]))).toMatchObject({
			kind: "none",
		});
	});
});
