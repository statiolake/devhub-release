/**
 * What an Agent may say to a page in DevHub's browser, over either road:
 * `devhub --tell browser …` or the CDP endpoint (`docs/browser.md`).
 *
 * One rule for both, and it is an allowlist. Measured on this Electron, a
 * page's own `webContents.debugger` is not confined to its page:
 * `Target.getTargets` lists DevHub's own windows, `Target.attachToTarget` on
 * one of them succeeds and `Runtime.evaluate` in that session runs in
 * DevHub's UI, and `Browser.close` quits DevHub. So nothing an Agent names
 * is passed through unless its whole domain acts inside the page, and from
 * `Target` only the auto-attach that follows the page's own frames and
 * workers.
 *
 * Pure: the gateway and the CLI driver ask, and a test holds it.
 */

/**
 * The domains whose every method acts inside the page it is sent to (or on
 * the browser's one profile, which an Agent driving it is signed in to
 * anyway). Everything else is refused: `Browser`, `Storage`, `SystemInfo`,
 * `Tethering`, `Memory`, `Tracing`, `HeadlessExperimental`, `Extensions`,
 * `PWA`, `BluetoothEmulation`, `Cast`, `DeviceAccess`, `FedCm`, …
 */
const PAGE_DOMAINS: ReadonlySet<string> = new Set([
	"Accessibility",
	"Animation",
	"Audits",
	"CSS",
	"CacheStorage",
	"Console",
	"DOM",
	"DOMDebugger",
	"DOMSnapshot",
	"DOMStorage",
	"Debugger",
	"Emulation",
	"Fetch",
	"HeapProfiler",
	"IO",
	"IndexedDB",
	"Input",
	"Inspector",
	"LayerTree",
	"Log",
	"Media",
	"Network",
	"Overlay",
	"Page",
	"Performance",
	"PerformanceTimeline",
	"Profiler",
	"Runtime",
	"Security",
	"ServiceWorker",
	"WebAudio",
	"WebAuthn",
]);

/**
 * The methods of a page domain that are not the page's all the same: a
 * download behaviour and a window are the browser's, `Page.close` is the
 * person's tab (`close` closes it through DevHub), and a crash is DevHub's
 * renderer. A page's file chooser and the files of an input are DevHub's:
 * a file leaves this Mac for a site only as the person allows
 * (`WorkspaceBrowser.sendFiles`, `FILES_MESSAGE`). `Page.bringToFront` is Chromium's activate-and-focus of the
 * web contents, which moves the keyboard into the page inside DevHub's
 * window, whatever the person was typing in: the CDP endpoint answers it
 * itself, as DevHub's tab in front (`cdpEndpoint.ts`), and it never reaches
 * Chromium.
 */
const PAGE_REFUSED: ReadonlySet<string> = new Set([
	"Page.bringToFront",
	"Page.close",
	"Page.crash",
	"Page.setInterceptFileChooserDialog",
	"DOM.setFileInputFiles",
	"Page.setDownloadBehavior",
	"Page.navigateToHistoryEntry",
	"Page.resetNavigationHistory",
	"Page.setWebLifecycleState",
]);

/**
 * From `Target`, only what follows the page's own children (iframes in
 * another process, workers) and what says what the page itself is. Every
 * other method names another target, a context or the browser.
 */
const PAGE_TARGET: ReadonlySet<string> = new Set([
	"Target.setAutoAttach",
	"Target.getTargetInfo",
	"Target.detachFromTarget",
]);

/** Whether a method may be sent to a page session, by any Agent, by either road. */
export function pageMethodAllowed(method: string): boolean {
	if (PAGE_TARGET.has(method)) return true;
	if (PAGE_REFUSED.has(method)) return false;
	const dot = method.indexOf(".");
	if (dot <= 0 || dot === method.length - 1) return false;
	return PAGE_DOMAINS.has(method.slice(0, dot));
}

/**
 * What a refusal says. The same words on both roads, so an Agent that reads
 * one recognises the other.
 */
export function refusedMethodMessage(method: string): string {
	if (method === "DOM.setFileInputFiles") return FILES_MESSAGE;
	return `${method} is not offered in DevHub's browser: only what acts inside your own pages is (docs/browser.md).`;
}

/** Why an input's files are not set by a command: what to do instead. */
export const FILES_MESSAGE =
	"files reach a page only through DevHub, as the person allows: 'devhub --tell browser file-upload --path F' (with --ref eN for an input, or for the file chooser the page opened).";

/** A command an Agent named that the policy refuses. */
export class PolicyRefusal extends Error {
	readonly method: string;
	constructor(method: string, why = refusedMethodMessage(method)) {
		super(why);
		this.method = method;
	}
}

/**
 * The browser-level methods the CDP endpoint answers itself, knowing only
 * the asking Agent's own tabs. Anything else at the browser level is
 * refused with `refusedMethodMessage`.
 */
export const BROWSER_METHODS = [
	"Browser.getVersion",
	"Browser.setDownloadBehavior",
	"Browser.grantPermissions",
	"Browser.resetPermissions",
	"Target.setAutoAttach",
	"Target.setDiscoverTargets",
	"Target.getTargetInfo",
	"Target.getTargets",
	"Target.createTarget",
	"Target.closeTarget",
	"Target.activateTarget",
	"Target.attachToTarget",
	"Target.detachFromTarget",
	"Target.getBrowserContexts",
	"Target.createBrowserContext",
	"Storage.getCookies",
	"Storage.setCookies",
	"Storage.clearCookies",
] as const;

/**
 * Whether a URL is one an Agent may navigate a page to: the web and a blank
 * page. Another scheme (`file:`, `devhub:`, `chrome:`, `javascript:`, a
 * custom app's) is refused on both roads; the person can still follow one
 * from the page, and is asked (`session.ts`).
 */
export function agentNavigable(url: string): boolean {
	return /^https?:\/\//iu.test(url) || url === "about:blank";
}

/**
 * What a refused navigation says, on every road (each prefixes what it
 * was asked): which URLs an Agent opens, and how it opens what it wanted —
 * a local HTML file served over http by the Agent, so it never reaches for
 * a browser of its own instead.
 */
export function notNavigableMessage(url: string): string {
	return `${url} is not a page an agent may open: http(s) and about:blank only. To look at a local HTML file, serve its folder over http in the background (python3 -m http.server 8000 --directory <folder>) and open http://localhost:8000/<file>; a dev server is its http://localhost:<port>/ address.`;
}
