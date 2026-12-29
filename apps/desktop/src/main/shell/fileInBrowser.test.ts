import type { FileKind } from "../runtime/runtime.js";
import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realpathSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
	folderNotTrusted,
	localKindOf,
	NO_FOLDER,
	NOT_ON_THIS_MACHINE,
	openFileInBrowser,
	outsideFolder,
	type FileInBrowserPorts,
} from "./fileInBrowser.js";

/** Paths as the fake file system resolves them: a link, `..`, the rest as they are. */
const LINKS: Record<string, string> = {
	"/w/out/link.html": "/etc/secret.html",
	"/w/../etc/a.html": "/etc/a.html",
	"/w/out/run.html": "/w/out/run.command",
};

function ports(
	kind: FileKind = "file",
	options: { readonly trusted?: boolean; readonly folder?: string | null } = {},
) {
	return {
		kindOf: vi.fn((_path: string) => Promise.resolve(kind)),
		folder: options.folder === null ? undefined : (options.folder ?? "/w"),
		trusted: vi.fn((_folder: string) =>
			Promise.resolve(options.trusted ?? true),
		),
		realpath: (path: string) => Promise.resolve(LINKS[path] ?? path),
		openInBuiltin: vi.fn((_url: string, _root: string) => Promise.resolve()),
		openExternal: vi.fn((_url: string) => Promise.resolve()),
	} satisfies FileInBrowserPorts;
}

describe("a local HTML file opened in a browser", () => {
	it("goes to the built-in browser as its file: address", async () => {
		const p = ports();
		await openFileInBrowser("/w/out/report.html", "builtin", true, p);
		expect(p.kindOf).toHaveBeenCalledWith("/w/out/report.html");
		expect(p.trusted).toHaveBeenCalledWith("/w");
		expect(p.openInBuiltin).toHaveBeenCalledWith(
			"file:///w/out/report.html",
			"/w",
		);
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
		const gone = ports("absent");
		await expect(
			openFileInBrowser("/w/report.html", "system", true, gone),
		).rejects.toThrow(/ファイルが見つかりません/u);
		expect(gone.openExternal).not.toHaveBeenCalled();
	});

	it("refuses a file in a folder the person does not trust, saying why, for either browser", async () => {
		for (const where of ["builtin", "system"] as const) {
			const p = ports("file", { trusted: false });
			const refusal = openFileInBrowser("/w/out/report.html", where, true, p);
			await expect(refusal).rejects.toThrow(folderNotTrusted("/w"));
			// A refusal named as one, not an unexpected failure.
			await expect(refusal).rejects.toMatchObject({
				wire: { code: "file_not_opened" },
			});
			expect(p.openInBuiltin).not.toHaveBeenCalled();
			expect(p.openExternal).not.toHaveBeenCalled();
		}
	});

	it("refuses a file outside the Workspace's folder, by its real path: a symlink out, and `..`", async () => {
		for (const path of ["/w/out/link.html", "/w/../etc/a.html", "/x/a.html"]) {
			const p = ports();
			await expect(openFileInBrowser(path, "builtin", true, p)).rejects.toThrow(
				outsideFolder(path, "/w"),
			);
			expect(p.openInBuiltin).not.toHaveBeenCalled();
		}
	});

	it("refuses a link named .html to what is not HTML, by its real file, for either browser", async () => {
		for (const where of ["builtin", "system"] as const) {
			const p = ports();
			await expect(
				openFileInBrowser("/w/out/run.html", where, true, p),
			).rejects.toThrow(/\/w\/out\/run\.command/u);
			expect(p.openInBuiltin).not.toHaveBeenCalled();
			expect(p.openExternal).not.toHaveBeenCalled();
		}
	});

	it("refuses a file opened from no Workspace's folder", async () => {
		const p = ports("file", { folder: null });
		await expect(
			openFileInBrowser("/w/a.html", "builtin", true, p),
		).rejects.toThrow(NO_FOLDER);
		expect(p.openInBuiltin).not.toHaveBeenCalled();
	});

	it("says a file that cannot be looked at as that, not as not there", async () => {
		// A name longer than any file system takes: `stat` refuses it.
		await expect(localKindOf(`/${"a".repeat(300)}.html`)).rejects.toThrow(
			/読み込めませんでした/u,
		);
		expect(await localKindOf("/not/there.html")).toBe("absent");
	});

	it("resolves symlinks on the real file system before deciding", async () => {
		const base = realpathSync(mkdtempSync(join(tmpdir(), "file-in-browser-")));
		try {
			const folder = join(base, "work");
			mkdirSync(folder);
			writeFileSync(join(base, "outside.html"), "<p>outside</p>");
			writeFileSync(join(folder, "inside.html"), "<p>inside</p>");
			symlinkSync(join(base, "outside.html"), join(folder, "out.html"));
			symlinkSync(folder, join(base, "alias"));
			const opened: string[] = [];
			const real: FileInBrowserPorts = {
				kindOf: localKindOf,
				folder: join(base, "alias"),
				trusted: () => Promise.resolve(true),
				openInBuiltin: (url, root) => {
					opened.push(`${url} ${root}`);
					return Promise.resolve();
				},
				openExternal: () => Promise.resolve(),
			};
			await expect(
				openFileInBrowser(join(folder, "out.html"), "builtin", true, real),
			).rejects.toThrow(/外にある/u);
			await openFileInBrowser(
				join(base, "alias", "inside.html"),
				"builtin",
				true,
				real,
			);
			expect(opened).toEqual([`file://${folder}/inside.html ${folder}`]);
		} finally {
			rmSync(base, { recursive: true, force: true });
		}
	});
});
