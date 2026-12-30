import { aWorkspaceId, anAgentId } from "../../model/ids.testKit.js";
import {
	mkdirSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { AgentGrant } from "../../model/grants.js";
import { fakeOf } from "../../model/fake.testKit.js";
import { filesToHand } from "./pageFile.js";
import { PageFiles, type PageFilesPorts } from "./pageFiles.js";
import type { BrowserTab } from "./types.js";
import { makeTempDir } from "../../model/temp.testKit.js";

vi.mock("../electron.js", () => ({ electron: {} }));

/** A Workspace's folder and a file outside it, and an Agent that sends `named`. */
function world(grants: readonly AgentGrant[], whileAsked = () => undefined) {
	const at = makeTempDir("devhub-page-files-");
	const folder = join(at, "work");
	mkdirSync(folder);
	writeFileSync(join(folder, "report.pdf"), "a report");
	writeFileSync(join(at, "outside.txt"), "not the workspace's");
	const asked: string[] = [];
	const files = new PageFiles(
		fakeOf<PageFilesPorts>("PageFilesPorts", {
			grants: () => grants,
			workspaceFolder: () => folder,
			questions: {
				put: (question: { question: string }) => {
					asked.push(question.question);
					whileAsked();
					return {
						answer: Promise.resolve({ kind: "answered", word: "send" }),
					};
				},
			},
		}),
	);
	const send = async (...paths: string[]) =>
		filesToHand(
			await files.approve(aWorkspaceId("w1"), {
				agent: { id: anAgentId("a1"), label: "claude 1" },
				tab: fakeOf<BrowserTab>("BrowserTab", {
					contents: { getURL: () => "https://example.com/" },
				}),
				paths,
				multiple: true,
			}),
		);
	return { at, folder, asked, send };
}

describe("a file an Agent names for a page", () => {
	it("is asked about by where it really is, and by its name too when they differ", async () => {
		const { at, folder, asked, send } = world([]);
		symlinkSync(join(at, "outside.txt"), join(folder, "notes.pdf"));
		expect(await send(join(folder, "notes.pdf"))).toEqual([
			join(at, "outside.txt"),
		]);
		expect(asked[0]).toContain(join(at, "outside.txt"));
		expect(asked[0]).toContain(join(folder, "notes.pdf"));
		await send(join(folder, "report.pdf"));
		expect(asked[1]?.split("\n").slice(1)).toEqual([
			join(folder, "report.pdf"),
		]);
	});

	it("is the file the person was shown, though its link leads elsewhere by the answer", async () => {
		const { folder, asked, at, send } = world([], () => {
			rmSync(join(at, "work/link"));
			symlinkSync(join(at, "outside.txt"), join(at, "work/link"));
			return undefined;
		});
		symlinkSync(join(folder, "report.pdf"), join(folder, "link"));
		expect(await send(join(folder, "link"))).toEqual([
			join(folder, "report.pdf"),
		]);
		expect(asked).toHaveLength(1);
	});

	it.each([
		[
			"a link",
			(at: string) => {
				symlinkSync(join(at, "outside.txt"), join(at, "work/report.pdf"));
			},
		],
		[
			"a link to where it was moved",
			(at: string) => {
				symlinkSync(join(at, "work/kept-beside"), join(at, "work/report.pdf"));
			},
		],
		[
			"another file",
			(at: string) => {
				writeFileSync(join(at, "work/new"), "another");
				renameSync(join(at, "work/new"), join(at, "work/report.pdf"));
			},
		],
		["nothing", () => undefined],
	])("is refused when %s is in its place by the answer", async (_what, put) => {
		let folder = "";
		const made = world([], () => {
			renameSync(join(folder, "report.pdf"), join(folder, "kept-beside"));
			put(made.at);
			return undefined;
		});
		folder = made.folder;
		await expect(made.send(join(folder, "report.pdf"))).rejects.toThrow(
			/許可されたときのファイルではなくなっている/u,
		);
	});

	it("with the grant is held to the folder by the same real path, and nobody is asked", async () => {
		const { at, folder, asked, send } = world(["send_files"]);
		symlinkSync(join(at, "outside.txt"), join(folder, "notes.pdf"));
		await expect(send(join(folder, "notes.pdf"))).rejects.toThrow(
			/ワークスペースのフォルダ .* の外にある/u,
		);
		expect(await send(join(folder, "report.pdf"))).toEqual([
			join(folder, "report.pdf"),
		]);
		expect(asked).toEqual([]);
	});

	it("is a file, and there", async () => {
		const { folder, send } = world([]);
		await expect(send(folder)).rejects.toThrow(/ファイルではない/u);
		await expect(send(join(folder, "none"))).rejects.toThrow(
			/このマシンにない/u,
		);
	});
});
