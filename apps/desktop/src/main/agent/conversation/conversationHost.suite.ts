/**
 * What a conversation may count on of its host, whichever host it is: the
 * real one behind its link (`hostLink.suite.ts`, on each machine) and the
 * fakes the conversation's tests are held on (`fakeHost.test.ts`). A rule of
 * the journal, the input log or the ending that a fake keeps is a case here,
 * so that the fake cannot keep it when the real host no longer does.
 *
 * A suite, not a test file: vitest does not collect it.
 */

import { describe, expect, it } from "vitest";
import { CancellationToken } from "../../terminal/ports.js";
import { SLEEP_MARK, type ConversationHost } from "./conversationHost.js";
import { HostLinkFailure } from "./hostFailure.js";
import type { JournalLine } from "./hostLink.js";
import { overOf } from "./hostOver.js";

/** A host that runs, with a CLI that says nothing of itself and reads what it is written. */
export interface PlayedHost {
	readonly host: ConversationHost;
	/** The CLI prints `line`. */
	readonly print: (line: string) => void;
	/** The host is killed, and nothing was written down; resolves once it is over. */
	readonly end: () => Promise<void>;
	/** The stream that follows the journal is lost. */
	readonly lose: () => void;
}

const follow = (
	host: ConversationHost,
	from: number,
	cancel: CancellationToken,
	following?: () => void,
) => host.lines(from, cancel, following)[Symbol.asyncIterator]();

/** Lines until there are `count`, the stream left open. */
async function next(
	lines: AsyncIterator<JournalLine>,
	count: number,
): Promise<JournalLine[]> {
	const seen: JournalLine[] = [];
	while (seen.length < count) {
		const { done, value } = await lines.next();
		if (done === true)
			throw new Error(`the journal ended after ${JSON.stringify(seen)}`);
		seen.push(value);
	}
	return seen;
}

/** Every line until the journal ends by itself. */
async function all(lines: AsyncIterable<JournalLine>): Promise<JournalLine[]> {
	const seen: JournalLine[] = [];
	for await (const line of lines) seen.push(line);
	return seen;
}

const texts = (lines: readonly JournalLine[]) => lines.map(({ line }) => line);
const past = (...lines: readonly string[]) =>
	Buffer.byteLength(lines.map((line) => `${line}\n`).join(""));

async function failureOf(work: Promise<unknown>): Promise<HostLinkFailure> {
	const outcome = await work.then(
		() => undefined,
		(failure: unknown) => failure,
	);
	if (!(outcome instanceof HostLinkFailure))
		throw new Error(`expected a HostLinkFailure, got ${String(outcome)}`, {
			cause: outcome,
		});
	return outcome;
}

