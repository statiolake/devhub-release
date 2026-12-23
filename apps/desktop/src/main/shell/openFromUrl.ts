/**
 * Opening a `devhub:` link from outside DevHub: a click in Slack, Notes or a
 * browser, `open devhub:agent/3f2a9c1e` in a shell.
 *
 * DevHub says it is the application for the `devhub` URL scheme twice: in
 * the packaged bundle's `Info.plist` (`CFBundleURLTypes`,
 * `scripts/darwin_bundle.py`'s `url_types`), which is what Launch Services
 * reads, and with `app.setAsDefaultProtocolClient` at startup, which makes
 * this copy the one a link goes to when more than one DevHub is on the Mac.
 * Only the default profile's packaged app does the second: a source run
 * (`DEVHUB_PROFILE=dev`) is another DevHub with other Agents, and a link
 * from outside means the one the person uses.
 *
 * macOS hands the URL to the running application as `open-url` — never to a
 * second copy — and for a launch by URL it fires before `ready`, before there
 * is a model to find the place in. So the URLs are queued (`earlyOpens.ts`)
 * and answered once DevHub is ready (`main.ts`), one at a time, by `DevhubLinks.openDevhubUrl` — which follows
 * the link the way a chip inside DevHub is followed. Elsewhere (Linux, a
 * second launch with the URL as its argument) the URL arrives on the command
 * line instead, and `devhubUrlsIn` finds it there.
 */

import { electron } from "../electron.js";
import { isDevhubLink } from "../../model/devhubLink.js";
import { EarlyOpens, type Open, type ReportFailure } from "./earlyOpens.js";

/** The scheme, as Electron and `Info.plist` spell it: no colon. */
export const DEVHUB_URL_SCHEME = "devhub";

/**
 * A `devhub:` link an extension follows (`links.open`), as a chip in DevHub
 * is followed: through the one opener (`openDevhubUrl`), a link that leads
 * nowhere said where DevHub says such things (`link_unavailable`), once,
 * and the extension's call answered either way: the notice is the click's
 * answer, so the extension need not say it again.
 */
export async function followForExtension(
	url: string,
	open: Open,
	report: ReportFailure,
): Promise<void> {
	try {
		await open(url);
	} catch (error: unknown) {
		report(error);
	}
}

/** The `devhub:` links in a command line, in order: a launch's own, or a second one's. */
export function devhubUrlsIn(argv: readonly string[]): string[] {
	return argv.filter((arg) => isDevhubLink(arg.trim()));
}

/** The one queue: one macOS, one DevHub. Answered once there is a model (`main.ts`). */
export const devhubUrlOpens = new EarlyOpens();

/**
 * Start collecting links, before anything can follow them: `open-url` for
 * macOS, called from `main.ts` at module scope like `watchForFinderOpens`
 * (a launch by URL delivers it right after `will-finish-launching`), and the
 * launch's own command line for the platforms that pass it there.
 */
export function watchForDevhubUrls(argv: readonly string[]): void {
	electron.app.on("open-url", (event, url) => {
		event.preventDefault();
		devhubUrlOpens.offer(url);
	});
	for (const url of devhubUrlsIn(argv)) devhubUrlOpens.offer(url);
}

/** A second launch's command line, handed over by the single-instance lock. */
export function offerDevhubUrls(argv: readonly string[]): void {
	for (const url of devhubUrlsIn(argv)) devhubUrlOpens.offer(url);
}

/**
 * Be the application `devhub:` links open, when this is the DevHub a person
 * uses: the packaged app of the default profile. See the module comment.
 */
export function claimDevhubScheme(isDefaultProfile: boolean): void {
	const { app } = electron;
	if (!isDefaultProfile || !app.isPackaged) return;
	if (app.isDefaultProtocolClient(DEVHUB_URL_SCHEME)) return;
	if (!app.setAsDefaultProtocolClient(DEVHUB_URL_SCHEME))
		console.warn(
			"[devhub] could not make DevHub the application for devhub: links",
		);
}
