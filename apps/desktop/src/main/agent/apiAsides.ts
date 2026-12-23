/**
 * What the side questions answered on the API used, kept beside `state.json`
 * (`api-asides.json`). The process that answers one keeps no session
 * (`conversation/claude/asideFork.ts`), so its request is in no transcript:
 * it is counted from here, into the same sum as the turns' (`ApiUse`,
 * `docs/claude-billing.md`, "The hard monthly limit").
 */

import type { UsedTokens } from "../../model/tokenIndex.js";
import type { TokenCounts } from "../../model/tokenPrices.js";
import { JsonShapeRefused } from "../storage/jsonFile.js";
import type { KeptValue } from "../storage/keptFile.js";
import { PERIODS_KEPT_MS } from "./claudeBilling.js";

export class ApiAsides {
	/** Every request kept, the oldest first. */
	readonly #requests: KeptValue<readonly UsedTokens[]>;

	constructor(requests: KeptValue<readonly UsedTokens[]>) {
		this.#requests = requests;
	}

	/** Every request kept, the oldest first. */
	requests(): readonly UsedTokens[] {
		return this.#requests.value;
	}

	add(request: UsedTokens): void {
		this.#requests.value = [
			...this.#requests.value.filter(
				(one) => one.at > request.at - PERIODS_KEPT_MS,
			),
			request,
		];
		this.#requests.changedAtOnce();
	}
}

const COUNTS: readonly (keyof TokenCounts)[] = [
	"input",
	"output",
	"cacheRead",
	"cacheWrite5m",
	"cacheWrite1h",
];

/** `api-asides.json`, read: a request that is not one is refused, for a sum would be wrong with it. */
export function apiAsidesOf(value: unknown): readonly UsedTokens[] {
	const isRequest = (one: unknown): one is UsedTokens => {
		const { at, model, counts } = (one ?? {}) as Partial<UsedTokens>;
		return (
			Number.isFinite(at) &&
			typeof model === "string" &&
			COUNTS.every((name) => Number.isFinite(counts?.[name]))
		);
	};
	if (!Array.isArray(value) || !value.every(isRequest))
		throw new JsonShapeRefused("横の質問の API の使用量のリストではありません");
	return value;
}
