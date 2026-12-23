/**
 * React's `act`, ended in order, whatever a test leaves of it.
 *
 * The page's files share one React (`test/sharedPage.ts`), and React keeps
 * how deep in `act` it is in a variable of its own: each `act` puts back, as
 * it ends, the depth it began at. Two that overlap put it back in the wrong
 * order, one that is never awaited does not put it back at all, and from then
 * on every `act` in the worker is taken for one inside another, which draws
 * nothing: every later file finds an empty page. A test that ran out of time
 * is enough, for its code goes on beside the tests after it.
 *
 * So each `act` that waits ends once every one begun after it has ended, and
 * those a test leaves open are ended after it.
 */

import { createRequire } from "node:module";

type Settle = (value?: unknown) => void;
type Act = (callback: () => unknown) => {
  then(resolve: Settle, reject: Settle): unknown;
};

/** An `act` that has begun and not ended. */
interface Scope {
  /** Tells React that its callback is over: given when the `act` is awaited. */
  end?: Settle;
  /** Its callback is over: `end`, with what it came to. */
  over?: () => void;
  /** Awaits it. */
  readonly ended: () => Promise<unknown>;
}

interface OrderedAct extends Act {
  /** Those open, each begun inside or beside the one before it. */
  readonly open: Scope[];
}

/** Ends the last begun, and those before it that waited for it. */
function endLast(open: Scope[]): void {
  while (open.at(-1)?.over !== undefined) open.pop()!.over!();
}

function inOrder(act: Act): OrderedAct {
  const open: Scope[] = [];
  const ordered: Act = (callback) => {
    let waits = false;
    const scope: Scope = {
      ended: () => new Promise((resolve) => answer.then(resolve, resolve)),
    };
    open.push(scope);
    const leave = () => {
      const at = open.indexOf(scope);
      if (at >= 0) open.splice(at, 1);
    };
    let answer: ReturnType<Act>;
    try {
      answer = act(() => {
        const result = callback() as PromiseLike<unknown> | undefined;
        if (typeof result?.then !== "function") return result;
        waits = true;
        const settled = (settle: Settle) => (value: unknown) => {
          if (!open.includes(scope)) return;
          scope.over = () => settle(value);
          endLast(open);
        };
        return {
          then(resolve: Settle, reject: Settle) {
            scope.end = resolve;
            result.then(settled(resolve), settled(reject));
          },
        };
      });
    } catch (error) {
      leave();
      throw error;
    }
    if (!waits) leave();
    return answer;
  };
  return Object.assign(ordered, { open });
}

// The one object every importer of React has its `act` from, before the first
// of them reads it.
const react = createRequire(import.meta.url)("react") as {
  act: Act | OrderedAct;
};
if (!("open" in react.act)) {
  // React takes the task queue it ends an `act` on at the first one awaited,
  // for good: here, where no test has put a clock of its own in its place.
  await new Promise<unknown>((resolve) =>
    react.act(() => {}).then(resolve, resolve),
  );
  react.act = inOrder(react.act);
}
const { open } = react.act as OrderedAct;

/**
 * Ends what the test before left open. Each is awaited here, and this await is
 * the one that is answered: the test's own never is, so the code of a test
 * that ran out of time stops there and does not go on beside the next.
 */
export async function endActs(): Promise<void> {
  if (open.length === 0) return;
  const left = open.map((scope) => scope.ended());
  for (const scope of open) scope.over ??= () => scope.end!();
  endLast(open);
  await Promise.all(left);
}
