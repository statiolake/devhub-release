/**
 * A page's notices (`docs/page-notices.md`): what is wrong with this page,
 * or stands about it. The one interface by which any page — a
 * conversation, a browser, an Editor, an extension's page, Settings — says
 * a trouble of its own.
 *
 * A page declares its whole set, keyed by trouble, whenever its facts move
 * (`usePageNotices`); nothing raises or withdraws one by hand. The same key
 * is the same notice, its words updated in place; a key the page stops
 * declaring is resolved.
 *
 * Where they are said is the document's edge, not the page's. The
 * window's document tells its whole set through its bridge
 * (`ShellBridge.tellPageNotices`, connected once by its entry,
 * `connectPageNotices`), to DevHub's notices, each naming its page, and a
 * press comes back here, to the closure the page gave last. A document the
 * person looks at instead of the window (Settings, the Task Manager, the
 * Token Manager, the phone) says its own in itself (`PageNoticesHere`).
 *
 * Notices are registered under the page's key (`StatusPage`, the one the
 * page's status items are registered under: its region's). A notice
 * declared where there is no page has nowhere to be said: that throws,
 * never says nothing. Nor does one declared in a document that never
 * connected its bridge: that is reported as the window's failure.
 */

import { useContext, useEffect, useRef } from "react";
import type {
  NoticeLevel,
  PageNoticePressWire,
  PageNoticeSaidWire,
  ShellBridge,
} from "../../ipc/contract";
import { reportUnhandled } from "../failure";
import { StatusPage } from "../statusBar/registry";

/** One button of a notice: what it says, and what pressing it does (a command where there is one). */
export interface PageNoticeAction {
  readonly label: string;
  readonly run: () => void;
}

export interface PageNotice {
  /**
   * The trouble it is: the same key is the same notice while the page
   * declares it, so a trouble that moves updates rather than stacks.
   * Unique among the page's notices.
   */
  readonly key: string;
  /** The app's levels (`NOTICE_LEVELS`): `error` something failed, `info` the rest. */
  readonly level: NoticeLevel;
  /** What is wrong, in a sentence, in the person's terms (no internal code). */
  readonly summary: string;
  /** Why, and the one thing to do. */
  readonly detail?: string;
  /** The buttons, in reading order: the notice's own answer last. */
  readonly actions?: readonly PageNoticeAction[];
  /**
   * The person may put it away (×, Escape): what the page does then. A
   * notice without it is there until the page stops declaring it.
   */
  readonly close?: () => void;
}

const pages = new Map<string, readonly PageNotice[]>();
const parts = new Map<string, Map<string, readonly PageNotice[]>>();
const listeners = new Set<() => void>();
const NONE: readonly PageNotice[] = [];
/**
 * The notices a part withdrew as they were — it unmounted, or is not shown
 * — by page and key: their words. Not resolved: declared again with the
 * same words, they are the same notices returning (`again`).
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
/** How many withdrawn notices are remembered. */
const WITHDRAWN_KEPT = 200;

function idOf(page: string, key: string): string {
  return `${page}\u0000${key}`;
}

/**
 * Where the document's notices go: told through the window's bridge
 * (`connectPageNotices`), or drawn in the document itself
 * (`sayPageNoticesHere`).
 */
let outlet: Pick<ShellBridge, "tellPageNotices"> | "here" | undefined;
/** Every page's notices, in order: what a document saying them itself draws. */
let everything: readonly PageNotice[] = [];
const pageOfNotice = new WeakMap<PageNotice, string>();
let telling = false;

function told(): void {
  everything = [...pages.values()].flat();
  for (const listener of [...listeners]) listener();
  if (telling) return;
  // Once the render's declarations have settled: a part that moves its
  // set (one resolved, one declared) is one telling.
  telling = true;
  queueMicrotask(() => {
    telling = false;
    tell();
  });
}

