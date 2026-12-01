/**
 * DevHub's IPC, heard from DevHub's own pages only (`docs/browser.md`,
 * "Worlds"; `docs/window-and-pages.md`).
 *
 * Electron's `ipcMain` is global: a handler registered on it answers every
 * renderer that can call `ipcRenderer`, whichever web contents it is. A tab
 * of DevHub's browser is one — its zoom preload has `ipcRenderer` — and
 * measured on this Electron, code run in that preload's world (an Agent
 * reached it through the debugger before `browser/worlds.ts`) invoked a
 * handler on `ipcMain` by name and was answered. So nothing in DevHub
 * registers on `ipcMain` itself: every handler goes through `pageIpc`, which
 * answers a sender only when it is one of DevHub's pages, and refuses any
 * other before the handler runs. One guard, here, not one per handler; and
 * a test (`pageIpc.test.ts`) fails on any main-process file that reaches
 * `ipcMain` another way.
 *
 * A DevHub page is the main frame of a web contents in the default session,
 * showing a document of DevHub's own scheme (`devhub-app://shell`,
 * `shell/shellPageProtocol.ts`). A browser tab is in another session (the
 * browser's profile, or a secret container's) and shows the web; a frame
 * inside a page has no preload and no IPC. A tab's one channel, its zoom, is
 * answered on that tab's own `webContents.ipc` (`browser/workspaceBrowser.ts`),
 * never here.
 */

import { electron } from "./electron.js";
import { SHELL_ORIGIN } from "./shell/shellPageProtocol.js";

type IpcMain = Electron.IpcMain;
type InvokeListener = Parameters<IpcMain["handle"]>[1];
type EventListener = Parameters<IpcMain["on"]>[1];

/** What the guard reads of an IPC event. */
export interface IpcSender {
	readonly sender: {
		readonly session: unknown;
		readonly mainFrame: unknown;
	};
	readonly senderFrame: { readonly url: string } | null;
}

/** The registrations DevHub makes: Electron's `ipcMain`, guarded. */
export type PageIpc = Pick<
	IpcMain,
	"handle" | "on" | "removeHandler" | "removeListener" | "off"
>;
/**
 * Whether an IPC event came from one of DevHub's own pages: the main frame
 * of a web contents in `defaultSession`, at `devhub-app://shell/…`.
 */
export function isDevhubPage(
	event: IpcSender,
	defaultSession: unknown = electron.session.defaultSession,
): boolean {
	try {
		const frame = event.senderFrame;
		if (frame === null || frame === undefined) return false;
		if (frame !== event.sender.mainFrame) return false;
		if (event.sender.session !== defaultSession) return false;
		return frame.url.startsWith(`${SHELL_ORIGIN}/`);
	} catch {
		// A frame or a web contents already gone: not a page to answer.
		return false;
	}
}

/** What a refused invoke says to the renderer that made it. */
export function refusedSenderMessage(channel: string): string {
	return `${channel} is DevHub's own: only DevHub's pages may ask it.`;
}

/**
 * `ipcMain`, with every listener behind `trusted`. A refused `invoke`
 * rejects; a refused `send` is dropped, and a refused `sendSync` answers
 * `null`, so the sender is not left waiting.
 */
export function guardIpc(
	ipcMain: PageIpc,
	trusted: (event: IpcSender) => boolean = (event) => isDevhubPage(event),
	refused: (channel: string, event: IpcSender) => void = warnRefused,
): PageIpc {
	const wrapped = new Map<string, Map<EventListener, EventListener>>();
	const wrapInvoke =
		(channel: string, listener: InvokeListener): InvokeListener =>
		(event, ...args) => {
			if (!trusted(event as unknown as IpcSender)) {
				refused(channel, event as unknown as IpcSender);
				throw new Error(refusedSenderMessage(channel));
			}
			return listener(event, ...args);
		};
	const wrapEvent = (
		channel: string,
		listener: EventListener,
	): EventListener => {
		const guarded: EventListener = (event, ...args) => {
			if (!trusted(event as unknown as IpcSender)) {
				refused(channel, event as unknown as IpcSender);
				try {
					event.returnValue = null;
				} catch {
					// Not a synchronous message.
				}
				return;
			}
			listener(event, ...args);
		};
		let byListener = wrapped.get(channel);
		if (byListener === undefined) {
			byListener = new Map();
			wrapped.set(channel, byListener);
		}
		byListener.set(listener, guarded);
		return guarded;
	};
	const unwrap = (channel: string, listener: EventListener): EventListener => {
		const guarded = wrapped.get(channel)?.get(listener);
		wrapped.get(channel)?.delete(listener);
		return guarded ?? listener;
	};
	const guard: PageIpc = {
		handle: (channel, listener) => {
			ipcMain.handle(channel, wrapInvoke(channel, listener));
		},
		on: (channel, listener) => {
			ipcMain.on(channel, wrapEvent(channel, listener));
			return guard as IpcMain;
		},
		removeHandler: (channel) => {
			ipcMain.removeHandler(channel);
		},
		removeListener: (channel, listener) => {
			ipcMain.removeListener(
				channel,
				unwrap(channel, listener as EventListener),
			);
			return guard as IpcMain;
		},
		off: (channel, listener) => {
			ipcMain.off(channel, unwrap(channel, listener as EventListener));
			return guard as IpcMain;
		},
	};
	return guard;
}

function warnRefused(channel: string, event: IpcSender): void {
	let from = "a gone frame";
	try {
		from = event.senderFrame?.url ?? from;
	} catch {
		// Gone.
	}
	console.warn(
		`[devhub] ipc: refused ${channel} from ${from}: not a DevHub page`,
	);
}

let shared: PageIpc | undefined;

/** The one way DevHub registers IPC: `ipcMain`, heard from DevHub's pages only. */
export function pageIpc(): PageIpc {
	shared ??= guardIpc(electron.ipcMain);
	return shared;
}
