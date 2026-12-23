/**
 * What the phone draws where the window has main draw it (`docs/web-ui.md`,
 * "Menus, files and the desktop"): a row's menu (the window's is native),
 * the file a link would open on the desktop and the choice to open it
 * there, a word that something the phone asked is shown on the desktop,
 * and the phone's page notices (`docs/page-notices.md`): with no
 * notification history on the phone, they are said here, under its bar,
 * for as long as their page declares them (`PageNoticeItems`).
 */

import { READ_MS } from "../model/hand";
import { Listeners } from "../model/listeners";
import { stepTo } from "../shell/accessibility/roleKeys";
import { Fragment, useSyncExternalStore } from "react";
import type { ContextMenuItem, ContextMenu } from "../ipc/contextMenu";
import type { PageNotice } from "../shell/pageNotices/registry";
import type { PhoneUi } from "./bridge";
import { Sheet } from "./Sheet";
import {
  PageNoticeItems,
  usePageNoticesHere,
  useSayPageNoticesHere,
} from "../shell/pageNotices/PageNoticesHere";
import type { Wording } from "../model/notice";

/** A word about the desktop, on screen. */
interface Said extends Wording {
  readonly id: number;
}

interface PhoneUiState {
  readonly menu?: {
    readonly request: ContextMenu;
    readonly choose: (id: string | undefined) => void;
  };
  readonly confirm?: {
    readonly title: string;
    readonly detail: string;
    readonly answer: (go: boolean) => void;
  };
  readonly notices: readonly Said[];
}

/** The page's menus, questions and notices, for `bridge.ts` to ask and the page to draw. */
export class PhoneUiStore implements PhoneUi {
  #state: PhoneUiState = { notices: [] };
  #next = 1;
  readonly #listeners = new Listeners<() => void>();

  readonly menu = (request: ContextMenu): Promise<string | undefined> =>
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

  readonly say = (summary: string, during?: Promise<unknown>): void => {
    const id = this.#next++;
    this.#set({
      ...this.#state,
      notices: [
        ...this.#state.notices.filter((each) => each.summary !== summary),
        { id, summary },
      ],
    });
    const away = () => this.dismiss(id);
    // One about a question stays until that is answered.
    if (during === undefined) setTimeout(away, READ_MS);
    else void during.then(away, away);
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
    return this.#listeners.add(listener);
  };

  #set(state: PhoneUiState): void {
    this.#state = state;
    this.#listeners.tell();
  }
}

/**
 * The menus, questions and notices the store holds, drawn over the page,
 * with the notices of the pages it shows and the document's own (`notices`).
 */
export function PhoneUiLayer({
  store,
  notices = [],
}: {
  readonly store: PhoneUiStore;
  readonly notices?: readonly PageNotice[];
}) {
  const state = useSyncExternalStore(store.subscribe, store.current);
  useSayPageNoticesHere();
  const pageNotices = [...notices, ...usePageNoticesHere()];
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
              <span>{notice.summary}</span>
              <button
                type="button"
                className="mac-button"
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

function MenuSheet({
  items,
  choose,
}: {
  readonly items: readonly ContextMenuItem[];
  readonly choose: (id: string | undefined) => void;
}) {
  return (
    <Sheet
      role="menu"
      className="mac-menu"
      onClose={() => {
        choose(undefined);
      }}
    >
      <MenuItems items={items} choose={choose} />
      <button
        type="button"
        role="menuitem"
        className="mac-button web-sheet-close"
        onClick={() => choose(undefined)}
      >
        キャンセル
      </button>
    </Sheet>
  );
}

/** A menu's items; a submenu's are listed under its name. */
function MenuItems({
  items,
  choose,
}: {
  readonly items: readonly ContextMenuItem[];
  readonly choose: (id: string | undefined) => void;
}) {
  return (
    <>
      {items.map((item) => (
        <Fragment key={item.id}>
          {item.separatorBefore === true ? <hr /> : null}
          {item.submenu === undefined ? (
            <button
              type="button"
              role="menuitem"
              className="mac-list-row"
              disabled={item.enabled === false}
              onClick={() => choose(item.id)}
            >
              {item.label}
            </button>
          ) : (
            <div
              role="group"
              aria-label={item.label}
              className="web-menu-group mac-menu"
            >
              <div className="mac-menu-intro">{item.label}</div>
              <MenuItems items={item.submenu} choose={choose} />
            </div>
          )}
        </Fragment>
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
  return (
    <Sheet
      label={title}
      className="web-confirm"
      onKeyDown={(event) => {
        // Its answers are walked as a menu's rows are.
        const buttons = [
          ...event.currentTarget.querySelectorAll<HTMLElement>("button"),
        ];
        const at = buttons.indexOf(document.activeElement as HTMLElement);
        const to = stepTo(event.key, at, buttons.length);
        if (to === undefined) return;
        event.preventDefault();
        buttons[to]?.focus();
      }}
      onClose={() => {
        answer(false);
      }}
    >
      <h2>{title}</h2>
      <p className="web-confirm-detail">{detail}</p>
      <p className="web-confirm-note">
        ファイルはデスクトップにある DevHub のエディタで開きます。
      </p>
      <div className="web-confirm-actions">
        <button
          type="button"
          className="mac-button"
          onClick={() => answer(false)}
        >
          キャンセル
        </button>
        <button
          type="button"
          className="mac-button"
          data-kind="primary"
          onClick={() => answer(true)}
        >
          デスクトップで開く
        </button>
      </div>
    </Sheet>
  );
}
