/**
 * Opening a `devhub:` link from outside DevHub (`docs/orchestrator.md`, "And
 * opens one from outside DevHub").
 *
 * DevHub says it is the application for the scheme twice: in the packaged
 * bundle's `Info.plist`, which is what Launch Services reads, and with
 * `app.setAsDefaultProtocolClient` at startup, which makes this copy the one a
 * link goes to when more than one DevHub is on the Mac.
 */

import { electron } from "../electron.js";
import { DEVHUB_SCHEME, isDevhubLink } from "../../model/devhubLink.js";
import { EarlyOpens, type Open, type ReportFailure } from "./earlyOpens.js";

/** As Electron and `Info.plist` spell it: no colon. */
const DEVHUB_URL_SCHEME = DEVHUB_SCHEME.replace(/:$/u, "");

/**
 * A `devhub:` link an extension follows (`links.open`), as a chip in DevHub is
 * followed. One that leads nowhere is said once, as DevHub's own notice, and
 * the extension's call is answered either way: the notice is the click's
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

export function devhubUrlsIn(argv: readonly string[]): string[] {
	return argv.filter((arg) => isDevhubLink(arg.trim()));
}

/** The one queue, answered by `main.ts`. */
export const devhubUrlOpens = new EarlyOpens();

/**
 * `open-url` for macOS, listened for as early as `watchForFinderOpens` does and
 * for its reason; the launch's own command line for the platforms that pass the
 * link there.
 */
export function watchForDevhubUrls(argv: readonly string[]): void {
	electron.app.on("open-url", (event, url) => {
		event.preventDefault();
		devhubUrlOpens.offer(url);
	});
	offerDevhubUrls(argv);
}

/** A second launch's command line, handed over by the single-instance lock. */
export function offerDevhubUrls(argv: readonly string[]): void {
	for (const url of devhubUrlsIn(argv)) devhubUrlOpens.offer(url);
}

/**
 * The packaged app of the default profile only: a source run is another DevHub
 * with other Agents, and a link from outside means the one the person uses.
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
