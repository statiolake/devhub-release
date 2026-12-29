/**
 * The field that finds among what is under it: a setting, an entry of a list.
 * Escape takes the search back first, and only then leaves the field, which is
 * the window's to do (`SettingsApp`).
 */

import type { Ref } from "react";
import { entersBy } from "../shell/components/shell/entersBy";
import { leavesBy } from "../shell/components/shell/leavesBy";

export function SearchField({
  ref,
  label,
  placeholder = label,
  value,
  onChange,
  onEnter,
}: {
  readonly ref?: Ref<HTMLInputElement>;
  readonly label: string;
  /** The name, where nothing else is given. */
  readonly placeholder?: string;
  readonly value: string;
  readonly onChange: (next: string) => void;
  /** Return: to what was found first. */
  readonly onEnter: () => void;
}) {
  return (
    <input
      ref={ref}
      type="search"
      className="mac-field"
      aria-label={label}
      placeholder={placeholder}
      value={value}
      onChange={(event) => {
        onChange(event.target.value);
      }}
      onKeyDown={(event) => {
        if (value !== "" && leavesBy(event)) onChange("");
        else if (entersBy(event)) onEnter();
      }}
    />
  );
}
