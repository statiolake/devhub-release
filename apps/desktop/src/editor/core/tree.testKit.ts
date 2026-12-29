import { withWindow } from "../session/model";
import { currentWindow } from "../session/model";
import { editBuffer } from "../session/buffers";
import { expect } from "vitest";
/**
 * A fake of the Workspace's layout tree for the harness: a `SessionStore`
 * whose `pane` effects are recorded (`sent`) and answered by hand, as the
 * page's are by the tree (`page/controller.ts` `sendPane`), and the tabs it
 * reads (`SessionHost.tabs`).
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
  /** Every pane command sent, in order, as its words. */
  readonly sent: string[][] = [];
  /** The answers not given yet, oldest first. */
  private readonly waiting: FakePending<void>[] = [];
  /** What `SessionHost.tabs` reads. */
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

  /** The words of the last pane command sent. */
  get last(): string[] | undefined {
    return this.sent[this.sent.length - 1];
  }

  private oldest() {
    const pending = this.waiting.shift();
    if (pending === undefined) throw new Error("fake tree: nothing to answer");
    return pending;
  }

  /**
   * The tree answers the oldest command: done, after `then` carried out
   * what it did to the session (a window made, the keyboard moved), as
   * the page has the tree's reading before the answer settles.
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
    const from = of?.startsWith("editor:") ? Number(of.slice(7)) : undefined;
    await this.answer((s) => {
      const one = openWindow(s, {
        buffer,
        ...(from === undefined ? {} : { from }),
      });
      return words.includes("--focus")
        ? andThen(one.step, (t) => goToWindow(t, one.window, { place: false }))
        : one.step;
    });
  }

  /** The tree refuses the oldest command, in its words. */
  async refuse(message: string): Promise<void> {
    const pending = this.oldest();
    await pending.fail(message);
  }
}

/** A session in `root` with window 1 on `path` (else an empty buffer), current. */
export function oneWindow(path?: string, root = "/work"): Session {
  const made = openWindow(emptySession(root).session, {});
  let s = goToWindow(made.step.session, made.window, { place: false }).session;
  if (path !== undefined) s = openPath(s, { file: machineFile(path) }).session;
  return s;
}

/** The tree after a step that is not refused. */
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
  s = must(editBuffer(s, { buffer: 1 }));
  s = withWindow(s, { ...currentWindow(s), alternate: undefined });
  return new SessionStore({ session: s, effects: [] });
}

/** One window on `/w/a.rs`, its buffer loaded. */
export function onRustFile(): Session {
  const s = must(
    openPath(oneWindow(undefined, "/w"), { file: machineFile("a.rs") }),
  );
  return must(editBuffer(s, { buffer: 1 }));
}

/** The tree made the output's window (not given the keyboard). */
export function shownIn(s: Session, buffer: number): Session {
  return must(openWindow(s, { buffer, from: 1 }).step);
}
