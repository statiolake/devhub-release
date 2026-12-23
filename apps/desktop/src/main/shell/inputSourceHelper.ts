/**
 * The input source port, answered by `devhub-input-source`.
 *
 * The Text Input Sources API is Carbon's and Electron's main process has no way
 * to call it, so a small program does (`main/native/inputSource.c`, compiled by
 * the desktop build into `out/native`). It is started once, when the keyboard
 * is installed, and kept: a chord's switch is then one line on a pipe, which
 * costs hundredths of a millisecond, where a process per chord would cost more
 * than the switch itself. It ends when DevHub does, because its stdin closes.
 *
 * Its protocol is in the C file. Replies come back in the order the requests
 * went, so the requests waiting for one are a queue.
 *
 * A helper that cannot be started, or that stops, fails every request from
 * then on with the same `input_source_unavailable`; which of those reaches the
 * person, and how often, is `ChordInputSource`'s to decide.
 */

import { dirname } from "node:path";

import {
	errorWireAt,
	failureText,
	NamedFailure,
	withDetail,
} from "../../model/failure.js";
import {
	type LineProcess,
	PendingRequests,
	spawnLineProcess,
} from "../process/lineProcess.js";
import type { MachineCommand } from "../runtime/runtime.js";
import { nativeHelperPath } from "./appRoot.js";
import type { InputSourcePort } from "./chordInputSource.js";

const INPUT_SOURCE_HELPER = "devhub-input-source";

/**
 * The port chords switch on this platform: the helper, where the build puts
 * it under DevHub's own code, on macOS — the one platform whose input methods
 * take a chord's second key, and the only one the build makes the helper for
 * (`scripts/build-native.mjs`). Elsewhere there is none, and nothing is
 * started. On macOS a helper that is missing is a failure like any other.
 */
export function chordInputSourcePort(
	platform: NodeJS.Platform = process.platform,
	path = nativeHelperPath(INPUT_SOURCE_HELPER),
): InputSourceHelper | undefined {
	if (platform !== "darwin") return undefined;
	return new InputSourceHelper(path);
}

function unavailable(detail: string): NamedFailure {
	return new NamedFailure(
		withDetail(errorWireAt("input_source_unavailable"), detail),
	);
}

export class InputSourceHelper implements InputSourcePort {
	readonly #child: LineProcess;
	readonly #waiting: PendingRequests<string>;
	/** Requests sent, and lines come back: the nth line answers the nth request. */
	#asked = 0;
	#answered = 0;
	#broken: NamedFailure | undefined;

	constructor(private readonly path: string) {
		this.#child = spawnLineProcess(
			{
				file: path,
				args: [],
				env: { ...process.env } as MachineCommand["env"],
			},
			dirname(path),
		);
		this.#waiting = new PendingRequests(this.#child);
		this.#child.onLine((line) => {
			this.#answered += 1;
			this.#waiting.answer(String(this.#answered), line);
		});
	}

	async selectAscii(): Promise<void> {
		const reply = await this.#request("ascii");
		if (reply[0] === "unchanged" && reply.length === 2) return;
		if (reply[0] === "switched" && reply.length === 3) return;
		// DevHub's own helper answering outside its protocol: a broken build.
		throw new Error(`${this.path} answered "ascii" with "${reply.join("\t")}"`);
	}

	async #request(line: string): Promise<readonly string[]> {
		this.#asked += 1;
		const answer = this.#waiting.wait(String(this.#asked));
		if (!this.#waiting.ended.aborted) this.#child.send(line);
		let fields: readonly string[];
		try {
			fields = (await answer).split("\t");
		} catch (failure: unknown) {
			this.#broken ??= unavailable(failureText(failure));
			throw this.#broken;
		}
		if (fields[0] === "error") throw unavailable(fields.slice(1).join(" "));
		return fields;
	}
}
