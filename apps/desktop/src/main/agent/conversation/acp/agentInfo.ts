/** What an ACP agent says it is, asked without opening a session. */

import type { LineProcess } from "../../../process/lineProcess.js";
import { isJsonObject, type JsonValue } from "../../../../model/jsonValue.js";
import { acpInitialize, agentInfoOf, type AcpAgentInfo } from "./initialize.js";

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
				message = JSON.parse(line) as JsonValue;
			} catch {
				reject(
					new Error(
						`the ACP server wrote a line that is not JSON: ${line.slice(0, 200)}`,
					),
				);
				return;
			}
			if (!isJsonObject(message)) return;
			const { id, result, error } = message;
			if (id !== 0) return;
			if (error !== undefined) {
				reject(
					new Error(
						`the ACP server refused initialize: ${JSON.stringify(error)}`,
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
