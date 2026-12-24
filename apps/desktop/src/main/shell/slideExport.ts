/**
 * A Marp deck from a GUI Agent's answer, saved: as a PDF, or as PNGs.
 *
 * The page draws the deck (`shell/conversation/marp.ts`) and asks; main asks
 * the person where, with a save dialog over the window, and writes. A PNG
 * arrives rasterised and is only checked to be one (`clipboardPng`). A PDF is
 * printed here, by Chromium, from the deck's own markup — so its text stays
 * text — in a window nobody sees, made for that one print and destroyed after
 * it:
 *
 * - no script runs in it (`javascript: false`), and nothing of DevHub is in
 *   it: no preload, no node, a session of its own kept in memory;
 * - nothing is fetched: the document says so (`PRINT_CSP`) and the session
 *   refuses every request but the one file it was given, written to a
 *   directory of its own and removed after;
 * - it cannot go anywhere else or open a window.
 *
 * What is printed was written by an Agent and by Marp, and is trusted no more
 * than a diagram is: the window is the boundary, as the image is for one.
 *
 * No file is replaced unasked. The save dialog asks about the one name it was
 * given; about every other file an export would write over (a numbered image, a
 * name whose extension was added here) DevHub asks as the dialog does, saying
 * how many there are, and refusing goes back to the dialog.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join, parse } from "node:path";
import { pathToFileURL } from "node:url";
import type { QuickPickRequestWire } from "../../ipc/quickPick.js";
import type { SlideImages, SlidesPdf } from "../../ipc/slides.js";
import { clipboardPng } from "./clipboardImage.js";
import { Refusal } from "../../model/refusal.js";

/** What the printed document is allowed: its own styles and data: images, nothing else. */
export const PRINT_CSP =
	"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; script-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

/** A deck past this is not a deck the page meant to send. */
export const MAX_PRINT_HTML_BYTES = 64 * 1024 * 1024;
export const MAX_SLIDE_IMAGES = 500;

let prints = 0;

/**
 * The window a deck is printed in: hidden, scriptless, a session of its own
 * (one per print, so two prints never share the one rule of what may load).
 */
export function printWindowOptions(
	partition = `devhub-slide-print-${++prints}`,
): Electron.BrowserWindowConstructorOptions {
	return {
		show: false,
		paintWhenInitiallyHidden: true,
		webPreferences: {
			javascript: false,
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			webSecurity: true,
			images: true,
			spellcheck: false,
			// In memory: no cookie, cache or storage of it outlives the print.
			partition,
		},
	};
}

/** The parts of Electron this needs, so a test can stand in for them. */
export interface SlideExportHost {
	readonly showSaveDialog: (
		options: Electron.SaveDialogOptions,
	) => Promise<Electron.SaveDialogReturnValue>;
	readonly createWindow: (
		options: Electron.BrowserWindowConstructorOptions,
	) => Electron.BrowserWindow;
	readonly writeFile: (path: string, bytes: Uint8Array) => Promise<void>;
	readonly exists: (path: string) => Promise<boolean>;
	/** The person's answer: the row's index, or -1 (`askForPage`). */
	readonly ask: (request: QuickPickRequestWire) => Promise<number | string>;
}

/**
 * The files to write, for the name the person chooses in the save dialog;
 * `undefined` when cancelled. `pathsOf`: the files that name stands for.
 */
async function chosenPaths(
	host: Pick<SlideExportHost, "showSaveDialog" | "exists" | "ask">,
	options: Electron.SaveDialogOptions,
	pathsOf: (chosen: string) => readonly string[],
): Promise<readonly string[] | undefined> {
	for (;;) {
		const { canceled, filePath } = await host.showSaveDialog({
			...options,
			properties: ["createDirectory", "showOverwriteConfirmation"],
		});
		if (canceled || filePath === undefined || filePath === "") return undefined;
		const paths = pathsOf(filePath);
		const there: string[] = [];
		for (const path of paths) {
			if (path !== filePath && (await host.exists(path))) there.push(path);
		}
		const [first] = there;
		if (first === undefined) return paths;
		const named = `「${basename(first)}」`;
		const answer = await host.ask({
			title: options.title ?? "",
			question:
				there.length === 1
					? `${named}はすでにあります。置き換えますか？`
					: `${named}など ${String(there.length)} 個のファイルがすでにあります。置き換えますか？`,
			rows: [
				{ label: "置き換える", destroys: true },
				{ label: "別の名前にする", refuses: true },
			],
		});
		if (answer === 0) return paths;
		if (answer !== 1) return undefined;
	}
}

