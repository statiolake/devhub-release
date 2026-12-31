/**
 * A page's notices (`docs/page-notices.md`).
 *
 * A page declares its whole set (`usePageNotices`); the document says them,
 * through its bridge (`connectPageNotices`) or in itself
 * (`sayPageNoticesHere`).
 */

import { Listeners } from "../../model/listeners";
import { PageParts } from "../pageParts";
import { useContext, useEffect, useRef } from "react";
import type { ShellBridge } from "../../ipc/contract";
import type {
  PageNoticePressWire,
  PageNoticeSaidWire,
  PageAbout,
} from "../../ipc/pageNotices";
import { buttonOf, type Notice } from "../../model/notice";
import { reportUnhandled } from "../failure";
import { StatusPage } from "../statusBar/registry";

export interface PageNotice extends Notice {
  /** The trouble it is: unique among the page's notices. */
  readonly key: string;
  /** The person may put it away: what the page does then. */
  readonly close?: () => void;
}

const declared = new PageParts<PageNotice>("page notices", (one) => one.key);
const listeners = new Listeners<() => void>();
/**
 * The notices a part withdrew, by page and key, with their words: what `again`
 * is told by (`docs/page-notices.md`, "Where it is said").
 */
const withdrawn = new Map<
  string,
  {
    readonly words: string;
    /** Told gone: one withdrawn and declared again before any telling never left. */
    told: boolean;
  }
>();
/** Declared again as they were withdrawn, until the next telling. */
const returning = new Set<string>();
const WITHDRAWN_KEPT = 200;

function idOf(page: string, key: string): string {
  return `${page}\u0000${key}`;
}

/** Where the document's notices go; undefined until one is connected. */
let outlet: Pick<ShellBridge, "tellPageNotices"> | "here" | undefined;
let everything: readonly PageNotice[] = [];
const pageOfNotice = new WeakMap<PageNotice, string>();
let telling = false;
let about: (page: string) => PageAbout | undefined = () => undefined;

function told(): void {
  everything = [...declared.pages.values()].flat();
  listeners.tell();
  if (telling) return;
  // Once the render's declarations have settled: one resolved and one declared
  // are one telling.
  telling = true;
  queueMicrotask(() => {
    telling = false;
    tell();
  });
}

function tell(): void {
  const all: PageNoticeSaidWire[] = [];
  for (const [page, notices] of declared.pages) {
    const which = about(page);
    for (const { actions = [], close, ...said } of notices)
      all.push({
        ...said,
        page,
        ...(which === undefined ? {} : { about: which }),
        actions: actions.map(buttonOf),
        closable: close !== undefined,
        ...(returning.has(idOf(page, said.key))
          ? { again: true as const }
          : {}),
      });
  }
  returning.clear();
  for (const left of withdrawn.values()) left.told = true;
  if (outlet === "here") return;
  if (outlet === undefined) {
    if (all.length > 0)
      reportUnhandled(
        new Error(
          `page notices ${all.map((one) => `${one.page} ${one.key}`).join(", ")} have nowhere to be said (the document did not connect them)`,
        ),
      );
    return;
  }
  outlet.tellPageNotices(all);
}

/** In the order its parts declared them. */
export function pageNotices(page: string | undefined): readonly PageNotice[] {
  return declared.of(page);
}

export function watchPageNotices(listener: () => void): () => void {
  return listeners.add(listener);
}

export function allPageNotices(): readonly PageNotice[] {
  return everything;
}

/** The key of the page `notice` (one of `allPageNotices`) is about. */
export function noticePage(notice: PageNotice): string | undefined {
  return pageOfNotice.get(notice);
}

/** Until the returned function is called. */
export function sayPageNoticesHere(): () => void {
  outlet = "here";
  return () => {
    if (outlet === "here") outlet = undefined;
  };
}

/** Once, by the document's entry. What is declared already is said now. */
export function connectPageNotices(
  bridge: Pick<ShellBridge, "tellPageNotices" | "onPageNoticePress">,
  /** Which page a page's key is (`pageAbout.ts`). */
  aboutOf: (page: string) => PageAbout | undefined,
): () => void {
  outlet = bridge;
  about = aboutOf;
  tell();
  const stop = bridge.onPageNoticePress(pressed);
  return () => {
    stop();
    if (outlet === bridge) outlet = undefined;
  };
}

function pressed({ page, key, press }: PageNoticePressWire): void {
  const notice = pageNotices(page).find((one) => one.key === key);
  // Resolved since it was said: its buttons went with it.
  if (notice === undefined) return;
  if (press.kind === "close") {
    notice.close?.();
    return;
  }
  notice.actions?.[press.index]?.run();
}

export function resetPageNotices(): void {
  declared.clear();
  withdrawn.clear();
  returning.clear();
  outlet = undefined;
  everything = [];
  listeners.tell();
}

/**
 * A part's whole set for `page`: for what holds its page's key itself (the
 * Editor's windows). `withdrawing`: the part leaves, and its notices are
 * `withdrawn`, not resolved.
 */
export function declarePageNotices(
  page: string,
  part: string,
  notices: readonly PageNotice[],
  withdrawing = false,
): void {
  const now = new Set(notices.map((one) => one.key));
  for (const old of declared.declared(page, part)) {
    if (now.has(old.key)) continue;
    const id = idOf(page, old.key);
    withdrawn.delete(id);
    if (withdrawing) withdrawn.set(id, { words: saidOf([old]), told: false });
  }
  for (const one of notices) {
    const id = idOf(page, one.key);
    const left = withdrawn.get(id);
    if (left?.told === true && left.words === saidOf([one])) returning.add(id);
    withdrawn.delete(id);
  }
  for (const id of withdrawn.keys()) {
    if (withdrawn.size <= WITHDRAWN_KEPT) break;
    withdrawn.delete(id);
  }
  const had = declared.of(page).length > 0;
  declared.declare(page, part, notices);
  for (const one of notices) pageOfNotice.set(one, page);
  if (had || notices.length > 0) told();
}

/** What a set says, without its callbacks. */
function saidOf(notices: readonly PageNotice[]): string {
  return JSON.stringify(
    notices.map(({ actions, close, ...words }) => [
      words,
      (actions ?? []).map(buttonOf),
      close !== undefined,
    ]),
  );
}

/**
 * This part's whole set for the page it is in, while it is mounted; not `shown`
 * (another Agent of its pane's pool is on screen), it is `withdrawn`.
 */
export function usePageNotices(
  part: string,
  notices: readonly PageNotice[],
  shown = true,
): void {
  const page = useContext(StatusPage);
  const latest = useRef(notices);
  latest.current = notices;
  const said = saidOf(notices);
  useEffect(() => {
    if (page === undefined) {
      if (latest.current.length === 0) return;
      throw new Error(
        `page notice ${latest.current[0]?.key ?? ""} of ${part} has no page to be said in`,
      );
    }
    if (!shown) {
      declarePageNotices(page, part, [], true);
      return;
    }
    // The callbacks are read as they are when pressed.
    declarePageNotices(
      page,
      part,
      latest.current.map((one, index) => ({
        ...one,
        ...(one.actions === undefined
          ? {}
          : {
              actions: one.actions.map((action, at) => ({
                ...buttonOf(action),
                run: () => latest.current[index]?.actions?.[at]?.run(),
              })),
            }),
        ...(one.close === undefined
          ? {}
          : { close: () => latest.current[index]?.close?.() }),
      })),
    );
  }, [page, part, said, shown]);
  useEffect(
    () => () => {
      if (page !== undefined) declarePageNotices(page, part, [], true);
    },
    [page, part],
  );
}