export function describeConversationHost(
	name: string,
	play: () => Promise<PlayedHost>,
): void {
	describe(`a conversation's host (${name})`, () => {
		it("gives each line with the offset just past it, and from an offset what comes after it", async () => {
			const { host, print } = await play();
			print('{"say":"あ"}');
			print("");
			print('{"say":"b"}');
			const cancel = new CancellationToken();
			const [first, second] = await next(follow(host, 0, cancel), 2);
			// An empty line is none, and is counted.
			expect([first, second]).toEqual([
				{ line: '{"say":"あ"}', offset: past('{"say":"あ"}') },
				{
					line: '{"say":"b"}',
					offset: past('{"say":"あ"}', "", '{"say":"b"}'),
				},
			]);
			expect(await host.journalSize!()).toBe(second!.offset);
			expect(await next(follow(host, first!.offset, cancel), 1)).toEqual([
				second,
			]);
			cancel.cancel();
		}, 20_000);

		it("says it follows from an offset before any new line, and never from the top", async () => {
			const { host, print } = await play();
			print("one");
			const cancel = new CancellationToken();
			let fromTheTop = 0;
			const iterator = follow(host, 0, cancel, () => (fromTheTop += 1));
			const [one] = await next(iterator, 1);
			let followed: () => void = () => undefined;
			const following = new Promise<void>((resolve) => (followed = resolve));
			const after = next(
				follow(host, one!.offset, cancel, () => followed()),
				1,
			);
			await following;
			// The first byte it is given is no line: the next one is what is printed next.
			print("two");
			expect(texts(await after)).toEqual(["two"]);
			expect(texts(await next(iterator, 1))).toEqual(["two"]);
			expect(fromTheTop).toBe(0);
			cancel.cancel();
		}, 20_000);

		it("reads the journal of a host that is over to its end, without saying it follows it", async () => {
			const { host, print, end } = await play();
			print("one");
			const open = all(host.lines(0, new CancellationToken()));
			print("two");
			await end();
			expect(texts(await open)).toEqual(["one", "two"]);
			let followed = 0;
			const rest = host.lines(past("one"), new CancellationToken(), () => {
				followed += 1;
			});
			expect(texts(await all(rest))).toEqual(["two"]);
			expect(followed).toBe(0);
		}, 20_000);

		it("loses a stream with the offset to follow it from again", async () => {
			const { host, print, lose } = await play();
			print("one");
			const iterator = follow(host, 0, new CancellationToken());
			await next(iterator, 1);
			const waiting = iterator.next();
			lose();
			const failure = await failureOf(waiting);
			expect(failure.code).toBe("stream_lost");
			expect(failure.offset).toBe(past("one"));
		}, 20_000);

		it("keeps what it is written and what DevHub keeps, in order, each with its offset and its time", async () => {
			const { host } = await play();
			await host.write('{"a":"one line"}', 0, 1_000);
			await host.keep('{"own":"line"}', 0, 1_500);
			await host.write('{"b":"with  spaces "}', 7, 2_000);
			expect(await host.sentLog()).toEqual([
				{ afterOffset: 0, at: 1_000, line: '{"a":"one line"}' },
				{ afterOffset: 0, at: 1_500, line: '{"own":"line"}' },
				{ afterOffset: 7, at: 2_000, line: '{"b":"with  spaces "}' },
			]);
		}, 20_000);

		it("takes no line and no sleep once it is over, but keeps DevHub's own", async () => {
			const { host, end } = await play();
			await end();
			expect((await failureOf(host.write("{}", 0, 1))).code).toBe("host_gone");
			expect((await failureOf(host.sleep([SLEEP_MARK]))).code).toBe(
				"host_gone",
			);
			await host.keep('{"own":"line"}', 0, 2);
			expect(await host.sentLog()).toEqual([
				{ afterOffset: 0, at: 2, line: '{"own":"line"}' },
			]);
			expect(await host.journalSize!()).toBe(0);
		}, 20_000);

		it("says in the journal that it is over, once: not after a sleep, and again for a start that came to nothing", async () => {
			const { host, print, end } = await play();
			expect(await host.over(false)).toBe("running");
			print("one");
			await end();
			expect(await host.over(false)).toBe("said");
			expect(await host.over(false)).toBe("known");
			expect(await host.over(true)).toBe("said");
			print("later");
			expect(await host.over(false)).toBe("said");
			print(SLEEP_MARK);
			expect(await host.over(false)).toBe("known");
			const said = await all(host.lines(0, new CancellationToken()));
			const vanished = expect.objectContaining({ kind: "vanished" });
			expect(said.map(({ line }) => overOf(line) ?? line)).toEqual([
				"one",
				vanished,
				vanished,
				"later",
				vanished,
				SLEEP_MARK,
			]);
		}, 20_000);

		it("puts the mark of a start of the CLI again in the journal, a line each, and runs again if it was over", async () => {
			const { host, print, end } = await play();
			print("one");
			const cancel = new CancellationToken();
			const iterator = follow(host, 0, cancel);
			await next(iterator, 1);
			await host.restart(["--resume", "s-1"], ['{"mark":1}', '{"mark":2}']);
			expect(texts(await next(iterator, 2))).toEqual([
				'{"mark":1}',
				'{"mark":2}',
			]);
			cancel.cancel();
			const from = await host.journalSize!();
			await end();
			await host.restart([], ['{"mark":3}']);
			const again = new CancellationToken();
			expect(texts(await next(follow(host, from, again), 1))).toEqual([
				'{"mark":3}',
			]);
			again.cancel();
			expect(await host.over(false)).toBe("running");
			await host.write("{}", from, 3);
		}, 30_000);

		it("puts the mark of a sleep in the journal, and runs on", async () => {
			const { host } = await play();
			await host.sleep([SLEEP_MARK]);
			const cancel = new CancellationToken();
			expect(texts(await next(follow(host, 0, cancel), 1))).toEqual([
				SLEEP_MARK,
			]);
			cancel.cancel();
			expect(await host.over(false)).toBe("running");
		}, 20_000);

		it("says how long ago it became idle, once DevHub has recorded it", async () => {
			const { host, print } = await play();
			expect(await host.lastActivity()).toMatchObject({ idle: undefined });
			print("one");
			await host.markIdle(past("one"), 600);
			const { journalAge, idle } = (await host.lastActivity())!;
			expect(journalAge).toBeLessThan(60);
			expect(idle?.offset).toBe(past("one"));
			// By the host's own clock, which goes on.
			expect(idle?.age).toBeGreaterThanOrEqual(600);
			expect(idle?.age).toBeLessThan(660);
		}, 20_000);
	});
}
