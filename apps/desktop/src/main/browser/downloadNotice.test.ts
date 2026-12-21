import { describe, expect, it, vi } from "vitest";
import { downloadNotice } from "./downloadNotice.js";

describe("the notice when the person's download ends", () => {
	it("says where it was saved, with the file's 開く and フォルダに表示", () => {
		const acts = { open: vi.fn(), reveal: vi.fn() };
		const notice = downloadNotice(
			{ path: "/Users/user/Downloads/report.pdf", state: "completed" },
			acts,
		);
		expect(notice.level).toBe("info");
		expect(notice.summary).toBe("report.pdf をダウンロードしました。");
		expect(notice.actions?.map((one) => one.label)).toEqual([
			"開く",
			"フォルダに表示",
		]);
		notice.actions?.[0]?.run();
		notice.actions?.[1]?.run();
		expect(acts.open).toHaveBeenCalledWith("/Users/user/Downloads/report.pdf");
		expect(acts.reveal).toHaveBeenCalledWith(
			"/Users/user/Downloads/report.pdf",
		);
	});

	it("says a broken-off download is incomplete, offering only where it is", () => {
		const notice = downloadNotice(
			{ path: "/Users/user/Downloads/big.zip", state: "interrupted" },
			{ open: vi.fn(), reveal: vi.fn() },
		);
		expect(notice.level).toBe("error");
		expect(notice.detail).toContain("不完全");
		expect(notice.actions?.map((one) => one.label)).toEqual(["フォルダに表示"]);
	});

	it("names the Agent whose page saved a file without asking the person", () => {
		const notice = downloadNotice(
			{
				path: "/home/user/project/.devhub/downloads/data.csv",
				state: "completed",
				by: "alice",
			},
			{ open: vi.fn(), reveal: vi.fn() },
		);
		expect(notice.summary).toBe(
			"alice のページが、あなたに聞かずに (「ファイルを確かめずに受け取る」) data.csv をダウンロードしました。",
		);
		expect(notice.detail).toBe(
			"保存先: /home/user/project/.devhub/downloads/data.csv",
		);
	});
});
