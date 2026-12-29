/** How a host stands, moved by what happens to it (`machineStanding.ts`). */

import { machineOfHost } from "../../model/machineId.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PortFailure } from "../terminal/ports.js";
import { onMachineSilenceChanged, onRuntimeConnected } from "./connectivity.js";
import { MachineStanding, SILENT_AFTER_MS } from "./machineStanding.js";
import { failureText } from "../../model/failure.js";
import { needsPersonFailure } from "./sshFailures.js";
import { onTailscaleSignInChanged } from "./tailscaleCheck.js";

const HOST = "build.example.com";
const ID = machineOfHost(HOST);
const LATE = new PortFailure("timed_out");

/** What is told of it, in order, each with what is read at that moment. */
const told: string[] = [];
let stops: readonly (() => void)[] = [];

/** One nobody has asked yet, whose asking is answered when the test says so. */
function standing() {
	let answer = () => undefined as void;
	const ask = vi.fn(
		() =>
			new Promise<void>((resolve) => {
				answer = resolve;
			}),
	);
	const one = new MachineStanding({
		id: ID,
		host: HOST,
		askAgainMs: 60_000,
		online: () => true,
		opening: () => false,
		ask,
	});
	stops = [
		onTailscaleSignInChanged(() => {
			told.push(`sign-in ${one.signIn?.kind ?? "over"}`);
		}),
		onMachineSilenceChanged(() => {
			told.push(`silence ${one.silence()?.doing ?? "over"}`);
		}),
		onRuntimeConnected(() => {
			told.push(`connected ${String(one.up)}`);
		}),
	];
	return { one, ask, answers: () => answer() };
}

const waiting = {
	kind: "waiting",
	host: HOST,
	said: "waiting",
} as const;

beforeEach(() => {
	vi.useFakeTimers();
	told.length = 0;
});
afterEach(() => {
	for (const stop of stops) stop();
	vi.useRealTimers();
});

describe("how a host stands", () => {
	it("is told of from what it is now: the sign-in, the silence, that it is connected", () => {
		const { one } = standing();
		one.signInWaits(waiting);
		one.answered();
		expect(told).toEqual([
			"sign-in waiting",
			"silence sign_in",
			"sign-in over",
			"silence over",
			"connected true",
		]);
	});

	it("is asked about after a command with no answer, and silent when that has none either", () => {
		const { one, ask } = standing();
		one.answered();
		one.unanswered(LATE, one.answers);
		expect(one.up).toBe(false);
		expect(ask).toHaveBeenCalledTimes(1);
		expect(one.silence()).toBeUndefined();
		vi.advanceTimersByTime(SILENT_AFTER_MS);
		expect(one.silence()?.doing).toBe("asking");
	});

	it("is not silent when it answered something else while it was being asked", () => {
		const { one } = standing();
		one.answered();
		one.unanswered(LATE, one.answers);
		one.answered();
		vi.advanceTimersByTime(SILENT_AFTER_MS);
		expect(one.up).toBe(true);
		expect(one.silence()).toBeUndefined();
	});

	it("is not asked for a command that failed while others were answered", () => {
		const { one, ask } = standing();
		const before = one.answers;
		one.answered();
		one.unanswered(LATE, before);
		expect(ask).not.toHaveBeenCalled();
	});

	it("refuses whoever goes there while it waits on the person, until they ask for it", () => {
		const { one } = standing();
		one.answered();
		one.silent("connecting");
		const needs = needsPersonFailure(HOST);
		one.needsPerson(needs);
		// That its connection is gone does not change what it waits for.
		one.silent("connecting");
		expect(one.refusal).toBe(needs);
		expect(one.silence()?.doing).toBe("person");
		expect(one.attended).toBe(false);
		one.personAsks();
		expect(one.refusal).toBeUndefined();
		expect(one.attended).toBe(true);
		expect(one.silence()?.doing).toBe("connecting");
	});

	it("tells the person what to press, and an Agent also whose press it is and not to retry", () => {
		const needs = needsPersonFailure(HOST);
		expect(needs.wire.summary).toContain("「接続する」を押すと");
		expect(needs.wire.summary).not.toContain("マスター");
		expect(failureText(needs)).toMatch(/押すのはマスターです。.*再試行しても/u);
	});

	it("keeps a sign-in that did not finish, with why, until it is begun again", () => {
		const { one } = standing();
		one.signInWaits(waiting);
		one.signInFailed("cancelled");
		one.signInOver();
		one.needsPerson(needsPersonFailure(HOST));
		expect(one.signIn?.kind).toBe("failed");
		expect(one.refusal).toBeDefined();
		expect(one.signInAgain()).toBe(true);
		expect(one.refusal).toBeUndefined();
		expect(one.signInAgain()).toBe(false);
	});

	it("stays let go of, for the first reason, whatever comes after", () => {
		const { one, ask } = standing();
		one.answered();
		one.silent("connecting");
		one.letGo("unused");
		told.length = 0;
		one.letGo("quitting");
		one.answered();
		one.silent("connecting");
		one.signInWaits(waiting);
		one.unanswered(LATE, one.answers);
		vi.advanceTimersByTime(120_000);
		expect(one.ended).toBe("unused");
		expect(one.up).toBe(false);
		expect(one.silence()).toBeUndefined();
		expect(ask).not.toHaveBeenCalled();
		expect(told).toEqual([]);
	});
});
