/** What a picker shows beside its list about the row the person is on. */

import { useMemo, useRef, type ReactNode } from "react";

/**
 * Whether the picker has a preview column, and what fills it: a fact of the
 * source, declared where the picker is opened and never read from what the
 * sheet holds.
 *
 * - `"none"`: the list alone, whatever its rows carry. A row's `preview`
 *   in such a source is not drawn: the column is the source's, not a row's,
 *   and a row cannot open one.
 * - `"rows"`: the column of the row the person is on (`PickerItem.preview`);
 *   empty on a row that has none, and before any row has come.
 * - `{ aside }`: the column the source draws itself (an Editor's file, an
 *   earlier session), about the row `onActiveChange` reports.
 *
 * A source that declares one has its column from the first frame, before a
 * row, a listing or a preview has arrived; one that does not never has it.
 * Nothing after the sheet opens adds or takes the column away, so the split
 * of `--picker-width` (the list 400, the preview the rest) is the one the
 * sheet opened with. Under 720 of room the column is left out by the
 * stylesheet (`macos.css`), the one narrow-window rule.
 */
export type PickerPreviewColumn =
  | "none"
  | "rows"
  | { readonly aside: ReactNode };

/**
 * What the picker shows beside its list about the row the person is on
 * (`PickerItem.preview`), in a source that declares `preview: "rows"`. `text` is words (a notice,
 * an Issue, a note); `still` is an existing component mounted still, taking
 * no key and no pointer (a file is the Editor's own, given as `aside`).
 */
export type PickerPreview =
  | { readonly kind: "text"; readonly title?: string; readonly text: string }
  /** A Workspace: its tabs, each with the pages it shows. */
  | {
      readonly kind: "tabs";
      readonly title: string;
      readonly tabs: readonly {
        readonly name: string;
        /** The tab on screen in that Workspace. */
        readonly current: boolean;
        readonly pages: readonly {
          readonly glyph?: ReactNode;
          readonly label: string;
        }[];
      }[];
    }
  /**
   * A page that is not drawn still (a terminal, a browser, an Agent): its
   * kind's glyph, its title and what it is at (a folder, an address, what
   * it is doing), a line each.
   */
  | {
      readonly kind: "page";
      readonly glyph?: ReactNode;
      readonly title: string;
      readonly lines: readonly string[];
    }
  | { readonly kind: "still"; readonly node: ReactNode };

function Preview({ preview }: { readonly preview: PickerPreview }) {
  switch (preview.kind) {
    case "text":
      return (
        <>
          {preview.title === undefined ? null : (
            <h3 className="picker-preview-title">{preview.title}</h3>
          )}
          <p className="picker-preview-text">{preview.text}</p>
        </>
      );
    case "tabs":
      return (
        <>
          <h3 className="picker-preview-title">{preview.title}</h3>
          {preview.tabs.map((tab, index) => (
            <section key={index} className="picker-preview-tab">
              <h4
                className="picker-preview-tab-name"
                data-current={tab.current ? "" : undefined}
              >
                {tab.name}
              </h4>
              <ul className="picker-preview-pages">
                {tab.pages.map((page, at) => (
                  <li key={at} className="picker-preview-page">
                    <span className="picker-preview-glyph" aria-hidden="true">
                      {page.glyph}
                    </span>
                    <span className="picker-preview-label">{page.label}</span>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </>
      );
    case "page":
      return (
        <>
          <h3 className="picker-preview-title picker-preview-page">
            <span className="picker-preview-glyph" aria-hidden="true">
              {preview.glyph}
            </span>
            <span className="picker-preview-label">{preview.title}</span>
          </h3>
          {preview.lines.map((line, index) => (
            <p key={index} className="picker-preview-text">
              {line}
            </p>
          ))}
        </>
      );
    case "still":
      return <>{preview.node}</>;
  }
}

/**
 * The column of the row the person is on. The old row's preview gives way to
 * the new by a fade, and by none while keys arrive faster than the fade.
 */
export function RowPreview({
  of,
  preview,
}: {
  /** The row's id. */
  readonly of: string | undefined;
  readonly preview: PickerPreview | undefined;
}) {
  const turned = useRef(0);
  const hurried = useMemo(() => {
    const now = performance.now();
    const fast = now - turned.current < 120;
    turned.current = now;
    return fast;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [of]);
  return (
    <div
      key={of}
      className="picker-preview"
      data-hurried={hurried ? "" : undefined}
      inert
    >
      {preview === undefined ? null : <Preview preview={preview} />}
    </div>
  );
}
