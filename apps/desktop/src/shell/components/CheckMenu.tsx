/**
 * A menu of checked rows (`docs/design-language.md`, "Floats" and "Status
 * bar"): each row one thing that is on or off, the check in its glyph box,
 * one press to check or uncheck it, the menu staying open. The one drawing
 * of it: the auto actions' menu (`SmartButtons.tsx`) and a status item's
 * card of checks (an Agent's browser grants, `statusBar/agentAccess.tsx`)
 * are it, and the float or card it sits in is theirs.
 */

import { Fragment, type ReactNode, type Ref } from "react";

export interface CheckOption {
  readonly id: string;
  readonly label: string;
  /** What checking it does: its second line, and its tooltip. */
  readonly detail?: string;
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
 */
export function CheckMenu({
  label,
  intro,
  options = [],
  groups = [],
  toggle,
  menuRef,
}: {
  /** Its name for a screen reader. */
  readonly label: string;
  readonly intro?: ReactNode;
  readonly options?: readonly CheckOption[];
  readonly groups?: readonly CheckGroup[];
  readonly toggle: (id: string, on: boolean) => void;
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
    </div>
  );
}
