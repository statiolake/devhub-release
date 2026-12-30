/**
 * A menu of checked rows (`docs/design-language.md`, "Floats" and "Status
 * bar").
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

export function CheckMenuIntro({ children }: { readonly children: ReactNode }) {
  return (
    <div className="mac-menu-intro" role="none">
      {children}
    </div>
  );
}

export interface CheckGroup {
  readonly id: string;
  readonly intro: ReactNode;
  readonly options: readonly CheckOption[];
}

/**
 * In a box its owner places (a status item's card). `back` undoes what the
 * checks did.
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
