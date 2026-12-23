/**
 * The clipboard, kept from a page a secret was filled into. A page's own copy
 * button works on the press it is given (`execCommand("copy")`, which nothing
 * asks about), so for as long as an Agent's press lets such a page copy, its
 * copy is stopped before it reaches the clipboard: a listener of DevHub's in
 * each of its frames ends the `copy` and `cut` it begins. A page that listens
 * on its window for them itself, from before, is heard first and may still
 * write; so the clipboard is looked at meanwhile too, and is put back as it was
 * once a value DevHub handed out is on it. The other road, the page's
 * `navigator.clipboard`, is a permission: refused there and then
 * (`BrowserHost`'s `heldPermission`).
 *
 * What anything else puts on the clipboard meanwhile stays, and a value that
 * was on it before the press is the person's. Their own press on that page ends
 * all of it (`letPersonCopy`): what they copy is theirs.
 */

import { failureText } from "../../model/failure.js";
import { electron } from "../electron.js";
import { handedOut } from "../secrets/handedOut.js";
import type { DevHubMethod } from "./debuggerMux.js";
import { DEVHUB_WORLD } from "./elementIdentity.js";
import type { PageSender } from "./pagePoint.js";

/** How long a press lets a page copy (Chromium's transient activation, 5 s), and a little. */
const COPIES_FOR_MS = 6_000;
const LOOK_MS = 50;

type Held = Record<string, Blob | Electron.ClipboardBookmark>;

/** The clipboard as it is, whole: read now, since an item reads itself late. */
async function held(): Promise<readonly Held[]> {
	return Promise.all(
		(await electron.clipboard.read()).map(async (item) =>
			Object.fromEntries(
				await Promise.all(
					item.types.map(
						async (type) => [type, await item.getType(type)] as const,
					),
				),
			),
		),
	);
}

/** Whether a value DevHub handed out is in any of its texts. */
async function secretIn(items: readonly Held[]): Promise<boolean> {
	for (const item of items)
		for (const one of Object.values(item)) {
			const text =
				one instanceof Blob
					? one.type.startsWith("text/")
						? await one.text()
						: ""
					: JSON.stringify(one);
			if (handedOut.masked(text) !== text) return true;
		}
	return false;
}

/** In DevHub's world of a frame: the document's copies and cuts end here until then. */
const STOP_COPIES_SOURCE = `function(forMs) {
  const first = globalThis.copiesStoppedUntil === undefined;
  globalThis.copiesStoppedUntil = Date.now() + forMs;
  if (!first) return;
  for (const type of ["copy", "cut"])
    addEventListener(type, (event) => {
      if (Date.now() > globalThis.copiesStoppedUntil) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }, true);
}`;

interface FrameTree {
	readonly frame: { readonly id: string };
	readonly childFrames?: readonly FrameTree[];
}

/** The page's debugger, as DevHub's own hand sends to it (`DebuggerMux.devhub`). */
interface KeptPage {
	readonly devhub: PageSender<DevHubMethod>;
}

async function stopCopies(page: KeptPage, forMs: number): Promise<void> {
	const { frameTree } = (await page.devhub("Page.getFrameTree", {})) as {
		frameTree: FrameTree;
	};
	const frames = (tree: FrameTree): readonly string[] => [
		tree.frame.id,
		...(tree.childFrames ?? []).flatMap(frames),
	];
	await Promise.all(
		frames(frameTree).map(async (frameId) => {
			const { executionContextId } = (await page.devhub(
				"Page.createIsolatedWorld",
				{
					frameId,
					worldName: DEVHUB_WORLD,
				},
			)) as { executionContextId: number };
			await page.devhub("Runtime.callFunctionOn", {
				executionContextId,
				functionDeclaration: STOP_COPIES_SOURCE,
				arguments: [{ value: forMs }],
			});
		}),
	);
}

/** The look at the clipboard under way: until when, for which page, and whether the person ended it. */
let looking: { until: number; page: KeptPage; ended: boolean } | undefined;

/** An Agent's input goes to a page a secret was filled into: called before it is sent. */
export async function keepClipboard(page: KeptPage): Promise<void> {
	await stopCopies(page, COPIES_FOR_MS).catch((error: unknown) => {
		// A frame that went meanwhile, mostly: the look below is there still.
		console.error(
			`[devhub] browser: a page with a secret was not kept from copying at an Agent's press; the clipboard is put back if it does: ${failureText(error)}`,
		);
	});
	if (looking !== undefined) {
		looking.until = Date.now() + COPIES_FOR_MS;
		looking.page = page;
		return;
	}
	const mine = { until: Date.now() + COPIES_FOR_MS, page, ended: false };
	looking = mine;
	let before: readonly Held[] = await held().catch((error: unknown) => {
		console.error(
			`[devhub] browser: the clipboard could not be read before an Agent's press on a page with a secret; it is emptied if the page copies the secret: ${failureText(error)}`,
		);
		return [];
	});
	// A value there already was not copied by this page.
	if (await secretIn(before)) {
		looking = undefined;
		return;
	}
	void (async () => {
		try {
			while (Date.now() < mine.until) {
				await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
				const now = await held();
				if (mine.ended) return;
				if (!(await secretIn(now))) {
					before = now;
					continue;
				}
				if (before.length === 0) electron.clipboard.clear();
				else
					await electron.clipboard.write(
						before.map((item) => new electron.ClipboardItem(item)),
					);
			}
		} catch (error) {
			// Unread, it may hold the value: emptied rather than left.
			electron.clipboard.clear();
			console.error(
				`[devhub] browser: the clipboard could not be looked at after an Agent's press on a page with a secret, and was emptied: ${failureText(error)}`,
			);
		} finally {
			if (looking === mine) looking = undefined;
		}
	})();
}

/** The person presses on that page: what it copies from here on is theirs. */
export async function letPersonCopy(page: KeptPage): Promise<void> {
	if (looking?.page !== page) return;
	looking.ended = true;
	looking = undefined;
	await stopCopies(page, -1);
}
