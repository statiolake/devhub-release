import type { PageId } from "../../model/ids";
import { aNumberedPageId } from "../../model/ids.testKit";
import { withWindow, paneOf } from "../session/model";
import { currentWindow } from "../session/model";
import { editBuffer } from "../session/buffers";
import { expect } from "vitest";
/**
 * A fake of the Workspace's layout tree: `pane` effects are recorded (`sent`)
 * and answered by hand, as the page's are by the tree (`page/controller.ts`
 * `sendPane`).
 */

import { machineFile } from "../../model/workspaceFile";
import { SessionStore } from "../session/host";
import {
  andThen,
  emptySession,
  ok,
  type Session,
  type SessionStep,
} from "../session/model";
import { openPath } from "../session/open";
import { goToWindow, openWindow } from "../session/windows";
import { NO_TABS, type TreeTabs } from "../session/treeTabs";
import { FakePending } from "./pending.testKit";

export class FakeTree {
  /** In order, each as its words. */
  readonly sent: string[][] = [];
  /** Oldest first. */
  private readonly waiting: FakePending<void>[] = [];
  tabs: TreeTabs = NO_TABS;
  readonly store: SessionStore;

  constructor(session: Session) {
    this.store = new SessionStore(ok(session), undefined, {
      pane: (words) => {
        this.sent.push([...words]);
        const pending = new FakePending<void>(
          "DevHub",
          `pane ${words[0] ?? ""}`,
        );
        this.waiting.push(pending);
        return pending;
      },
      tabs: () => this.tabs,
    });
  }

  get last(): string[] | undefined {
    return this.sent[this.sent.length - 1];
  }

  private oldest() {
    const pending = this.waiting.shift();
    if (pending === undefined) throw new Error("fake tree: nothing to answer");
    return pending;
  }

  /**
   * `then` is what the oldest command did to the session (a window made, the
   * keyboard moved): the page has the tree's reading before the answer settles.
   */
  async answer(then?: (session: Session) => SessionStep): Promise<void> {
    const pending = this.oldest();
    if (then !== undefined) this.store.apply(then(this.store.state));
    await pending.answer(undefined);
  }

  /**
   * The tree answers the oldest command, a `split` or a `tab new` of an
   * Editor place, as it does: a window on its `--buffer`, made from the
   * window of its `--of` (`openWindow`), current with `--focus`.
   */
  async made(): Promise<void> {
    const words =
      this.waiting.length > 0
        ? this.sent[this.sent.length - this.waiting.length]
        : undefined;
    if (words === undefined) throw new Error("fake tree: nothing to answer");
    const flag = (name: string) => {
      const at = words.indexOf(name);
      return at === -1 ? undefined : words[at + 1];
    };
    const buffer = Number(flag("--buffer"));
    const of = flag("--of");
    const from = [...this.store.state.windows.keys()].find(
      (windowId) => paneOf(windowId) === of,
    );
    await this.answer((s) => {
      const windowId = nextWindow(s);
      const made = openWindow(s, windowId, {
        on: { kind: "buffer", bufferId: buffer },
        ...(from === undefined ? {} : { from }),
      });
      return words.includes("--focus")
        ? andThen(made, (t) => goToWindow(t, windowId, { place: false }))
        : made;
    });
  }

  async refuse(message: string): Promise<void> {
    const pending = this.oldest();
    await pending.fail(message);
  }
}

/** The page of the `number`th window a test makes. */
export const aWindow = (number: number): PageId => aNumberedPageId(number);

/** What the tree will call the window it makes next in `s`. */
export const nextWindow = (s: Session): PageId => aWindow(s.windows.size + 1);

/** With window 1 current, on `path` or an empty buffer. */
export function oneWindow(path?: string, root = "/work"): Session {
  const s = madeWindow(emptySession(root).session);
  return path === undefined
    ? s
    : openPath(s, { file: machineFile(path) }).session;
}

/** The tree made a window (`openWindow`) and gave it the keyboard. */
export function madeWindow(
  s: Session,
  args: Parameters<typeof openWindow>[2] = {},
): Session {
  const windowId = nextWindow(s);
  return must(
    goToWindow(must(openWindow(s, windowId, args)), windowId, { place: false }),
  );
}

/**
 * What asks the tree for an Editor window on `buffer`, on `side` of window
 * `of`'s place.
 */
export const splitWords = (
  side: string,
  buffer: number,
  rest: readonly string[] = ["--focus"],
  of = aWindow(1),
): string[] => [
  "split",
  side,
  "--of",
  paneOf(of),
  "--kind",
  "editor",
  "--buffer",
  String(buffer),
  ...rest,
];

/** Whether `step` asks the tree for a split. */
export const splits = (step: SessionStep): boolean =>
  step.effects.some((one) => one.type === "pane" && one.words[0] === "split");

export function must(step: SessionStep): Session {
  expect(step.error).toBeUndefined();
  expect(step.beep).toBeUndefined();
  return step.session;
}

/** `a` and `b`, or the files named, opened one after another; the first on screen, with no alternate. */
export function store(...files: readonly string[]): SessionStore {
  let s = oneWindow();
  for (const file of files.length > 0 ? files : ["a", "b"])
    s = must(openPath(s, { file: machineFile(file) }));
  s = must(editBuffer(s, { bufferId: 1 }));
  s = withWindow(s, { ...currentWindow(s), alternate: undefined });
  return new SessionStore({ session: s, effects: [] });
}

export const onRustFile = (): Session => oneWindow("a.rs", "/w");

/** The tree made the output's window, without the keyboard. */
export function shownIn(s: Session, buffer: number): Session {
  return must(
    openWindow(s, nextWindow(s), {
      on: { kind: "buffer", bufferId: buffer },
      from: aWindow(1),
    }),
  );
}
