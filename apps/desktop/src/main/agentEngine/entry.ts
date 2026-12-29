/**
 * The conversation engine as an Electron utility process: `engine.ts` on the
 * port to main, with this machine's runtime for the hosts of the Agents on
 * it. Main starts it (`client.ts`) and starts it again if it ends.
 */

import type { ToEngine } from "./protocol.js";
import { parentPort } from "../process/parentPort.js";
import { LocalRuntime } from "../runtime/local.js";
import { SYSTEM_ENVIRONMENT } from "../runtime/machineScript.js";
import { ConversationEngine } from "./engine.js";
import type { EnginePort } from "./enginePages.js";

const port = parentPort<EnginePort>("the conversation engine");
let runtime: LocalRuntime | undefined;
const engine = new ConversationEngine({
	post: (message) => port.postMessage(message),
	localRuntime: () =>
		(runtime ??= new LocalRuntime(() => Promise.resolve(SYSTEM_ENVIRONMENT))),
});

port.on("message", ({ data, ports }) => {
	engine.receive(data as ToEngine, ports);
});
