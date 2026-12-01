/**
 * The one preload of a page in DevHub's browser: its zoom, and nothing
 * else (`docs/browser.md`, "Zoom"; `zoom.ts`).
 *
 * It runs sandboxed in Electron's isolated world, before the page's own
 * scripts, so the page can neither see nor reach it, and it gives the page
 * nothing: no global, no `contextBridge`. It asks DevHub once, at the
 * document's start, what this document is drawn at (its Workspace's factor
 * for the site) and sets it with the renderer's own zoom
 * (`webFrame.setZoomFactor`), which zooms this frame alone — never
 * Chromium's zoom per host in the shared profile, which zoomed the same
 * site in every Workspace. A zoom the person makes later is told on the
 * same channel. It sends nothing else, and DevHub answers this channel on
 * the tab's own `webContents.ipc` only: no other channel of DevHub's is
 * heard from a browser page — every one is behind `pageIpc` (`../pageIpc.ts`),
 * which answers DevHub's own pages only. Its world is never an Agent's: the
 * debugger mux refuses every road into it (`worlds.ts`), because an Agent
 * paused here once had `ipcRenderer` in scope.
 *
 * CommonJS of its own (`.cts`), with only `electron` to require: a
 * sandboxed preload has no module resolver. Its channel is spelled out
 * here, the same as `BROWSER_ZOOM_CHANNEL` (a test holds them equal).
 */

import { ipcRenderer, webFrame } from "electron";

const CHANNEL = "devhub:browser-page-zoom";

function apply(factor: unknown): void {
	if (typeof factor === "number" && Number.isFinite(factor) && factor > 0)
		webFrame.setZoomFactor(factor);
}

apply(ipcRenderer.sendSync(CHANNEL));
ipcRenderer.on(CHANNEL, (_event, factor: unknown) => {
	apply(factor);
});
