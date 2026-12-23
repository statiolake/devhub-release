/**
 * The probe's half of what `docs/language-servers.md` ("Completion: Monaco's
 * widget") says holds of Monaco's features: its suggest widget, inline completions,
 * markers and semantic tokens, each fed by a fake provider and driven only
 * by `editor.trigger` commands, as the diagnostics, the semantic tokens and the ghost text drive them.
 *
 * A command runs inside an engine call (`EditorController.run`), as a key's
 * handler would run it, so a change it makes is not counted as one outside
 * the engine; the mouse's are. Each fake is one at a time: setting it again
 * replaces it, and `featuresOff` removes them all.
 */

import { monaco, suggestInternals } from "../monaco/load";
import type { EditorController } from "./controller";

/** One completion item, as a test gives it. */
export interface FakeItem {
  readonly label: string;
  /** What is inserted, when it is not the label. */
  readonly insertText?: string;
  readonly detail?: string;
}

/** The legend the fake semantic tokens provider answers in. */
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
    m().host.querySelector<HTMLElement>(".editor-widget.suggest-widget");

  return {
    /** A completion provider for every language: `items`, each replacing the word before the cursor. */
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
    /** An inline completions provider for every language: `text` after the cursor. */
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
    /**
     * A full-document semantic tokens provider for every language: each
     * `[line, column, length, type]` (one-based, a `LEGEND` type name).
     */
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
    /** Markers on the current buffer: `[line, start column, end column, severity]`. */
    fakeMarkers: (
      markers: readonly (readonly [
        number,
        number,
        number,
        "error" | "warning" | "info" | "hint",
      ])[],
    ) => {
      const severity = {
        error: monaco.MarkerSeverity.Error,
        warning: monaco.MarkerSeverity.Warning,
        info: monaco.MarkerSeverity.Info,
        hint: monaco.MarkerSeverity.Hint,
      };
      monaco.editor.setModelMarkers(
        m().model,
        "devhub-probe",
        markers.map(([line, start, end, s]) => ({
          startLineNumber: line,
          startColumn: start,
          endLineNumber: line,
          endColumn: end,
          severity: severity[s],
          message: `a ${s}`,
        })),
      );
    },
    /** Every fake gone, the markers cleared, the widget and the ghost text hidden. */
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
    /** One of Monaco's commands on the current window's editor, inside an engine call. */
    command: (id: string, payload?: unknown) => {
      const now = m();
      c.run(now, () => {
        now.editor.trigger("devhub", id, payload ?? null);
      });
    },
    /**
     * Accept the suggest widget's focused item as `acceptSelectedSuggestion`
     * does, but without its undo stops (`_insertSuggestion`'s flags), inside
     * an engine call: the way that keeps an insert one undo step.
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
    /** The suggest widget as drawn: shown, its rows' labels, the focused one, its look. */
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
         * The float's edge is its elevation: no line, the shadow. The line
         * drawn: a transparent border is its `--space-1` padding (`padMenu`),
         * no line.
         */
        edge: el
          ? getComputedStyle(el).borderTopColor === "rgba(0, 0, 0, 0)"
            ? "0px"
            : getComputedStyle(el).borderTopWidth
          : null,
        shadow: el ? getComputedStyle(el).boxShadow : null,
        selected: focused ? getComputedStyle(focused).backgroundColor : null,
        cursor: focused ? getComputedStyle(focused).cursor : null,
        /** The focused row's detail, when it is drawn. */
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
        /** A row's middle, for a click. */
        rowPoint: (() => {
          const r = rows[1]?.getBoundingClientRect();
          return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
        })(),
      };
    },
    /** The ghost text drawn in the current window: its text, and how (italic, the tokens' colours at an opacity). */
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
    /** The squiggles drawn: each one's class and the colour in its image. */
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
    /** The colour of the span drawing `text` on line `n` of the current window. */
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