/** A name a dialog can suggest: no directory, nothing a file system minds. */
export function safeFileName(name: string, fallback: string): string {
	const cleaned = name
		.replace(/[/\\:*?"<>|]+/gu, " ")
		.replace(/\p{Cc}+/gu, " ")
		.replace(/\.{2,}/gu, " ")
		.replace(/\s+/gu, " ")
		.trim()
		.slice(0, 80)
		.replace(/^\.+/u, "");
	return cleaned === "" ? fallback : cleaned;
}

/**
 * The document printed: the deck's own, with `PRINT_CSP` as the first thing
 * in it, so nothing after can load before the policy is in force.
 */
export function printDocument(html: string): string {
	const policy = `<meta http-equiv="Content-Security-Policy" content="${PRINT_CSP}">`;
	const doctype = /^\s*<!doctype[^>]*>/iu.exec(html);
	return doctype === null
		? `<!doctype html>${policy}${html}`
		: `${doctype[0]}${policy}${html.slice(doctype[0].length)}`;
}

/** CSS pixels to the inches `printToPDF` sizes a page in. */
const inches = (pixels: number) => pixels / 96;

/**
 * Keep `window` to the one file it was given: every request for anything else
 * is cancelled, every navigation and window refused.
 */
export function confine(window: Electron.BrowserWindow, allowed: string): void {
	window.webContents.session.webRequest.onBeforeRequest((details, answer) => {
		answer({
			cancel: !(details.url === allowed || details.url.startsWith("data:")),
		});
	});
	window.webContents.on("will-navigate", (event) => event.preventDefault());
	window.webContents.on("will-frame-navigate", (event) => {
		if (event.url !== allowed) event.preventDefault();
	});
	window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
}

/** Print `request` to PDF bytes in a window of its own. */
export async function printSlides(
	host: Pick<SlideExportHost, "createWindow">,
	request: SlidesPdf,
): Promise<Uint8Array> {
	const directory = await mkdtemp(join(tmpdir(), "devhub-slides-"));
	const file = join(directory, "slides.html");
	const window = host.createWindow(printWindowOptions());
	try {
		await writeFile(file, printDocument(request.html), "utf8");
		const url = pathToFileURL(file).href;
		confine(window, url);
		await window.loadURL(url);
		const pdf = await window.webContents.printToPDF({
			printBackground: true,
			preferCSSPageSize: true,
			pageSize: {
				width: inches(request.width),
				height: inches(request.height),
			},
			margins: { top: 0, bottom: 0, left: 0, right: 0 },
		});
		return new Uint8Array(pdf.buffer, pdf.byteOffset, pdf.byteLength);
	} finally {
		window.destroy();
		await rm(directory, { recursive: true, force: true });
	}
}

/** Ask where, and save the deck there as a PDF; `undefined` when cancelled. */
export async function saveSlidesPdf(
	host: SlideExportHost,
	slides: SlidesPdf,
): Promise<string | undefined> {
	if (Buffer.byteLength(slides.html) > MAX_PRINT_HTML_BYTES)
		throw new Refusal(
			"The slides to print are too large.",
			"スライドが大きすぎるため、PDF にできません。",
		);
	const [path] =
		(await chosenPaths(
			host,
			{
				title: "スライドを PDF として保存",
				defaultPath: `${safeFileName(slides.name, "slides")}.pdf`,
				filters: [{ name: "PDF", extensions: ["pdf"] }],
			},
			(chosen) => [
				chosen.toLowerCase().endsWith(".pdf") ? chosen : `${chosen}.pdf`,
			],
		)) ?? [];
	if (path === undefined) return undefined;
	await host.writeFile(path, await printSlides(host, slides));
	return path;
}

/** The PNGs of `images`: some, and not too many. */
function pngs({ images }: SlideImages): readonly Buffer[] {
	if (images.length === 0) {
		throw new Refusal(
			"There are no slides to save.",
			"保存するスライドがありません。",
		);
	}
	if (images.length > MAX_SLIDE_IMAGES) {
		throw new Refusal(
			"There are too many slides to save.",
			`スライドが多すぎるため、保存できません。一度に保存できるのは ${String(MAX_SLIDE_IMAGES)} 枚までです。`,
		);
	}
	return images.map((image) => clipboardPng(image));
}

/**
 * The files `count` slides are written to, for the path chosen: that path for
 * one, `<stem>-01.png`… beside it for several.
 */
export function slideImagePaths(chosen: string, count: number): string[] {
	const { dir, name, ext } = parse(chosen);
	const stem = ext.toLowerCase() === ".png" ? name : `${name}${ext}`;
	if (count === 1) return [join(dir, `${stem}.png`)];
	const width = Math.max(2, String(count).length);
	return Array.from({ length: count }, (_, at) =>
		join(dir, `${stem}-${String(at + 1).padStart(width, "0")}.png`),
	);
}

/** Ask where, and write the slides there; `[]` when cancelled. */
export async function saveSlideImages(
	host: Omit<SlideExportHost, "createWindow">,
	slides: SlideImages,
): Promise<readonly string[]> {
	const images = pngs(slides);
	const several = images.length > 1;
	const paths =
		(await chosenPaths(
			host,
			{
				title: "スライドを画像として保存",
				defaultPath: `${safeFileName(slides.name, "slides")}.png`,
				message: several
					? `${images.length} 枚のスライドを、選んだ名前の横に name-01.png、name-02.png… として保存します。`
					: undefined,
				filters: [{ name: "PNG 画像", extensions: ["png"] }],
			},
			(chosen) => slideImagePaths(chosen, images.length),
		)) ?? [];
	for (const [at, path] of paths.entries()) {
		await host.writeFile(path, images[at]!);
	}
	return paths;
}
