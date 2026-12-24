/** How DevHub greets `codex app-server`, whatever it asks it for. */

import { devhubClient } from "../clientInfo.js";
import type { InitializeParams } from "./protocol/InitializeParams.js";

/**
 * `initialize`'s parameters. The stable surface only, unless `profiles`:
 * a turn's permission profile (`modes.ts`) is one of the experimental fields.
 */
export const codexInitialize = (clientVersion: string, profiles = false) =>
	({
		clientInfo: devhubClient(clientVersion),
		capabilities: { experimentalApi: profiles, requestAttestation: false },
	}) satisfies InitializeParams;

/** What DevHub says once `initialize` is answered: from here the server takes requests. */
export const INITIALIZED = { method: "initialized" } as const;
