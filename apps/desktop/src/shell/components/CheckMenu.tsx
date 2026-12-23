/**
 * A menu of checked rows (`docs/design-language.md`, "Floats" and "Status
 * bar"): each row one thing that is on or off, the check in its glyph box,
 * one press to check or uncheck it, the menu staying open. The one drawing
 * of it: the auto actions' menu (`AutomaticMenu.tsx`) and a status item's
 * card of checks (an Agent's browser grants, `statusBar/agentAccess.tsx`)
 * are it, and the float or card it sits in is theirs.
 */

import { Fragment, type ReactNode, type Ref } from "react";

export interface CheckOption {
  readonly id: string;
  readonly label: string;
  /** What checking it does: its second line, and its tooltip. */
  readonly detail?: string;
  /** A word at the row's end: whose the check is. */
  readonly note?: string;
  readonly on: boolean;
}

/** The rows alone, for a menu whose box is its owner's. */
export function CheckRows({
  options,
  toggle,
}: {
  readonly options: readonly CheckOption[];
  readonly toggle: (id: string, on: boolean) => void;
}) {
  return (
    <>
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          role="menuitemcheckbox"
          aria-checked={option.on}
          aria-label={option.label}
          {...(option.note === undefined
            ? {}
            : { "aria-description": option.note })}
          {...(option.detail === undefined ? {} : { title: option.detail })}
          className="mac-list-row"
          data-lines={option.detail === undefined ? undefined : "2"}
          data-check={option.id}
          onClick={() => {
            toggle(option.id, !option.on);
          }}
        >
          {/* A menu's checked row: the check in its glyph box. */}
          <span className="mac-list-glyph mac-menu-check" aria-hidden="true" />
          <span className="mac-list-text">
            <span className="mac-list-title">{option.label}</span>
            {option.detail === undefined ? null : (
              <span className="mac-list-subtitle">{option.detail}</span>
            )}
          </span>
          {option.note === undefined ? null : (
            <span className="mac-list-accessory mac-caption">
              {option.note}
            </span>
          )}
        </button>
      ))}
    </>
  );
}

/** The menu's heading: what its rows are of, on the rows' left line. */
export function CheckMenuIntro({ children }: { readonly children: ReactNode }) {
  return (
    <div className="mac-menu-intro" role="none">
      {children}
    </div>
  );
}

/** One group of a menu's rows, under its own heading. */
export interface CheckGroup {
  readonly id: string;
  readonly intro: ReactNode;
  readonly options: readonly CheckOption[];
}

/**
 * A whole menu of checked rows, in a box its owner places (a status item's
 * card): one list of `options` under `intro`, or `groups`, each under its
 * own heading (an Agent's grants: the browser's, and the ones beside them).
 * `back`, when there is something to take back, is its last row, under a
 * divider: it undoes what the checks did.
 */
export function CheckMenu({
  label,
  intro,
  options = [],
  groups = [],
  toggle,
  back,
  menuRef,
}: {
  /** Its name for a screen reader. */
  readonly label: string;
  readonly intro?: ReactNode;
  readonly options?: readonly CheckOption[];
  readonly groups?: readonly CheckGroup[];
  readonly toggle: (id: string, on: boolean) => void;
  readonly back?:
    | {
        readonly label: string;
        readonly detail: string;
        readonly press: () => void;
      }
    | undefined;
  readonly menuRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div className="mac-menu" role="menu" aria-label={label} ref={menuRef}>
      {intro === undefined ? null : <CheckMenuIntro>{intro}</CheckMenuIntro>}
      <CheckRows options={options} toggle={toggle} />
      {groups.map((group) => (
        <Fragment key={group.id}>
          <CheckMenuIntro>{group.intro}</CheckMenuIntro>
          <CheckRows options={group.options} toggle={toggle} />
        </Fragment>
      ))}
      {back === undefined ? null : (
        <>
          <hr />
          <button
            type="button"
            role="menuitem"
            className="mac-list-row"
            data-lines="2"
            onClick={(event) => {
              // This row goes with what it undid: the keys stay in the menu.
              event.currentTarget.parentElement
                ?.querySelector<HTMLElement>("[data-check]")
                ?.focus();
              back.press();
            }}
          >
            <span className="mac-list-glyph" aria-hidden="true" />
            <span className="mac-list-text">
              <span className="mac-list-title">{back.label}</span>
              <span className="mac-list-subtitle">{back.detail}</span>
            </span>
          </button>
        </>
      )}
    </div>
  );
}
