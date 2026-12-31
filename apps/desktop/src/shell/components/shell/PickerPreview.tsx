import { useMemo, useRef, type ReactNode } from "react";

/**
 * `docs/design-language.md`, "Picker and command line" ("Whether it has a
 * preview").
 * - `none`: the list alone.
 * - `rows`: `PickerItem.preview` of the row the person is on.
 * - `aside`: the column the source draws itself (an Editor's file, an
 *   earlier session), about the row `onActiveChange` reports.
 */
export type PickerPreviewColumn =
  | { readonly kind: "none" }
  | { readonly kind: "rows" }
  | { readonly kind: "aside"; readonly aside: ReactNode };

/**
 * `text` is words (a notice, an Issue, a note); `still` is an existing
 * component mounted still, taking no key and no pointer.
 */
export type PickerPreview =
  | { readonly kind: "text"; readonly title?: string; readonly text: string }
  | {
      readonly kind: "tabs";
      readonly title: string;
      readonly tabs: readonly {
        readonly name: string;
        readonly current: boolean;
        readonly pages: readonly {
          readonly glyph?: ReactNode;
          readonly label: string;
        }[];
      }[];
    }
  /**
   * A page that is not drawn still (a terminal, a browser, an Agent). `lines`
   * say what it is at: a folder, an address, what it is doing.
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

/** Fades to the new row's, but not while keys arrive faster than the fade. */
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
