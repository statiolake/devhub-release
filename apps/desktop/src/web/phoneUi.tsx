/**
 * What the phone draws where the window has main draw it (`docs/web-ui.md`,
 * "Menus, files and the desktop"): a row's menu (the window's is native),
 * the file a link would open on the desktop and the choice to open it
 * there, a word that something the phone asked is shown on the desktop,
 * and the phone's page notices (`docs/page-notices.md`): with no
 * notification history on the phone, they are said here, under its bar,
 * for as long as their page declares them (`PageNoticeItems`).
 */

import {
  useEffect,
  useRef,
  useSyncExternalStore,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type {
  ContextMenuItemWire,
  ContextMenuRequestWire,
} from "../ipc/contract";
import type { PhoneUi } from "./bridge";
import {
  PageNoticeItems,
  usePageNoticesHere,
  useSayPageNoticesHere,
} from "../shell/pageNotices/PageNoticesHere";

interface Notice {
  readonly id: number;
  readonly message: string;
}

interface PhoneUiState {
  readonly menu?: {
    readonly request: ContextMenuRequestWire;
    readonly choose: (id: string | undefined) => void;
  };
  readonly confirm?: {
    readonly title: string;
    readonly detail: string;
    readonly answer: (go: boolean) => void;
  };
  readonly notices: readonly Notice[];
}

/** How long a word about the desktop stays, unless put away first. */
export const NOTICE_MS = 6000;

/** The page's menus, questions and notices, for `bridge.ts` to ask and the page to draw. */
export class PhoneUiStore implements PhoneUi {
  #state: PhoneUiState = { notices: [] };
  #next = 1;
  readonly #listeners = new Set<() => void>();

  readonly menu = (
    request: ContextMenuRequestWire,
  ): Promise<string | undefined> =>
    new Promise((resolve) => {
      // One menu at a time: a new one is the old one put away.
      this.#state.menu?.choose(undefined);
      const choose = (id: string | undefined) => {
        if (this.#state.menu?.choose === choose)
          this.#set({ ...this.#state, menu: undefined });
        resolve(id);
      };
      this.#set({ ...this.#state, menu: { request, choose } });
    });

  readonly confirmOnDesktop = (what: {
    readonly title: string;
    readonly detail: string;
  }): Promise<boolean> =>
    new Promise((resolve) => {
      this.#state.confirm?.answer(false);
      const answer = (go: boolean) => {
        if (this.#state.confirm?.answer === answer)
          this.#set({ ...this.#state, confirm: undefined });
        resolve(go);
      };
      this.#set({ ...this.#state, confirm: { ...what, answer } });
    });

  readonly onDesktop = (message: string): void => {
    const id = this.#next++;
    this.#set({
      ...this.#state,
      notices: [
        ...this.#state.notices.filter((each) => each.message !== message),
        { id, message },
      ],
    });
    setTimeout(() => this.dismiss(id), NOTICE_MS);
  };

  readonly dismiss = (id: number): void => {
    if (!this.#state.notices.some((each) => each.id === id)) return;
    this.#set({
      ...this.#state,
      notices: this.#state.notices.filter((each) => each.id !== id),
    });
  };

  readonly current = (): PhoneUiState => this.#state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  #set(state: PhoneUiState): void {
    this.#state = state;
    for (const listener of [...this.#listeners]) listener();
  }
}

/** The menus, questions and notices the store holds, drawn over the page. */
export function PhoneUiLayer({ store }: { readonly store: PhoneUiStore }) {
  const state = useSyncExternalStore(store.subscribe, store.current);
  useSayPageNoticesHere();
  const pageNotices = usePageNoticesHere();
  return (
    <>
      {state.menu === undefined ? null : (
        <MenuSheet
          items={state.menu.request.items}
          choose={state.menu.choose}
        />
      )}
      {state.confirm === undefined ? null : <ConfirmSheet {...state.confirm} />}
      {state.notices.length === 0 && pageNotices.length === 0 ? null : (
        <div className="web-notices">
          <PageNoticeItems notices={pageNotices} />
          {state.notices.map((notice) => (
            <div key={notice.id} className="web-desktop-notice" role="status">
              <span>{notice.message}</span>
              <button
                type="button"
                className="web-button"
                onClick={() => store.dismiss(notice.id)}
              >
                OK
              </button>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

/** Up and Down through a sheet's buttons, Escape out of it. */
function sheetKeys(
  event: KeyboardEvent<HTMLElement>,
  cancel: () => void,
): void {
  if (event.key === "Escape") {
    event.preventDefault();
    cancel();
    return;
  }
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const buttons = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
      "button:not(:disabled)",
    ),
  ];
  if (buttons.length === 0) return;
  event.preventDefault();
  const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
  const step = event.key === "ArrowDown" ? 1 : -1;
  buttons[(at + step + buttons.length) % buttons.length]?.focus();
}

/** Focus the sheet's first button as it opens, and give the focus back as it closes. */
function useSheetFocus(): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    ref.current
      ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus();
    return () => before?.focus?.();
  }, []);
  return ref;
}

function MenuSheet({
  items,
  choose,
}: {
  readonly items: readonly ContextMenuItemWire[];
  readonly choose: (id: string | undefined) => void;
}) {
  const ref = useSheetFocus();
  return (
    <div
      className="web-sheet-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) choose(undefined);
      }}
    >
      <div
        ref={ref}
        className="web-sheet web-menu"
        role="menu"
        onKeyDown={(event) => sheetKeys(event, () => choose(undefined))}
      >
        <MenuItems items={items} choose={choose} />
        <button
          type="button"
          className="web-menu-cancel"
          onClick={() => choose(undefined)}
        >
          キャンセル
        </button>
      </div>
    </div>
  );
}

/** A menu's items; a submenu's are listed under its name, indented. */
function MenuItems({
  items,
  choose,
}: {
  readonly items: readonly ContextMenuItemWire[];
  readonly choose: (id: string | undefined) => void;
}) {
  return (
    <>
      {items.map((item) => (
        <div key={item.id} className="web-menu-entry">
          {item.separatorBefore === true ? (
            <hr className="web-menu-separator" />
          ) : null}
          {item.submenu === undefined ? (
            <button
              type="button"
              role="menuitem"
              className="web-menu-item"
              disabled={item.enabled === false}
              onClick={() => choose(item.id)}
            >
              {item.label}
            </button>
          ) : (
            <div role="group" aria-label={item.label}>
              <p className="web-menu-heading">{item.label}</p>
              <div className="web-menu-sub">
                <MenuItems items={item.submenu} choose={choose} />
              </div>
            </div>
          )}
        </div>
      ))}
    </>
  );
}

function ConfirmSheet({
  title,
  detail,
  answer,
}: {
  readonly title: string;
  readonly detail: string;
  readonly answer: (go: boolean) => void;
}) {
  const ref = useSheetFocus();
  return (
    <div
      className="web-sheet-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) answer(false);
      }}
    >
      <div
        ref={ref}
        className="web-sheet web-confirm"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(event) => sheetKeys(event, () => answer(false))}
      >
        <h2>{title}</h2>
        <p className="web-confirm-detail">{detail}</p>
        <p className="web-confirm-note">
          ファイルはデスクトップにある DevHub のエディタで開きます。
        </p>
        <div className="web-confirm-actions">
          <button
            type="button"
            className="web-button"
            onClick={() => answer(false)}
          >
            キャンセル
          </button>
          <button
            type="button"
            className="web-button"
            data-tone="accent"
            onClick={() => answer(true)}
          >
            デスクトップで開く
          </button>
        </div>
      </div>
    </div>
  );
}
