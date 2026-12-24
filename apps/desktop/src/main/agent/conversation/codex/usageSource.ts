/** Codex's plan limits, asked of `codex app-server`. */

import { AGENT_KIND_NAMES } from "../../../../model/agentProfile.js";
import type { UsageReading } from "../../../../model/usage.js";
import { Refusal } from "../../../../model/refusal.js";
import {
	type LineProcess,
	PendingRequests,
	saidBy,
} from "../../../process/lineProcess.js";
import type { UsageSource } from "../usageSource.js";
import { accountResponse, decodeLine, rateLimits } from "./decode.js";
import { codexInitialize, INITIALIZED } from "./initialize.js";
import type { GetAccountParams } from "./protocol/v2/GetAccountParams.js";
import { Reader } from "./reader.js";

/**
 * `codex app-server`, asked for its account and its rate limits.
 *
 * Notifications are not read — `account/rateLimits/updated` among them, which
 * says again what the next read says. A request *from* the server is refused
 * as a failure: a reader opens no thread, so there is nothing for Codex to
 * ask about, and leaving one unanswered could hold the server.
 */
export class CodexUsageSource implements UsageSource {
	readonly #pending: PendingRequests<
		| { readonly ok: true; readonly result: unknown }
		| { readonly ok: false; readonly error: string }
	>;
	readonly #reader = new Reader(undefined);
	#next = 0;

	constructor(
		private readonly child: LineProcess,
		private readonly clientVersion: string,
	) {
		this.#pending = new PendingRequests(child);
		child.onLine((line) => {
			this.#line(line);
		});
	}

	close(): void {
		this.child.kill();
	}

	async open(): Promise<void> {
		await this.#call("initialize", codexInitialize(this.clientVersion));
		this.child.send(INITIALIZED);
	}

	async read(): Promise<UsageReading | undefined> {
		const account = accountResponse(
			this.#reader,
			await this.#call("account/read", {} satisfies GetAccountParams),
		);
		if (account.account === null) {
			throw new Refusal(
				"codex is not signed in, so it has no limits to read. Run `codex login` in a terminal.",
				"Codex にサインインしていないため、上限を読めません。ターミナルで `codex login` を実行してください。",
			);
		}
		// Any other is refused by the read ("chatgpt authentication required").
		if (!account.onPlan) return { kind: "no_plan_limits" };
		// `GetAccountRateLimitsParams` is not among the vendored types; the
		// one field is the protocol's, and leaves out the list of reset
		// credits, which DevHub does not show.
		const result = await this.#call("account/rateLimits/read", {
			excludeResetCreditDetails: true,
		});
		return {
			kind: "windows",
			windows: rateLimits(this.#reader, result, "result").windows,
		};
	}

	async #call(method: string, params: object): Promise<unknown> {
		const id = this.#next;
		this.#next += 1;
		const answer = this.#pending.wait(String(id));
		this.child.send({ id, method, params });
		const outcome = await answer;
		if (!outcome.ok)
			throw new Refusal(
				`codex refused ${method}: ${outcome.error}`,
				`Codex が使用量の問い合わせを断りました${saidBy(AGENT_KIND_NAMES.codex, outcome.error)}。`,
			);
		return outcome.result;
	}

	#line(line: string): void {
		try {
			const message = decodeLine(this.#reader, line);
			switch (message.kind) {
				case "notification":
					return;
				case "request":
					throw new Error(
						`codex asked ${message.method}, which a usage reader does not answer`,
					);
				case "response":
					return this.#pending.answer(String(message.id), {
						ok: true,
						result: message.result,
					});
				case "error":
					return this.#pending.answer(
						message.id === null ? "null" : String(message.id),
						{
							ok: false,
							error: `${message.message} (${String(message.code)})`,
						},
					);
			}
		} catch (failure) {
			this.#pending.fail(failure);
		}
	}
}
