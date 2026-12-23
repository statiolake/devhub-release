/**
 * Who says how a sheet's work ended: the sheet while it stands, main once it
 * was left. One failure is said once either way.
 */

import { describe, expect, it, vi } from "vitest";
import {
	NamedFailure,
	errorWireAt,
	workspaceFailure,
} from "../../model/failure.js";
import type { BoardNotice } from "./noticeBoard.js";
import { SheetActs, cloneWords, type SheetAct } from "./sheetActs.js";

function acts() {
	const open = new Set(["sheet"]);
	const report = vi.fn<(notice: BoardNotice) => void>();
	const all = new SheetActs({
		sheets: () =>
			[...open].map((id) => ({
				id,
				request: { kind: "workspace-picker" as const },
			})),
		report,
	});
	return { all, open, report };
}

/** Work that ends when the test says so. */
function pending() {
	let end!: (error?: unknown) => void;
	const done = new Promise<string>((resolve, reject) => {
		end = (error) => {
			if (error === undefined) resolve("/projects/widget");
			else reject(error as Error);
		};
	});
	return { done, end };
}

const WORDS = cloneWords("https://example.com/alice/widget.git");

describe("what a sheet set going", () => {
	it("answers the sheet that stands, its failure included, and says nothing itself", async () => {
		const { all, report } = acts();
		await expect(
			all.run(WORDS, (act) => Promise.resolve(act.left)),
		).resolves.toBe(false);

		const refused = workspaceFailure("/projects/widget already exists.");
		await expect(all.run(WORDS, () => Promise.reject(refused))).rejects.toBe(
			refused,
		);
		expect(report).not.toHaveBeenCalled();
	});

	it("goes on when the sheet is closed, and the work can tell", async () => {
		const { all, open } = acts();
		const { done, end } = pending();
		let asked: SheetAct | undefined;
		const answer = all.run(WORDS, async (act) => {
			asked = act;
			await done;
			return act.left;
		});
		expect(asked?.left).toBe(false);
		open.delete("sheet");
		expect(asked?.left).toBe(true);
		end();
		await expect(answer).resolves.toBe(true);
	});

	it("says a failure nobody waits for, once, with what did not happen, why, and 再試行", async () => {
		const { all, open, report } = acts();
		const { done, end } = pending();
		const answer = all.run(WORDS, () => done);
		open.delete("sheet");
		end(workspaceFailure("Repository not found"));

		await expect(answer).rejects.toSatisfy(
			(error) => error instanceof NamedFailure && error.wire.reported === true,
		);
		expect(report).toHaveBeenCalledTimes(1);
		expect(report.mock.calls[0]?.[0]).toMatchObject({
			summary: "widget をクローンできませんでした。",
			detail: "Repository not found",
			actions: [{ label: "再試行" }],
		});
	});

	it("does not say again what main drew already, nor the want of a secret", async () => {
		const { all, open, report } = acts();
		for (const wire of [
			{ ...errorWireAt("workspace_unavailable"), reported: true as const },
			{ ...errorWireAt("workspace_unavailable"), secret: "TOKEN" },
		]) {
			open.add("sheet");
			const { done, end } = pending();
			const answer = all.run(WORDS, () => done);
			open.delete("sheet");
			end(new NamedFailure(wire));
			await expect(answer).rejects.toBeInstanceOf(NamedFailure);
		}
		expect(report).not.toHaveBeenCalled();
	});

	it("counts a step gone back from as left, though its sheet stands", async () => {
		const { all, report } = acts();
		const { done, end } = pending();
		const answer = all.run(WORDS, () => done);
		all.goneBack();
		end(workspaceFailure("Repository not found"));
		await expect(answer).rejects.toBeInstanceOf(NamedFailure);
		expect(report).toHaveBeenCalledTimes(1);

		// The next step of the same sheet is waited for again.
		await expect(
			all.run(WORDS, (act) => Promise.resolve(act.left)),
		).resolves.toBe(false);
	});

	it("tries again from the notice, and says how that ended too", async () => {
		const { all, open, report } = acts();
		open.delete("sheet");
		const work = vi
			.fn<(act: SheetAct) => Promise<string>>()
			.mockRejectedValue(workspaceFailure("Repository not found"));
		await expect(all.run(WORDS, work)).rejects.toBeInstanceOf(NamedFailure);
		await report.mock.calls[0]?.[0].actions?.[0]?.run();
		expect(work).toHaveBeenCalledTimes(2);
		expect(work.mock.calls[1]?.[0].left).toBe(true);
		expect(report).toHaveBeenCalledTimes(2);
	});

	it("names a clone by its repository, never by a URL that can carry a token", () => {
		expect(
			cloneWords("https://alice:token@example.com/alice/widget.git").failed,
		).toBe("widget をクローンできませんでした。");
	});
});
