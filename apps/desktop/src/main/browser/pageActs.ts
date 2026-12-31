/**
 * What a verb (`driver.ts`) and a script's call (`script.ts`) both do to a
 * page: each road adds only how it is asked and how the answer is given back.
 * `asked`: what the road calls it (`page.goto: `), before what went wrong.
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
 * Answers the document on its way, by its loader; none for a move within the
 * document (a #fragment), which is done.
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

export async function reload(client: MuxClient): Promise<void> {
	await client.send("Page.reload");
}

/**
 * The Agent's own JavaScript: an expression, or a function of the element `ref`
 * names. Answers its value.
 */
export async function evaluate(
	tab: BrowserTab,
	client: MuxClient,
	code:
		| { readonly kind: "expression"; readonly expression: string }
		| {
				readonly kind: "function";
				readonly function: string;
				readonly ref: string;
		  },
	asked = "",
): Promise<unknown> {
	const method =
		code.kind === "function" ? "Runtime.callFunctionOn" : "Runtime.evaluate";
	agentCommand(tab, method);
	const { result, exceptionDetails } = (await tab.mux.guard.sending(
		method,
		{},
		undefined,
		async () =>
			client.send(method, {
				...(code.kind === "function"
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

export interface PagePicture
	extends Pick<PageOperations["screenshot"]["takes"], "type" | "fullPage"> {
	/** One element, all of it. */
	readonly ref?: string;
}

/** As base64; refused while a secret DevHub filled in is in sight. */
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
