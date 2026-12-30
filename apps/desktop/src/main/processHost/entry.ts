/**
 * The process host: a utility process that starts DevHub's children
 * (`docs/process-model.md`). It holds nothing between runs and decides nothing:
 * deadlines, cancellation and what a failure means stay in main (`runBounded`,
 * `openByteStream`).
 */

import type { EventPort } from "../../ipc/eventPort.js";
import { parentPort } from "../process/parentPort.js";
import { failureText } from "../../model/failure.js";
import { runChildHere, type ChildRun } from "../terminal/childRun.js";
import { tellOwnSshTo } from "../terminal/ownSsh.js";
import {
	runStreamHere,
	type StreamEnds,
	type StreamRun,
	readByCaller,
} from "../terminal/streamRun.js";
import { streamEndsOf, type FromHost, type ToHost } from "./protocol.js";

const port = parentPort<EventPort>("the process host");
const runs = new Map<number, ChildRun>();
const streams = new Map<number, StreamRun>();
const say = (message: FromHost) => port.postMessage(message);
tellOwnSshTo(say);

function stream(id: number, run: StreamRun, ends: StreamEnds) {
	streams.set(id, run);
	if (readByCaller(ends)) {
		void (async () => {
			for await (const chunk of run.stdout)
				say({ type: "stream-data", id, chunk: new Uint8Array(chunk) });
		})();
	}
	void run.exit.then((exit) => {
		streams.delete(id);
		say({ type: "stream-ended", id, exit });
	});
}

port.on("message", ({ data, ports }) => {
	const message = data as ToHost;
	switch (message.type) {
		case "kill":
			runs.get(message.id)?.kill();
			runs.delete(message.id);
			say({ type: "killed", id: message.id });
			return;
		case "stream-kill":
			streams.get(message.id)?.kill();
			say({ type: "killed", id: message.id });
			return;
		case "stream": {
			const given = ports ?? [];
			try {
				const ends = streamEndsOf(message.ports, given);
				stream(message.id, runStreamHere(message.spawn, ends), ends);
			} catch (error: unknown) {
				for (const port of given) port.close();
				say({
					type: "stream-ended",
					id: message.id,
					exit: {
						kind: "spawn-error",
						error: { message: failureText(error), code: undefined },
					},
				});
			}
			return;
		}
		case "run":
			break;
	}
	const { id, request } = message;
	let run: ChildRun;
	try {
		run = runChildHere(
			request,
			request.streamOutput
				? (chunk, stream) =>
						say({ type: "output", id, chunk: new Uint8Array(chunk), stream })
				: undefined,
		);
	} catch (error: unknown) {
		say({ type: "threw", id, message: failureText(error) });
		return;
	}
	runs.set(id, run);
	void run.outcome.then((outcome) => {
		if (!runs.delete(id)) return;
		say({ type: "ended", id, outcome });
	});
});
