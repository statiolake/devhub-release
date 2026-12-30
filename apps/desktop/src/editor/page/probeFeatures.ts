/**
 * The probe's half of what `docs/language-servers.md` ("Completion: Monaco's
 * widget") says holds of Monaco's features, each fed by a fake provider and
 * driven only by `editor.trigger` commands.
 *
 * A command runs inside an engine call (`EditorController.run`), as a key's
 * handler would run it, so a change it makes is not counted as one outside the
 * engine; the mouse's are.
 */

import { markerSeverity } from "./markers";
import { monaco, suggestInternals } from "../monaco/load";
import type { EditorController } from "./controller";

export interface FakeItem {
  readonly label: string;
  /** Absent: the label is inserted. */
  readonly insertText?: string;
  readonly detail?: string;
}

const LEGEND: monaco.languages.SemanticTokensLegend = {
  tokenTypes: ["function", "type", "variable", "keyword"],
  tokenModifiers: [],
};

export function featuresProbe(c: EditorController) {
  const m = () => c.current();
  const fakes = new Map<string, monaco.IDisposable>();
  const replace = (name: string, fake?: monaco.IDisposable) => {
    fakes.get(name)?.dispose();
    fakes.delete(name);
    if (fake) fakes.set(name, fake);
  };
  const suggestWidget = () =>
    m().floats.querySelector<HTMLElement>(".editor-widget.suggest-widget");

  return {
    /** For every language; each item replaces the word before the cursor. */
    fakeCompletions: (items: readonly FakeItem[]) => {
      replace(
        "completions",
        monaco.languages.registerCompletionItemProvider("*", {
          provideCompletionItems: (model, position) => {
            const word = model.getWordUntilPosition(position);
            const range = new monaco.Range(
              position.lineNumber,
              word.startColumn,
              position.lineNumber,
              position.column,
            );
            return {
              suggestions: items.map((item) => ({
                label: item.label,
                kind: monaco.languages.CompletionItemKind.Function,
                insertText: item.insertText ?? item.label,
                ...(item.detail === undefined ? {} : { detail: item.detail }),
                range,
              })),
            };
          },
        }),
      );
    },
    /** For every language, after the cursor. */
    fakeInline: (text: string) => {
      replace(
        "inline",
        monaco.languages.registerInlineCompletionsProvider("*", {
          provideInlineCompletions: (_model, position) => ({
            items: [
              {
                insertText: text,
                range: new monaco.Range(
                  position.lineNumber,
                  position.column,
                  position.lineNumber,
                  position.column,
                ),
              },
            ],
          }),
          disposeInlineCompletions: () => undefined,
        }),
      );
    },
    /** Each `[line, column, length, type]`, from 1, `type` a `LEGEND` name. */
    fakeSemanticTokens: (
      tokens: readonly (readonly [number, number, number, string])[],
    ) => {
      replace(
        "semantic",
        monaco.languages.registerDocumentSemanticTokensProvider("*", {
          getLegend: () => LEGEND,
          provideDocumentSemanticTokens: () => {
            const data: number[] = [];
            let line = 0;
            let start = 0;
            for (const [l, col, length, type] of tokens) {
              const dl = l - 1 - line;
              data.push(
                dl,
                dl === 0 ? col - 1 - start : col - 1,
                length,
                LEGEND.tokenTypes.indexOf(type),
                0,
              );
              line = l - 1;
              start = col - 1;
            }
            return { data: new Uint32Array(data) };
          },
          releaseDocumentSemanticTokens: () => undefined,
        }),
      );
    },
    /** Each `[line, start column, end column, severity]`. */
    fakeMarkers: (
      markers: readonly (readonly [
        number,
        number,
        number,
        "error" | "warning" | "info" | "hint",
      ])[],
    ) => {
      monaco.editor.setModelMarkers(
        m().model,
        "devhub-probe",
        markers.map(([line, start, end, s]) => ({
          startLineNumber: line,
          startColumn: start,
          endLineNumber: line,
          endColumn: end,
          severity: markerSeverity(s),
          message: `a ${s}`,
        })),
      );
    },
    featuresOff: () => {
      for (const name of [...fakes.keys()]) replace(name);
      for (const model of monaco.editor.getModels()) {
        monaco.editor.setModelMarkers(model, "devhub-probe", []);
      }
      const now = m();
      c.run(now, () => {
        now.editor.trigger("devhub", "hideSuggestWidget", null);
        now.editor.trigger("devhub", "editor.action.inlineSuggest.hide", null);
      });
    },
    command: (id: string, payload?: unknown) => {
      const now = m();
      c.run(now, () => {
        now.editor.trigger("devhub", id, payload ?? null);
      });
    },
    /**
     * As `acceptSelectedSuggestion` accepts, but without its undo stops
     * (`_insertSuggestion`'s flags), inside an engine call: an insert stays one
     * undo step.
     */
    acceptWithoutUndoStops: () => {
      const now = m();
      const suggest = suggestInternals(now.editor);
      const focused = suggest.focused();
      if (!focused) throw new Error("probe: no suggestion focused");
      c.run(now, () => {
        suggest.insert(focused);
      });
    },
    suggest: () => {
      const el = suggestWidget();
      const shown = el?.classList.contains("visible") ?? false;
      const rows = [...(el?.querySelectorAll(".monaco-list-row") ?? [])];
      const focused = el?.querySelector<HTMLElement>(
        ".monaco-list-row.focused",
      );
      const label = (row: Element | null | undefined) =>
        row?.querySelector(".label-name")?.textContent ?? null;
      const box = el?.getBoundingClientRect();
      return {
        shown,
        labels: rows
          .sort(
            (a, b) =>
              Number(a.getAttribute("data-index")) -
              Number(b.getAttribute("data-index")),
          )
          .map(label),
        focused: label(focused),
        background: el ? getComputedStyle(el).backgroundColor : null,
        /**
         * The float's edge is its shadow: a transparent border is its padding
         * (`padMenu`), and no line.
         */
        edge: el
          ? getComputedStyle(el).borderTopColor === "rgba(0, 0, 0, 0)"
            ? "0px"
            : getComputedStyle(el).borderTopWidth
          : null,
        shadow: el ? getComputedStyle(el).boxShadow : null,
        selected: focused ? getComputedStyle(focused).backgroundColor : null,
        cursor: focused ? getComputedStyle(focused).cursor : null,
        detail: (() => {
          const el = focused?.querySelector<HTMLElement>(".details-label");
          return el && getComputedStyle(el).display !== "none"
            ? el.textContent
            : null;
        })(),
        /** Labels drawn wider than their box. */
        clipped: rows
          .filter((row) =>
            [...row.querySelectorAll<HTMLElement>(".main, .main > .left")].some(
              (el) => el.scrollWidth > el.clientWidth,
            ),
          )
          .map(label),
        font: focused
          ? getComputedStyle(focused.querySelector(".label-name") ?? focused)
              .fontFamily
          : null,
        rect: box
          ? { x: box.x, y: box.y, width: box.width, height: box.height }
          : null,
        rowPoint: (() => {
          const r = rows[1]?.getBoundingClientRect();
          return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
        })(),
      };
    },
    ghost: () => {
      const parts = [
        ...m().host.querySelectorAll<HTMLElement>(
          ".ghost-text-decoration, .ghost-text-decoration-preview, .ghost-text",
        ),
      ];
      return {
        text: parts.map((p) => p.textContent).join(""),
        italic: parts[0] ? getComputedStyle(parts[0]).fontStyle : null,
        opacity: parts[0] ? getComputedStyle(parts[0]).opacity : null,
        syntaxHighlighted:
          parts[0]?.classList.contains("syntax-highlighted") ?? false,
      };
    },
    squiggles: () =>
      [
        ...m().host.querySelectorAll<HTMLElement>(
          "[class*='squiggly-']:not(.squiggly-inline-unnecessary)",
        ),
      ].map((el) => {
        const kind = [...el.classList].find((k) => k.startsWith("squiggly-"));
        const image = decodeURIComponent(getComputedStyle(el).backgroundImage);
        return {
          kind,
          color:
            /(?:fill|stroke)='(#[0-9a-fA-F]{6,8})'/u.exec(image)?.[1] ?? image,
        };
      }),
    tokenColor: (n: number, text: string) => {
      const editor = m().editor;
      const top = editor.getTopForLineNumber(n) - editor.getScrollTop();
      for (const line of m().host.querySelectorAll<HTMLElement>(".view-line")) {
        if (Math.abs(parseFloat(line.style.top) - top) > 1) continue;
        for (const span of line.querySelectorAll<HTMLElement>("span > span")) {
          if (span.textContent?.trim() === text)
            return getComputedStyle(span).color;
        }
      }
      return null;
    },
  };
}
