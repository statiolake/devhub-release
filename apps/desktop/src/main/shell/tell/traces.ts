/**
 * What DevHub wrote down of itself, gathered from every process that keeps
 * some of it (`devhub --tell debug keys`, `debug perf`).
 */

import type { WebContents } from "electron";
import { type KeyTraceEntry, formatKeyTrace } from "../../../model/keyTrace.js";
import { mainKeyTrace } from "../../diagnostics/mainKeyTrace.js";
import { electron } from "../../electron.js";
import { type PagePerf, formatPerfReport } from "../../../model/perfRecord.js";
import { shellWindow } from "../shellWindow.js";
import { mainPerf } from "../../perfRecorder.js";
import type { PtyHostClient } from "../../ptyHost/client.js";
import { orLate } from "../../orLate.js";

/**
 * The last keys and where each went (`devhub --tell debug keys`): every
 * page's ring, the pty host's and main's, merged by time.
 */
export async function keyTrace(
	ptyHost: Pick<PtyHostClient, "keyTrace">,
): Promise<string> {
	const entries: KeyTraceEntry[] = [...mainKeyTrace.entries()];
	entries.push(...(await ptyHost.keyTrace()));
	for (const contents of electron.webContents.getAllWebContents()) {
		if (contents.isDestroyed()) continue;
		const url = contents.getURL();
		const label = url.replace(/^.*\/shell\//, "").replace(/#.*$/, "");
		try {
			const got = await askPage<KeyTraceEntry[]>(contents, "__devhubKeyTrace");
			for (const e of got ?? []) entries.push({ ...e, at: `${e.at}:${label}` });
		} catch {
			// a page that cannot answer has nothing to add
		}
	}
	const text = formatKeyTrace(entries);
	return text === ""
		? "まだキー入力はありません。"
		: `最近のキー入力と送り先（古い順。印字可能なキーは名前を表示しません）:\n${text}`;
}

/** How long the main and the shell page took over what they did (`perfRecord.ts`). */
export async function perfReport(): Promise<string> {
	const pages: PagePerf[] = [];
	const { window } = shellWindow();
	const shell = window.isDestroyed() ? undefined : window.webContents;
	if (shell !== undefined)
		try {
			const got = await askPage<PagePerf>(shell, "__devhubPerf");
			if (got !== null) pages.push(got);
		} catch {
			// a page that cannot answer has nothing to add
		}
	return formatPerfReport(pages, mainPerf());
}

/** What `page`'s own `window[name]()` says; null where it has none, or a second went by. */
function askPage<T>(page: WebContents, name: string): Promise<T | null> {
	return orLate(
		page.executeJavaScript(
			`window.${name} ? window.${name}() : null`,
		) as Promise<T | null>,
		1000,
		null,
	);
}
