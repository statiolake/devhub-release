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

  /**
   * The tree answers the oldest command: done, after `then` carried out
   * what it did to the session (a window made, the keyboard moved), as
   * the page has the tree's reading before the answer settles.
   */
  async answer(then?: (session: Session) => SessionStep): Promise<void> {
    const pending = this.waiting.shift();
    if (pending === undefined) throw new Error("fake tree: nothing to answer");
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
    const pending = this.waiting.shift();
    if (pending === undefined) throw new Error("fake tree: nothing to answer");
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
