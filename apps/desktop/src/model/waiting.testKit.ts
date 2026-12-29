/**
 * Waiting, for the tests: by the machine's own time, whatever clock a test has
 * put in its place. The runs of the app load it too, as plain Node does, and a
 * suite's page as a browser does, so it imports nothing.
 */

// Held as this loads, before a test puts a clock of its own in their place.
const { setImmediate, setTimeout } = globalThis;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/** One turn of the event loop, or `count`: what was read is heard, and every promise that settles by it. */
export async function loopTurn(count = 1): Promise<void> {
  for (let at = 0; at < count; at += 1)
    await new Promise((resolve) => setImmediate(resolve));
}

/** What is put off to the next moment (`setTimeout(…, 0)`) has run too. */
export async function nextMoment(): Promise<void> {
  await sleep(0);
}

/** A value an `until` ends at. */
type Something<T> = Exclude<T, false | 0 | "" | null | undefined>;

/**
 * What `check`, asked `everyMs`, gives once it is something; `what` names it in
 * the failure. It may throw until then: what it last threw is told if it never
 * comes, and what `seen` says then.
 */
export async function until<T>(
  what: string,
  check: () => T | Promise<T>,
  withinMs = 10_000,
  {
    everyMs = 20,
    seen,
  }: { readonly everyMs?: number; readonly seen?: () => unknown } = {},
): Promise<Something<T>> {
  const from = performance.now();
  for (;;) {
    let threw: unknown;
    try {
      const value = await check();
      if (value) return value as Something<T>;
    } catch (error) {
      threw = error;
    }
    if (performance.now() - from > withinMs) {
      const now = await (async () => seen?.())().catch(() => undefined);
      throw new Error(
        [
          `never: ${what}`,
          ...(threw instanceof Error ? [threw.message] : []),
          ...(now === undefined ? [] : [String(now)]),
        ].join("; "),
        { cause: threw },
      );
    }
    await sleep(everyMs);
  }
}

/** What `read` gives, once `ok` holds of it; the last it gave is told if it never does. */
export async function untilIs<T>(
  what: string,
  read: () => T | Promise<T>,
  ok: (value: T) => boolean,
  withinMs?: number,
): Promise<T> {
  let last: { readonly value: T } | undefined;
  return (
    await until(
      what,
      async () => {
        last = { value: await read() };
        return ok(last.value) && last;
      },
      withinMs,
      { seen: () => `last: ${JSON.stringify(last?.value)}` },
    )
  ).value;
}

/** A promise the test settles itself. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
