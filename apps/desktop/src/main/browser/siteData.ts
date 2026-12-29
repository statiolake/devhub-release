/**
 * Clearing what one site keeps in a profile: its cookies, storage, caches and
 * service workers (`docs/secrets.md`, "A site an Agent touched"). The person's
 * alone to ask for: it ends their sign-in there. With it goes the record that
 * an Agent touched the site, once nothing of the Agent's can be left.
 *
 * A page of the site that is open could write it all again, so each is left
 * first and loaded anew after. Its Back and Forward go: an entry keeps what
 * the page put in it, and a page kept whole goes on where it was.
 */

import type { BrowserTabId } from "../../model/browserTabId.js";
import { cookieHost } from "./cookieShapes.js";
import { type DocumentGuard, siteAt, siteTouches } from "./documentGuard.js";
import { EVERY_SITE, siteCalled } from "../../model/site.js";
import { failureText } from "../../model/failure.js";
import { Refusal } from "../../model/refusal.js";
import { joined } from "../../model/japaneseSpacing.js";
import { orLate } from "../orLate.js";

const CLOSE_THE_TAB = "そのタブを閉じてから、もう一度消してください。";

/** A loaded tab of the profile. */
export interface SitePage {
	readonly id: BrowserTabId;
	readonly contents: Electron.WebContents;
	readonly guard: DocumentGuard;
	/** The origins of its frames now. */
	origins(): readonly string[];
	/** Go to an empty page, unasked: settled when it is there or did not come. */
	leave(): Promise<void>;
	/** Load the page it was at before `leave`. */
	back(): void;
}

/** How long a page may take to go: one that does not is said by its tab. */
const LEAVE_MS = 10_000;
/** How often pages of the site that keep coming are left, before it is given up. */
const TURNS = 6;

/** What a site keeps; `localStorage` has each tab's session storage and `cache` the scripts' caches with it (measured). */
const KEPT = [
	"backgroundFetch",
	"cache",
	"cookies",
	"fileSystems",
	"indexedDB",
	"localStorage",
	"serviceWorkers",
	"webSQL",
] as const;

/**
 * Clear all that `site`, or every one (`EVERY_SITE`), keeps in the profile of
 * `session`, whose loaded tabs `pages` gives. Throws when it is not known to be cleared: the record of the
 * Agent's touch stands then.
 */
export async function clearSite(
	session: Electron.Session,
	site: string,
	pages: () => readonly SitePage[],
): Promise<void> {
	const touches = siteTouches(session);
	const every = site === EVERY_SITE;
	const called = siteCalled(site);
	// An empty page's origin is no site's.
	const ofSite = (place: string): boolean =>
		every ? !["", "null"].includes(siteAt(place)) : siteAt(place) === site;
	const cookies = async () =>
		(await session.cookies.get({}))
			.map((one) => cookieHost(one.domain))
			.filter(ofSite);
	// What is stored is of an origin each: those Agents touched, those that
	// are open, and the site's own.
	const origins = new Set(touches.of(site)?.origins.filter(ofSite));
	for (const host of every ? [] : [site, ...(await cookies())])
		for (const scheme of ["https", "http"]) origins.add(`${scheme}://${host}`);

	const left = new Map<Electron.WebContents, SitePage>();
	try {
		let times = touches.times(site);
		// Cleared twice with no page of the site there: a worker that was
		// ending may have written after the first.
		for (let clean = 0, turn = 0; clean < 2; turn += 1) {
			if (turn === TURNS)
				throw new Refusal(
					`${joined(called, "のページ")}が開かれ続けるため、データを消し切れていません。エージェントが操作しているタブを閉じるか止めてから、もう一度消してください。`,
				);
			const holding = pages().filter((one) => one.origins().some(ofSite));
			// It was there after the last clear, and may have written.
			if (holding.length > 0) clean = 0;
			for (const page of holding) {
				page
					.origins()
					.filter(ofSite)
					.forEach((one) => origins.add(one));
				left.set(page.contents, page);
				await gone(page, ofSite);
			}
			for (const { contents, guard } of pages()) {
				const history = contents.navigationHistory;
				const been = history.getAllEntries().map(({ url }) => url);
				if (!left.has(contents) && !been.some(ofSite)) continue;
				for (const url of been)
					if (ofSite(url)) origins.add(new URL(url).origin);
				history.clear();
				guard.historyCleared();
			}
			if (clean === 0) times = touches.times(site);
			const coming = hearComing(pages(), ofSite);
			try {
				await session.clearData({
					dataTypes: [...KEPT],
					...(every ? {} : { origins: [...origins] }),
				});
			} finally {
				coming.stop();
			}
			clean =
				coming.came() || pages().some((one) => one.origins().some(ofSite))
					? 0
					: clean + 1;
		}
		const still = await cookies();
		if (still.length > 0)
			throw new Refusal(
				`${joined(called, "の Cookie")} が消し終わったあとも残っています (${[...new Set(still)].join("、")})。もう一度消してください。`,
			);
		if (!touches.cleared(site, times))
			throw new Refusal(
				`${joined(called, "のデータ")}を消しているあいだに、エージェントがまた${every ? "サイト" : "このサイト"}に触れました。エージェントを止めてから、もう一度消してください。`,
			);
		for (const { guard } of left.values()) guard.emptied();
	} finally {
		for (const page of left.values())
			if (!page.contents.isDestroyed()) page.back();
	}
}

/** `page` goes to an empty page; what an Agent left on in it is taken off, as it would act on the next one too. */
async function gone(
	page: SitePage,
	ofSite: (place: string) => boolean,
): Promise<void> {
	const went = (async () => {
		const { left } = await page.guard.takeOff();
		if (left.length > 0)
			throw new Refusal(
				`タブ ${String(page.id)} でエージェントが有効にしたものを外せません: ${left.join("、")}。${CLOSE_THE_TAB}`,
			);
		await page.leave();
	})();
	try {
		await orLate(went, LEAVE_MS, undefined);
	} catch (error) {
		if (error instanceof Refusal) throw error;
		throw new Refusal(
			`タブ ${String(page.id)} のページを離れられません (${failureText(error)})。${CLOSE_THE_TAB}`,
		);
	}
	if (page.origins().some(ofSite))
		throw new Refusal(
			`タブ ${String(page.id)} がこのサイトのページを離れません。${CLOSE_THE_TAB}`,
		);
}

/** Whether a page of the site starts to load in one of `pages`: it may be one a worker still serves. */
function hearComing(
	pages: readonly SitePage[],
	ofSite: (place: string) => boolean,
): { came(): boolean; stop(): void } {
	let came = false;
	const heard = (details: { readonly url: string }): void => {
		if (ofSite(details.url)) came = true;
	};
	for (const { contents } of pages) contents.on("did-start-navigation", heard);
	return {
		came: () => came,
		stop: () => {
			for (const { contents } of pages)
				if (!contents.isDestroyed())
					contents.off("did-start-navigation", heard);
		},
	};
}
