/**
 * What an earlier DevHub kept of the tokens used, taken into the database
 * once: its index of the transcripts (`token-usage.json`), which is all there
 * is of a transcript deleted since, and the side questions answered on the
 * API (`api-asides.json`), which are in none. A file taken in is moved aside
 * (`<path>.imported`), so it is read once.
 *
 * How far each transcript was read is not taken: those still there are read
 * again from the start, each request the row it is already.
 */

import { asRecord } from "../../model/record.js";
import { THIS_MACHINE, type MachineId } from "../../model/machineId.js";
import type { SessionId } from "../../model/ids.js";
import type { SessionOwner } from "../../model/tokenReport.js";
import type { UsageEvent } from "../../model/tokenRequest.js";
import { isTokenCli } from "../../model/tokenTranscripts.js";
import type { SessionKey, UsageStore } from "./usageStore.js";

/** Whether a request of `session` on `machine` at `at` was paid for by the API key. */
export type Billed = (
	machine: MachineId,
	session: SessionId,
	at: number,
) => boolean;

type Heard = Parameters<UsageStore["heard"]>[0][number];

/** How many requests are written at a time: main's own time, between turns. */
const AT_ONCE = 2_000;

const list = (value: unknown): readonly unknown[] =>
	Array.isArray(value) ? value : [];
const number = (value: unknown): number =>
	typeof value === "number" && Number.isFinite(value) ? value : 0;
const text = (value: unknown): string | undefined =>
	typeof value === "string" && value !== "" ? value : undefined;

async function putAll(
	store: UsageStore,
	requests: readonly Heard[],
): Promise<void> {
	for (let at = 0; at < requests.length; at += AT_ONCE) {
		store.heard(requests.slice(at, at + AT_ONCE));
		await new Promise((resolve) => setImmediate(resolve));
	}
}

/** `token-usage.json`, of either of its versions: the second alone names the files that say another's request too. */
export async function importIndex(
	store: UsageStore,
	value: unknown,
	billed: Billed,
): Promise<void> {
	const saved = asRecord(value);
	const owners: (SessionKey & { owner: SessionOwner })[] = [];
	for (const one of list(saved?.["owners"])) {
		const [name, known] = list(one);
		const [machine, cli, session] = String(name).split("\u0000");
		const owner = asRecord(known);
		if (session === undefined || cli === undefined || !isTokenCli(cli))
			continue;
		if (text(owner?.["name"]) === undefined) continue;
		owners.push({
			machine: machine as MachineId,
			cli,
			session: session as SessionId,
			owner: owner as unknown as SessionOwner,
		});
	}
	store.owned(owners);

	const files = list(asRecord(saved?.["index"])?.["files"]).flatMap((one) => {
		const file = asRecord(one);
		const cli = text(file?.["cli"]);
		const machine = text(file?.["machine"]) as MachineId | undefined;
		const session = text(file?.["session"]) as SessionId | undefined;
		return file === undefined ||
			cli === undefined ||
			!isTokenCli(cli) ||
			machine === undefined ||
			session === undefined
			? []
			: [{ file, key: { machine, cli, session } }];
	});
	/** The sessions besides its first that say a request. */
	const others = new Map<string, SessionKey[]>();
	for (const { file, key } of files)
		for (const copied of list(file["copies"])) {
			const known = others.get(String(copied)) ?? [];
			others.set(String(copied), [...known, key]);
		}
	const requests: Heard[] = [];
	for (const { file, key } of files) {
		const label = text(file["subagentLabel"]);
		const subagent = text(file["subagent"]);
		const cwd = text(asRecord(file["state"])?.["cwd"]);
		store.about(key, {
			...(cwd === undefined ? {} : { cwd }),
			...(subagent === undefined || label === undefined
				? {}
				: { subagent, label }),
		});
		for (const one of list(file["records"])) {
			const record = asRecord(one);
			const id = text(record?.["k"]);
			if (record === undefined || id === undefined) continue;
			const at = number(record["t"]);
			const [input, output, cacheRead, cacheWrite5m, cacheWrite1h] = list(
				record["c"],
			).map(number);
			const of = text(record["s"]);
			const request: UsageEvent = {
				key: id,
				at,
				model: text(record["m"]) ?? "unknown",
				counts: {
					input: input ?? 0,
					output: output ?? 0,
					cacheRead: cacheRead ?? 0,
					cacheWrite5m: cacheWrite5m ?? 0,
					cacheWrite1h: cacheWrite1h ?? 0,
				},
				...(record["f"] === 1 ? { fast: true as const } : {}),
				...(of === undefined ? {} : { subagent: of }),
			};
			requests.push({
				...key,
				request,
				api:
					key.cli === "claude" &&
					[key, ...(others.get(id) ?? [])].some(({ machine, session }) =>
						billed(machine, session, at),
					),
			});
		}
	}
	await putAll(store, requests);
}

/** `api-asides.json`: no session was kept of them, so they are one of their own. */
export async function importAsides(
	store: UsageStore,
	value: unknown,
): Promise<void> {
	const owner: SessionOwner = {
		name: "横の質問",
		machine: THIS_MACHINE,
		role: "unmanaged",
	};
	await putAll(
		store,
		list(value).flatMap((one, index) => {
			const aside = asRecord(one);
			const counts = asRecord(aside?.["counts"]);
			if (aside === undefined || counts === undefined) return [];
			const at = number(aside["at"]);
			return [
				{
					machine: THIS_MACHINE,
					cli: "claude" as const,
					session: "side-questions" as SessionId,
					owner,
					api: true,
					request: {
						key: `aside:${String(at)}:${String(index)}`,
						at,
						model: text(aside["model"]) ?? "unknown",
						counts: {
							input: number(counts["input"]),
							output: number(counts["output"]),
							cacheRead: number(counts["cacheRead"]),
							cacheWrite5m: number(counts["cacheWrite5m"]),
							cacheWrite1h: number(counts["cacheWrite1h"]),
						},
						...(aside["fast"] === true ? { fast: true as const } : {}),
					},
				},
			];
		}),
	);
}
