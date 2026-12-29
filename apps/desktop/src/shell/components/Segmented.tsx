/**
 * The segmented control (`docs/design/primitives.md`): buttons side by side of
 * which one is chosen, a radio group with its keys (`accessibility/roleKeys.ts`).
 * A press on the chosen one chooses nothing.
 */

/** One of a few things chosen between, all of them shown. */
export interface SegmentedOption<Id extends string = string> {
  readonly id: Id;
  readonly label: string;
  /** What choosing it does. */
  readonly tooltip?: string | undefined;
}

export interface SegmentedProps<Id extends string> {
  /** What is chosen between, as it is read aloud. */
  readonly label: string;
  readonly options: readonly SegmentedOption<Id>[];
  readonly chosen: Id | undefined;
  readonly onChoose: (id: Id) => void;
  /**
   * Where another control has the keys: the keyboard stays with it over a press
   * (`field`: a picker's), or the buttons are no stops of it and small, walked by
   * the bar's own keys (`bar`: the status bar).
   */
  readonly within?: "field" | "bar";
  readonly className?: string;
  /** The item of the status bar it is. */
  readonly item?: string | undefined;
}

export function Segmented<Id extends string>({
  label,
  options,
  chosen,
  onChoose,
  within,
  className,
  item,
}: SegmentedProps<Id>) {
  const bar = within === "bar";
  return (
    <span
      className={
        className === undefined ? "mac-segmented" : `mac-segmented ${className}`
      }
      role="radiogroup"
      aria-label={label}
      title={bar ? label : undefined}
      data-item={item}
    >
      {options.map((one) => (
        <button
          key={one.id}
          type="button"
          tabIndex={bar ? -1 : undefined}
          className="mac-button"
          data-size={bar ? "small" : undefined}
          role="radio"
          aria-checked={one.id === chosen}
          title={one.tooltip}
          data-choice={one.id}
          onMouseDown={
            within === "field"
              ? (event) => {
                  event.preventDefault();
                }
              : undefined
          }
          onClick={() => {
            if (one.id !== chosen) onChoose(one.id);
          }}
        >
          {one.label}
        </button>
      ))}
    </span>
  );
}
