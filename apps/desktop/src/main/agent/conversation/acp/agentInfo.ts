/** What an ACP agent says it is, asked without opening a session. */

import { programJson } from "../../../../model/programSaid.js";
import type { LineProcess } from "../../../process/lineProcess.js";
import { isJsonObject, type JsonValue } from "../../../../model/jsonValue.js";
import { acpInitialize, agentInfoOf, type AcpAgentInfo } from "./initialize.js";
import { rpcErrorWords } from "./wire.js";

/**
 * Ask an ACP server what it is: `initialize` alone, whose answer names the
 * agent (`agentInfo`). No session is opened. Lines that do not answer it (a
 * notification) are not read.
 */
export function acpAgentInfo(
	child: LineProcess,
	clientVersion: string,
): Promise<AcpAgentInfo> {
	return new Promise((resolve, reject) => {
		const fail = () => {
			reject(child.ended.reason as Error);
		};
		if (child.ended.aborted) {
			fail();
			return;
		}
		child.ended.addEventListener("abort", fail, { once: true });
		child.onLine((line) => {
			let message: JsonValue;
			try {
				message = programJson("the ACP server", line) as JsonValue;
			} catch (error) {
				reject(error as Error);
				return;
			}
			if (!isJsonObject(message)) return;
			const { id, result, error } = message;
			if (id !== 0) return;
			if (error !== undefined) {
				reject(
					new Error(
						`the ACP server refused initialize: ${rpcErrorWords(error)}`,
					),
				);
				return;
			}
			resolve(agentInfoOf(result));
		});
		child.send({
			jsonrpc: "2.0",
			id: 0,
			method: "initialize",
			params: acpInitialize(clientVersion),
		});
	});
}
