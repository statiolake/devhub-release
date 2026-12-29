/**
 * What a verb (`driver.ts`) and a script's call (`script.ts`) both do to a
 * page: go to an address, load it again, run the Agent's JavaScript, take a picture. Each
 * road adds only how it is asked and how the answer is given back: `asked`
 * is what the road calls it (`page.goto: `), before what went wrong.
 */

import type { PageOperations } from "../../browserScript/protocol.js";
import { programSaid } from "../../model/programSaid.js";
import { Refusal } from "../../model/refusal.js";
import { agentCommand } from "./agentAct.js";
import { NotTheAgentsTurn } from "./control.js";
import type { MuxClient } from "./debuggerMux.js";
import { screenshotRefusal } from "./loginFill.js";
import { nodeOf } from "./pageHands.js";
import { thrownWords, type EvaluateResult } from "./pageThrown.js";
import { documentBox, objectOf } from "./pagePoint.js";
import type { BrowserTab } from "./types.js";

/**
 * Go to `url`, where the page's connection lets an Agent (`debuggerMux.ts`). Answers the document on its way, by its loader; none for a
 * move within the document (a #fragment), which is done.
 */
export async function goTo(
	client: MuxClient,
	url: string,
	asked = "",
): Promise<string | undefined> {
	const { errorText, loaderId } = (await client.send("Page.navigate", {
		url,
	})) as { errorText?: string; loaderId?: string };
	if (errorText !== undefined && errorText.length > 0)
		throw new Refusal(
			`${asked}${programSaid(url)} への移動に失敗した: ${programSaid(errorText)}`,
		);
	return loaderId;
}

/** Load the page again: the page's own reload (`guestCommands.ts`). */
export async function reload(client: MuxClient): Promise<void> {
	await client.send("Page.reload");
}

/**
 * Run the Agent's own JavaScript in the page and answer its value: an
 * expression, or a function of the element `ref` names.
 */
export async function evaluate(
	tab: BrowserTab,
	client: MuxClient,
	code:
		| { readonly expression: string }
		| { readonly function: string; readonly ref: string },
	asked = "",
): Promise<unknown> {
	const method = "ref" in code ? "Runtime.callFunctionOn" : "Runtime.evaluate";
	agentCommand(tab, method);
	const { result, exceptionDetails } = (await tab.mux.guard.sending(
		method,
		{},
		undefined,
		async () =>
			client.send(method, {
				...("ref" in code
					? {
							objectId: await objectOf(client.send, {
								backendNodeId: await nodeOf(client, code.ref),
							}),
							functionDeclaration: `function(){ return (${code.function})(this); }`,
						}
					: { expression: code.expression }),
				returnByValue: true,
				awaitPromise: true,
			}),
	)) as EvaluateResult;
	if (exceptionDetails !== undefined)
		throw new Refusal(
			`${asked}ページで動かした JavaScript が例外を投げた: ${programSaid(thrownWords(exceptionDetails))}`,
		);
	return result.value;
}

/** What a picture of a page is of, and how it is encoded. */
export interface PagePicture
	extends Pick<PageOperations["screenshot"]["takes"], "type" | "fullPage"> {
	/** One element, all of it. */
	readonly ref?: string;
}

/** A picture of the page, as base64: refused while a secret DevHub filled in is drawn as text. */
export async function capture(
	tab: BrowserTab,
	client: MuxClient,
	{ type, fullPage, ref }: PagePicture,
): Promise<string> {
	const mayBeTaken = async (): Promise<void> => {
		const shown = await screenshotRefusal(tab);
		if (shown !== undefined) throw new NotTheAgentsTurn(shown);
	};
	await mayBeTaken();
	let clip: Record<string, number> | undefined;
	// Past what is seen: the whole page, or all of an element larger than it.
	let beyond = fullPage;
	if (ref !== undefined) {
		const node = await nodeOf(client, ref);
		await client
			.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: node })
			.catch(() => undefined);
		const { inSight, ...box } = await documentBox(client.send, node);
		clip = { ...box, scale: 1 };
		beyond = !inSight;
	}
	const { data } = (await client.send("Page.captureScreenshot", {
		format: type,
		...(type === "jpeg" ? { quality: 90 } : {}),
		...(beyond ? { captureBeyondViewport: true } : {}),
		...(clip === undefined ? {} : { clip }),
	})) as { data: string };
	// The page may have shown it meanwhile.
	await mayBeTaken();
	return data;
}