function tell(): void {
  const all: PageNoticeSaidWire[] = [];
  for (const [page, notices] of pages)
    for (const one of notices)
      all.push({
        page,
        key: one.key,
        level: one.level,
        summary: one.summary,
        ...(one.detail === undefined ? {} : { detail: one.detail }),
        actions: (one.actions ?? []).map((action) => action.label),
        closable: one.close !== undefined,
        ...(returning.has(idOf(page, one.key)) ? { again: true as const } : {}),
      });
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

function publish(page: string): void {
  const own = parts.get(page);
  const all = own === undefined ? [] : [...own.values()].flat();
  if (all.length === 0) {
    parts.delete(page);
    if (pages.delete(page)) told();
    return;
  }
  const keys = new Set(all.map((one) => one.key));
  if (keys.size !== all.length)
    throw new Error(`page notices of ${page} share a key`);
  for (const one of all) pageOfNotice.set(one, page);
  pages.set(page, all);
  told();
}

/** The notices of `page` now, in the order its parts declared them. */
export function pageNotices(page: string | undefined): readonly PageNotice[] {
  return page === undefined ? NONE : (pages.get(page) ?? NONE);
}

export function watchPageNotices(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Every page's notices now, in order, and the page each is about. */
export function allPageNotices(): readonly PageNotice[] {
  return everything;
}

/** The page `notice` (one of `allPageNotices`) is about. */
export function pageOf(notice: PageNotice): string | undefined {
  return pageOfNotice.get(notice);
}

/**
 * The document draws its notices itself (`PageNoticesHere`) until the
 * returned function is called.
 */
export function sayPageNoticesHere(): () => void {
  outlet = "here";
  return () => {
    if (outlet === "here") outlet = undefined;
  };
}

/**
 * The document's notices said through `bridge` from now on, and its
 * presses run here: once, by the document's entry. What is declared
 * already is said now (a document that starts says none from before).
 */
export function connectPageNotices(
  bridge: Pick<ShellBridge, "tellPageNotices" | "onPageNoticePress">,
): () => void {
  outlet = bridge;
  tell();
  const stop = bridge.onPageNoticePress(pressed);
  return () => {
    stop();
    if (outlet === bridge) outlet = undefined;
  };
}

/** A press from where the notice was said: the page's latest closure. */
function pressed(press: PageNoticePressWire): void {
  const notice = pageNotices(press.page).find((one) => one.key === press.key);
  // Resolved since it was said: its buttons went with it, and the press
  // that crossed it answers nothing.
  if (notice === undefined) return;
  if (press.press === "close") {
    notice.close?.();
    return;
  }
  notice.actions?.[press.press]?.run();
}

/** For tests: nothing declared, and nowhere to say it. */
export function resetPageNotices(): void {
  pages.clear();
  parts.clear();
  withdrawn.clear();
  returning.clear();
  outlet = undefined;
  everything = [];
  for (const listener of [...listeners]) listener();
}

/**
 * A part's whole set for `page`, replacing what it declared before (`[]`
 * resolves them): for what holds its page's key itself rather than in
 * context (the Editor's windows). Components declare with
 * `usePageNotices`, which is this. `withdrawing`: the part leaves (it
 * unmounts, or is not shown), and what it said is not resolved but
 * withdrawn — declared again as it was, it returns (`again`).
 */
export function declarePageNotices(
  page: string,
  part: string,
  notices: readonly PageNotice[],
  withdrawing = false,
): void {
  const own = parts.get(page) ?? new Map<string, readonly PageNotice[]>();
  parts.set(page, own);
  const now = new Set(notices.map((one) => one.key));
  for (const old of own.get(part) ?? NONE) {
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
  if (notices.length === 0) own.delete(part);
  else own.set(part, notices);
  publish(page);
}

/** What a set says, without its callbacks: what is said. */
function saidOf(notices: readonly PageNotice[]): string {
  return JSON.stringify(
    notices.map(({ actions, close, ...words }) => [
      words,
      (actions ?? []).map((one) => one.label),
      close !== undefined,
    ]),
  );
}

/**
 * The page's notices from this part while it is mounted (a page drawn by
 * several components declares each part; they are said as one page's).
 * `notices` is the part's whole set now: one it no longer declares is
 * resolved. A part that is not `shown` (another Agent of its pane's pool
 * is on screen) or unmounts withdraws its set: declared again as it was,
 * each is the same notice returning, not a new one. Inside a page only: a
 * notice declared outside one throws.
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
                label: action.label,
                run: () => latest.current[index]?.actions?.[at]?.run(),
              })),
            }),
        ...(one.close === undefined
          ? {}
          : { close: () => latest.current[index]?.close?.() }),
      })),
    );
  }, [page, part, said, shown]);
  // Unmounted (or moved to another page or part): withdrawn, not resolved.
  useEffect(
    () => () => {
      if (page !== undefined) declarePageNotices(page, part, [], true);
    },
    [page, part],
  );
}
