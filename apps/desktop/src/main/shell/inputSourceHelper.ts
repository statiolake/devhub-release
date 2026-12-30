/**
 * The input source port, answered by `devhub-input-source`
 * (`main/native/inputSource.c`, with its protocol).
 *
 * A helper that cannot be started, or that stops, fails every request from then
 * on with the same `input_source_unavailable`.
 */

import { namedFailureAt } from "../../model/failure.js";
import { dirname } from "node:path";

import { failureText, NamedFailure } from "../../model/failure.js";
import {
	type LineProcess,
	PendingRequests,
	spawnLineProcess,
} from "../process/lineProcess.js";
import type { MachineCommand } from "../runtime/runtime.js";
import { nativeHelperPath } from "./appRoot.js";
import type { InputSourcePort } from "./chordInputSource.js";

/**
 * The helper, on macOS: the one platform whose input methods take a chord's
 * second key. On macOS one that is missing is a failure like any other.
 */
export function chordInputSourcePort(
	platform: NodeJS.Platform = process.platform,
	path = nativeHelperPath("inputSource"),
): InputSourceHelper | undefined {
	if (platform !== "darwin") return undefined;
	return new InputSourceHelper(path);
}

function unavailable(detail: string): NamedFailure {
	return namedFailureAt("input_source_unavailable", detail);
}

export class InputSourceHelper implements InputSourcePort {
	readonly #child: LineProcess;
	readonly #waiting: PendingRequests<string>;
	/** The nth line answers the nth request. */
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
