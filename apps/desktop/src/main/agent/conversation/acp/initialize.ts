/** How DevHub greets an ACP agent, whatever it asks it for. */

import { isJsonObject, type JsonValue } from "../../../../model/jsonValue.js";
import { devhubClient } from "../clientInfo.js";
import { field, stringField } from "./wire.js";

/** The protocol version DevHub speaks. */
export const ACP_PROTOCOL_VERSION = 1;

/** What an ACP agent says it is in its answer to `initialize`. */
export interface AcpAgentInfo {
	/** What `startModes` and DevHub's own words of an agent are found by. */
	readonly name: string | undefined;
	/** Its name as the person reads it. */
	readonly title: string | undefined;
	readonly version: string | undefined;
}

/** What of it `answer`, the result of `initialize`, says. */
export function agentInfoOf(answer: JsonValue | undefined): AcpAgentInfo {
	const info = isJsonObject(answer) ? field(answer, "agentInfo") : undefined;
	const said = (key: string) =>
		isJsonObject(info) ? stringField(info, key) : undefined;
	return {
		name: said("name"),
		title: said("title"),
		version: said("version"),
	};
}

/**
 * `initialize`'s parameters. DevHub neither reads nor writes files for the
 * agent, nor runs its terminals: the agent does both itself, in the Workspace
 * it was started in (the adapter refuses any such request).
 */
export const acpInitialize = (clientVersion: string) => ({
	protocolVersion: ACP_PROTOCOL_VERSION,
	clientCapabilities: {
		fs: { readTextFile: false, writeTextFile: false },
		terminal: false,
	},
	clientInfo: devhubClient(clientVersion),
});
