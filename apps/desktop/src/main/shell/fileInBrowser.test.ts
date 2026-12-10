import { describe, expect, it, vi } from "vitest";
import {
	NOT_ON_THIS_MACHINE,
	openFileInBrowser,
	type FileInBrowserPorts,
} from "./fileInBrowser.js";

function ports(kind: "file" | "directory" | "none" = "file") {
	return {
		kindOf: vi.fn((_path: string) => Promise.resolve(kind)),
		openInBuiltin: vi.fn((_url: string) => Promise.resolve()),
		openExternal: vi.fn((_url: string) => Promise.resolve()),
	} satisfies FileInBrowserPorts;
}

describe("a local HTML file opened in a browser", () => {
	it("goes to the built-in browser as its file: address", async () => {
		const p = ports();
		await openFileInBrowser("/w/out/report.html", "builtin", true, p);
		expect(p.kindOf).toHaveBeenCalledWith("/w/out/report.html");
		expect(p.openInBuiltin).toHaveBeenCalledWith("file:///w/out/report.html");
		expect(p.openExternal).not.toHaveBeenCalled();
	});

	it("goes to the system browser through the system's opener", async () => {
		const p = ports();
		await openFileInBrowser("/w/My Report.HTM", "system", true, p);
		expect(p.openExternal).toHaveBeenCalledWith("file:///w/My%20Report.HTM");
		expect(p.openInBuiltin).not.toHaveBeenCalled();
	});

	it("refuses a file on another machine, before looking for it", async () => {
		const p = ports();
		await expect(
			openFileInBrowser("/srv/report.html", "builtin", false, p),
		).rejects.toThrow(NOT_ON_THIS_MACHINE);
		expect(p.kindOf).not.toHaveBeenCalled();
		expect(p.openInBuiltin).not.toHaveBeenCalled();
	});

	it("refuses what is not HTML, a relative path, a folder and a file that is gone", async () => {
		await expect(
			openFileInBrowser("/w/a.ts", "builtin", true, ports()),
		).rejects.toThrow(/HTML/u);
		await expect(
			openFileInBrowser("out/report.html", "system", true, ports()),
		).rejects.toThrow(/absolute/u);
		await expect(
			openFileInBrowser("/w/site.html", "builtin", true, ports("directory")),
		).rejects.toThrow(/ファイルが見つかりません/u);
		const gone = ports("none");
		await expect(
			openFileInBrowser("/w/report.html", "system", true, gone),
		).rejects.toThrow(/ファイルが見つかりません/u);
		expect(gone.openExternal).not.toHaveBeenCalled();
	});
});
