/**
 * The person's comments, drawn as pins over the page (`docs/browser.md`,
 * "Comments on a page"): a numbered mark at each commented element's corner
 * and a thin outline round it, where the element is now.
 *
 * **Never in the page.** As the Agent's cursor is (`agentCursor.ts`), the
 * pins are a transparent window of DevHub's own over the tab, ignoring the
 * mouse, so every press reaches the page and the page can neither see nor
 * break them. Where each element is comes from DevHub's isolated world
 * (`browserComments.ts`), in the page's CSS pixels, scaled here by the zoom
 * DevHub set. The window is put on screen only while DevHub's window has the
 * focus, and is then kept: what comes and goes is what it draws.
 */

import { electron } from "../electron.js";
import type { PaneRect } from "./agentCursor.js";
import type { BrowserTab } from "./types.js";

/** One pin as drawn: its number in the list, and where its element is in the view. */
export interface DrawnPin {
	readonly n: number;
	readonly rect: PaneRect;
}

export class CommentPins {
	private view: Electron.BrowserWindow | undefined;
	private parentMoved: (() => void) | undefined;
	private tab: BrowserTab | undefined;
	private placed:
		| { window: Electron.BaseWindow; rect: Electron.Rectangle }
		| undefined;
	private pins: readonly DrawnPin[] = [];

	/** The tab in front, laid at `rect` in `window`, or none on screen. */
	place(
		tab: BrowserTab | undefined,
		placed:
			| { window: Electron.BaseWindow; rect: Electron.Rectangle }
			| undefined,
	): void {
		if (tab !== this.tab) this.pins = [];
		this.tab = tab;
		this.placed = placed;
		this.sync();
	}

	/** The tab the pins are over, when it is on screen. */
	shownTab(): BrowserTab | undefined {
		return this.placed === undefined ? undefined : this.tab;
	}

	/** What is drawn now: for tests. */
	current(): readonly DrawnPin[] {
		return this.pins;
	}

	/** The window, for tests. */
	window(): Electron.BrowserWindow | undefined {
		return this.view;
	}

	/** Draw these pins over `tab`, if it is the tab on screen. */
	draw(tab: BrowserTab, pins: readonly DrawnPin[]): void {
		if (tab !== this.tab) return;
		if (JSON.stringify(pins) === JSON.stringify(this.pins)) return;
		this.pins = pins;
		this.sync();
	}

	forget(tab: BrowserTab): void {
		if (tab === this.tab) this.place(undefined, undefined);
	}

	dispose(): void {
		this.parentMoved?.();
		if (this.view !== undefined && !this.view.isDestroyed())
			this.view.destroy();
		this.view = undefined;
	}

	private sync(): void {
		const shown =
			this.tab !== undefined &&
			this.placed !== undefined &&
			this.pins.length > 0;
		if (!shown) {
			this.render([]);
			return;
		}
		const { window } = this.placed!;
		const view = this.ensureView(window);
		this.position();
		this.reveal(view, window);
		this.render(this.pins);
	}

	private reveal(
		view: Electron.BrowserWindow,
		parent: Electron.BaseWindow,
	): void {
		if (view.isDestroyed() || view.isVisible()) return;
		if (!parent.isFocused()) return;
		view.showInactive();
	}

	private position(): void {
		const view = this.view;
		const placed = this.placed;
		if (view === undefined || view.isDestroyed() || placed === undefined)
			return;
		const content = placed.window.getContentBounds();
		view.setBounds({
			x: content.x + placed.rect.x,
			y: content.y + placed.rect.y,
			width: placed.rect.width,
			height: placed.rect.height,
		});
	}

	private ensureView(parent: Electron.BaseWindow): Electron.BrowserWindow {
		if (this.view !== undefined && !this.view.isDestroyed()) return this.view;
		const view = new electron.BrowserWindow({
			parent,
			show: false,
			frame: false,
			transparent: true,
			backgroundColor: "#00000000",
			hasShadow: false,
			focusable: false,
			resizable: false,
			movable: false,
			skipTaskbar: true,
			webPreferences: {
				sandbox: true,
				contextIsolation: true,
				nodeIntegration: false,
				spellcheck: false,
			},
		});
		view.setIgnoreMouseEvents(true);
		void view.webContents.loadURL(
			`data:text/html;charset=utf-8,${encodeURIComponent(PINS_HTML)}`,
		);
		view.webContents.on("did-finish-load", () => this.render(this.pins));
		const follow = () => this.position();
		const focused = () => {
			if (this.pins.length > 0 && this.placed !== undefined)
				this.reveal(view, parent);
		};
		parent.on("move", follow);
		parent.on("resize", follow);
		parent.on("focus", focused);
		this.parentMoved = () => {
			parent.off("move", follow);
			parent.off("resize", follow);
			parent.off("focus", focused);
		};
		this.view = view;
		return view;
	}

	private render(pins: readonly DrawnPin[]): void {
		const contents = this.view?.webContents;
		if (
			contents === undefined ||
			contents.isDestroyed() ||
			contents.isLoading()
		)
			return;
		void contents
			.executeJavaScript(`window.draw && window.draw(${JSON.stringify(pins)})`)
			.catch(() => undefined);
	}
}

/**
 * The pins' page: nothing of a site's. An amber mark ringed in white and a
 * thin amber outline hold on a light page and a dark one alike, and are not
 * the Agent's blue.
 */
const PINS_HTML = `<!doctype html><meta charset=utf-8><style>
html,body{margin:0;height:100%;overflow:hidden;background:transparent;font:700 11px/1 system-ui,-apple-system,sans-serif}
.o{position:fixed;border-radius:4px;box-shadow:0 0 0 1.5px rgb(217 119 6/85%);pointer-events:none}
.p{position:fixed;min-width:18px;height:18px;margin:-9px 0 0 -9px;padding:0 4px;box-sizing:border-box;border-radius:9px;background:#d97706;color:#fff;display:flex;align-items:center;justify-content:center;box-shadow:0 0 0 1.5px #fff,0 1px 3px rgb(0 0 0/35%);pointer-events:none}
</style><body></body>
<script>
window.draw=(pins)=>{document.body.textContent="";for(const p of pins){const o=document.createElement("div");o.className="o";o.style.left=(p.rect.x-2)+"px";o.style.top=(p.rect.y-2)+"px";o.style.width=(p.rect.width+4)+"px";o.style.height=(p.rect.height+4)+"px";const m=document.createElement("div");m.className="p";m.textContent=String(p.n);m.style.left=Math.max(9,p.rect.x)+"px";m.style.top=Math.max(9,p.rect.y)+"px";document.body.append(o,m);}};
</script>`;
