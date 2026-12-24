/** Claude's plan limits, asked of `claude -p`. */

import { AGENT_KIND_NAMES } from "../../../../model/agentProfile.js";
import type { UsageReading } from "../../../../model/usage.js";
import { Refusal } from "../../../../model/refusal.js";
import {
	type LineProcess,
	PendingRequests,
	saidBy,
} from "../../../process/lineProcess.js";
import type { UsageSource } from "../usageSource.js";
import { decodeReceived } from "./decode.js";
import { decodeUsage } from "./usageWindows.js";

type ClaudeAnswer = Extract<
	ReturnType<typeof decodeReceived>,
	{ type: "control_response" }
>["outcome"];

/**
 * `claude -p` in stream-json, asked with control requests only.
 *
 * A line that is not a control response is not an answer to anything the
 * reader asked, and is not read: with no message ever sent, nothing a
 * conversation says can follow.
 */
export class ClaudeUsageSource implements UsageSource {
	readonly #pending: PendingRequests<ClaudeAnswer>;
	#next = 0;

	constructor(private readonly child: LineProcess) {
		this.#pending = new PendingRequests(child);
		child.onLine((line) => {
			this.#line(line);
		});
	}

	close(): void {
		this.child.kill();
	}

	async open(): Promise<void> {
		await this.#request("initialize");
	}

	async read(): Promise<UsageReading | undefined> {
		return decodeUsage(await this.#request("get_usage"), undefined);
	}

	async #request(subtype: "initialize" | "get_usage") {
		// `skip_behaviors`: get_usage otherwise also scans the session history
		// for its "behaviors" recommendations, which a readout never shows.
		this.#next += 1;
		const id = `devhub-usage-${String(this.#next)}`;
		const answer = this.#pending.wait(id);
		this.child.send({
			type: "control_request",
			request_id: id,
			request:
				subtype === "get_usage"
					? { subtype, skip_behaviors: true }
					: { subtype },
		});
		const outcome = await answer;
		if (!outcome.ok) {
			throw new Refusal(
				`claude refused ${subtype}: ${outcome.error}`,
				`Claude が使用量の問い合わせを断りました${saidBy(AGENT_KIND_NAMES.claude, outcome.error)}。`,
			);
		}
		return outcome.payload;
	}

	#line(line: string): void {
		try {
			let type: unknown;
			try {
				type = (JSON.parse(line) as { type?: unknown }).type;
			} catch {
				throw new Error(
					`claude wrote a line that is not JSON: ${line.slice(0, 200)}`,
				);
			}
			if (type !== "control_response") return;
			const decoded = decodeReceived(line, undefined);
			if (decoded.type !== "control_response") {
				throw new Error(`a control response decoded as ${decoded.type}`);
			}
			this.#pending.answer(decoded.requestId, decoded.outcome);
		} catch (failure) {
			// Read where it arrived, said where it is waited on: the reader
			// stops on it.
			this.#pending.fail(failure);
		}
	}
}
