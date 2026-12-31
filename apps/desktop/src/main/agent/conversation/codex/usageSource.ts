import { ok, refused } from "../../../../model/result.js";
import { signInCommand } from "../../../../model/providerWords.js";
import type { AppServerAnswer } from "./askAppServer.js";
import { usageRefused } from "../usageSource.js";
import type { UsageReading } from "../../../../model/usage.js";
import { Refusal } from "../../../../model/refusal.js";
import {
	type LineProcess,
	PendingRequests,
} from "../../../process/lineProcess.js";
import type { UsageSource } from "../usageSource.js";
import {
	accountResponse,
	decodeLine,
	rateLimits,
	refusalWords,
} from "./decode.js";
import { codexInitialize, INITIALIZED } from "./initialize.js";
import type { GetAccountParams } from "./protocol/v2/GetAccountParams.js";
import { Reader } from "./reader.js";

/**
 * Notifications are not read — `account/rateLimits/updated` among them, which
 * says again what the next read says. A request *from* the server is refused as
 * a failure: a reader opens no thread, so there is nothing for Codex to ask
 * about, and leaving one unanswered could hold the server.
 */
export class CodexUsageSource implements UsageSource {
	readonly #pending: PendingRequests<AppServerAnswer>;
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
		if (account.needsSignIn) {
			throw new Refusal(
				`codex is not signed in, so it has no limits to read. Run \`${signInCommand("codex")}\` in a terminal.`,
				`Codex にサインインしていないため、上限を読めません。ターミナルで \`${signInCommand("codex")}\` を実行してください。`,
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
		if (outcome.kind === "refused")
			throw usageRefused("codex", method, outcome.refusal.message);
		return outcome.value;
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
					return this.#pending.answer(String(message.id), ok(message.result));
				case "error":
					return this.#pending.answer(
						message.id === null ? "null" : String(message.id),
						refused(new Error(refusalWords(message))),
					);
			}
		} catch (failure) {
			this.#pending.fail(failure);
		}
	}
}
