/**
 * What a `codeView` and a `diffView` share (`docs/extensions.md`
 * "Code in a page"): the Editor's Monaco (`monaco/load.ts`) read-only with
 * its theme and font (`monaco/theme.ts`), the mark column (Monaco's glyph
 * margin, before the numbers), and the view zones that hold a diff's
 * threads and composer in the UI font. Loaded with the views, so a right
 * area loads Monaco only once it draws one.
 *
 * Monaco never takes a key here: the page's listener has them (the Editor
 * page's capture listener, the page host's `PageHostPage`), and a zone's
 * composer is a `PAGE_INPUT` those listeners leave alone. A mouse drag
 * selects in Monaco, and the Editor's copy copies that selection's text: the numbers
 * are the gutter's, never the text's.
 *
 * The keys of a view are its engine's in read-only view mode (
 * `viewKeys.ts`); its `/` and `?` line is `ViewLine` here, under the view.
 */

import { isLaidOut, keysBack } from "../../../shell/window/focusAt";
import { ownBox } from "../../../shell/cssZoom";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type {
  Action,
  Composer,
  Thread,
  ViewMark,
} from "../../../../../../packages/extension-api/devhub";
import type { EditorThemeWire } from "../../../ipc/editor";
import { readKey } from "../../monaco/keys";
import { usePageNotices } from "../../../shell/pageNotices/registry";
import { monaco } from "../../monaco/load";
import { readingOptions } from "../../monaco/options";
import { subscribeEditorTheme, wornEditorTheme } from "../../monaco/theme";
import { PageButton } from "./PageButton";
import { MarkdownView } from "./Display";
import { submitsField } from "../personKeymap";
import { PAGE_INPUT } from "./List";
import { TONES } from "./tone";
import { windowBlurred } from "./windowBlurred";
import type { ExtensionPage } from "./surface";
import { ViewKeys } from "./viewKeys";
import { layoutOnResize } from "../layoutOnResize";
import type { MergedLine } from "../../../model/lineDiff";
import { CommandLine } from "../CommandLine";
import { isSearchLine } from "../../core/cmdline";

/** The Editor's theme as this page wears it; none until main's first word. */
export function useEditorTheme(): EditorThemeWire | undefined {
  return useSyncExternalStore(subscribeEditorTheme, wornEditorTheme);
}

/** A drawn view's keys, once made (`setKeys`): the page's act on it while it is `focused`. */
export function useActingKeys(focused: boolean) {
  const [keys, setKeys] = useState<ViewKeys>();
  useEffect(() => {
    keys?.setKeys(focused);
  }, [keys, focused]);
  return [keys, setKeys] as const;
}

let models = 0;

/** A model of a view's own (`devhub-view:`), never a buffer's or a file's. */
export function viewModel(
  text: string,
  language: string,
): monaco.editor.ITextModel {
  models += 1;
  return monaco.editor.createModel(
    text,
    language,
    monaco.Uri.from({ scheme: "devhub-view", path: `/${String(models)}` }),
  );
}

/** Set a model's text when it changed: a part draws its whole tree again often. */
function setText(model: monaco.editor.ITextModel, text: string): void {
  if (model.getValue() !== text) model.setValue(text);
}

/** The options of a view's editor: the Editor's, read-only, with no folding. */
export function viewOptions(
  theme: EditorThemeWire,
  lineNumbers: monaco.editor.LineNumbersType,
  marks: boolean,
): monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions {
  return {
    ...readingOptions(theme.font),
    readOnlyMessage: { value: "" },
    folding: false,
    lineNumbers,
    glyphMargin: marks,
    lineDecorationsWidth: 6,
  };
}

// ---- the mark column ----------------------------------------------------------------

/** `line` where `model` has it, for a mark. */
export function lineIn(
  model: monaco.editor.ITextModel | null,
  line: number,
): number | undefined {
  return model !== null && line >= 1 && line <= model.getLineCount()
    ? line
    : undefined;
}

/** Each mark's look (glyph and tone) is a class of its own in one style element. */
const markClasses = new Map<string, string>();

/** A CSS string of any text: each character by its code point. */
function cssString(text: string): string {
  return `"${[...text].map((c) => `\\${(c.codePointAt(0) ?? 0).toString(16)} `).join("")}"`;
}

export function markClass(doc: Document, mark: ViewMark): string {
  const key = `${mark.tone ?? ""}\u0000${mark.glyph}`;
  const known = markClasses.get(key);
  if (known !== undefined && doc.getElementById("devhub-view-marks")) {
    return known;
  }
  let style = doc.getElementById("devhub-view-marks");
  if (style === null) {
    style = doc.createElement("style");
    style.id = "devhub-view-marks";
    doc.head.append(style);
    markClasses.clear();
  }
  const name = `devhub-view-mark-${String(markClasses.size)}`;
  markClasses.set(key, name);
  style.append(
    `.${name}::before { content: ${cssString(mark.glyph)}; color: ${
      TONES[mark.tone ?? "hint"].color
    }; }\n`,
  );
  return name;
}

/** The mark decorations of `marks`, at the view lines `at` gives (none: not shown). */
function markDecorations(
  doc: Document,
  marks: readonly ViewMark[],
  at: (mark: ViewMark) => number | undefined,
): monaco.editor.IModelDeltaDecoration[] {
  return marks.flatMap((mark) => {
    const line = at(mark);
    if (line === undefined) return [];
    return [
      {
        range: new monaco.Range(line, 1, line, 1),
        options: {
          glyphMarginClassName: `devhub-view-mark ${markClass(doc, mark)}`,
        },
      },
    ];
  });
}

/**
 * What a part gives a view, drawn in `editor`: `text` in `language`, and in
 * `decorations` its marks at the lines `at` gives, over `grounds`.
 */
export function drawPart(
  editor: monaco.editor.ICodeEditor,
  model: monaco.editor.ITextModel,
  decorations: monaco.editor.IEditorDecorationsCollection,
  {
    text,
    language = "plaintext",
    marks,
    at,
    grounds = [],
  }: {
    readonly text: string;
    readonly language: string | undefined;
    readonly marks: readonly ViewMark[];
    readonly at: (mark: ViewMark) => number | undefined;
    readonly grounds?: readonly monaco.editor.IModelDeltaDecoration[];
  },
): void {
  setText(model, text);
  monaco.editor.setModelLanguage(model, language);
  decorations.set([
    ...grounds,
    ...markDecorations(
      editor.getDomNode()?.ownerDocument ?? document,
      marks,
      at,
    ),
  ]);
}

/** A mark's `hover` as the editor's tooltip while the pointer is on its glyph. */
export function hoverMarks(
  editor: monaco.editor.ICodeEditor,
  marks: () => readonly ViewMark[],
  at: (mark: ViewMark) => number | undefined,
): monaco.IDisposable {
  return editor.onMouseMove((event) => {
    const node = editor.getDomNode();
    if (node === null) return;
    const line = event.target.position?.lineNumber;
    const mark =
      event.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN
        ? marks().find((one) => at(one) === line && one.hover !== undefined)
        : undefined;
    node.title = mark?.hover ?? "";
  });
}

/** The editor's selected text (the Editor's copy), the model's alone. */
export function selected(editor: monaco.editor.ICodeEditor): string {
  const model = editor.getModel();
  const selection = editor.getSelection();
  if (model === null || selection === null || selection.isEmpty()) return "";
  return model.getValueInRange(selection, monaco.editor.EndOfLinePreference.LF);
}

// ---- view zones: threads and the composer --------------------------------------------

export interface ZoneSpec {
  readonly key: string;
  /** The view line it stands under. */
  readonly after: number;
  readonly content: ReactNode;
}

interface Placed {
  readonly id: string;
  readonly dom: HTMLDivElement;
  readonly zone: monaco.editor.IViewZone;
  readonly observer: ResizeObserver;
  readonly after: number;
}

/**
 * The zones of one editor, each a React portal: a zone is as tall as what
 * is drawn in it (a `ResizeObserver` lays it out again). Monaco leaves a
 * press in a zone alone (no `suppressMouseDown`), so its buttons and its
 * composer take the mouse.
 */
export function Zones({
  editor,
  text,
  zones,
}: {
  readonly editor: monaco.editor.ICodeEditor | undefined;
  /** The model's text (or what it is made from): a new one places every zone again. */
  readonly text: unknown;
  readonly zones: readonly ZoneSpec[];
}) {
  const placed = useRef(new Map<string, Placed>());
  const [, drawn] = useState(0);
  // Each text a generation: a new text replaces the model's lines, and a
  // zone kept across it would stay where the old lines put it.
  const texts = useRef<{ text: unknown; generation: number }>({
    text,
    generation: 0,
  });
  if (texts.current.text !== text) {
    texts.current = { text, generation: texts.current.generation + 1 };
  }
  const generation = String(texts.current.generation);
  const wanted = zones.map(
    (zone) => `${zone.key}@${String(zone.after)}#${generation}`,
  );
  const key = wanted.join("\n");
  useEffect(() => {
    if (editor === undefined) return;
    const map = placed.current;
    const keep = new Set(wanted);
    editor.changeViewZones((accessor) => {
      for (const [at, one] of [...map]) {
        if (keep.has(at)) continue;
        one.observer.disconnect();
        accessor.removeZone(one.id);
        map.delete(at);
      }
      for (const zone of zones) {
        const at = `${zone.key}@${String(zone.after)}#${generation}`;
        if (map.has(at)) continue;
        const dom = editor.getDomNode()!.ownerDocument.createElement("div");
        dom.className = "devhub-view-zone";
        const spec: monaco.editor.IViewZone = {
          afterLineNumber: zone.after,
          heightInPx: 40,
          domNode: dom,
        };
        const id = accessor.addZone(spec);
        // Laid out on the next frame, not in the observer's callback: a
        // layout there resizes what is observed in the same pass (the
        // "ResizeObserver loop" error).
        const observer = new ResizeObserver(() => {
          requestAnimationFrame(() => {
            const inner = dom.firstElementChild;
            if (!(inner instanceof HTMLElement)) return;
            const height = Math.ceil(ownBox(inner).height);
            if (height === spec.heightInPx || height === 0) return;
            spec.heightInPx = height;
            editor.changeViewZones((again) => {
              again.layoutZone(id);
            });
          });
        });
        map.set(at, { id, dom, zone: spec, observer, after: zone.after });
      }
    });
    drawn((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names the zones
  }, [editor, key]);
  useEffect(
    () => () => {
      const map = placed.current;
      for (const one of map.values()) one.observer.disconnect();
      if (editor !== undefined) {
        editor.changeViewZones((accessor) => {
          for (const one of map.values()) accessor.removeZone(one.id);
        });
      }
      map.clear();
    },
    [editor],
  );
  return (
    <>
      {zones.map((zone) => {
        const one = placed.current.get(
          `${zone.key}@${String(zone.after)}#${generation}`,
        );
        if (one === undefined) return null;
        return createPortal(
          <ZoneContent observer={one.observer}>{zone.content}</ZoneContent>,
          one.dom,
          zone.key,
        );
      })}
    </>
  );
}

function ZoneContent({
  observer,
  children,
}: {
  readonly observer: ResizeObserver;
  readonly children: ReactNode;
}) {
  const inner = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const element = inner.current;
    if (element === null) return;
    observer.observe(element);
    return () => {
      observer.unobserve(element);
    };
  }, [observer]);
  return (
    <div ref={inner} className="devhub-view-zone-content">
      {children}
    </div>
  );
}

function ActionButton({
  action,
  primary,
  onPress,
}: {
  readonly action: Action;
  /** The way on: a composer's submit. */
  readonly primary?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <PageButton
      action={action}
      data-kind={primary === true ? "primary" : undefined}
      onClick={onPress}
    />
  );
}

/** A thread: its comments in the UI font, its actions as buttons (their keys are the view mode's). */
export function ThreadView({
  page,
  node,
  thread,
}: {
  readonly page: ExtensionPage;
  readonly node: string;
  readonly thread: Thread;
}) {
  return (
    <div className="devhub-view-thread" data-thread={thread.id}>
      {thread.comments.map((comment, index) => (
        <div key={index} className="devhub-view-comment">
          <div className="devhub-view-comment-head">
            <span className="devhub-view-author">{comment.author}</span>
            {comment.time === undefined ? null : (
              <span className="devhub-view-time">{comment.time}</span>
            )}
          </div>
          <MarkdownView node={{ type: "markdown", text: comment.markdown }} />
        </div>
      ))}
      {(thread.actions ?? []).length === 0 ? null : (
        <div className="devhub-view-actions">
          {(thread.actions ?? []).map((action) => (
            <ActionButton
              key={action.name}
              action={action}
              onPress={() => {
                page.act(action.name, { node, row: thread.id });
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Where a view finds its composer's field. `pending`: it is to have the keys
 * once it exists; `reveal`: scroll its zone into sight (Monaco draws only
 * the zones in sight).
 */
export interface ComposerField {
  current: HTMLTextAreaElement | null;
  pending: boolean;
  reveal: () => void;
}

/** Scroll `editor` so the zone under view line `after` is in sight. */
export function revealZone(
  editor: monaco.editor.ICodeEditor,
  after: number,
): void {
  const top = editor.getBottomForLineNumber(after);
  const height = editor.getLayoutInfo().height;
  const scroll = editor.getScrollTop();
  if (top < scroll || top > scroll + height * 0.6) {
    editor.setScrollTop(Math.max(0, top - height / 3));
  }
}

/**
 * The comment being written, its text the page's (`ExtensionPage.writeComment`):
 * told as a form field's is, by whatever the person does next. The `field`
 * place's `field:submit` (`model/pagePlaces.ts`:
 * `<D-CR>` on the Mac, `<C-CR>` on Windows and Linux) and the submit's key
 * submit; the cancel's key cancels.
 */
export function ComposerView({
  page,
  region,
  composer,
  focusRef,
}: {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly composer: Composer;
  /** Where the view finds the field, to give it the keys. */
  readonly focusRef: ComposerField;
}) {
  const draft = useSyncExternalStore(
    (listener) => page.subscribe(listener),
    () => page.state.composers.get(region)?.draft.text ?? composer.value,
  );
  const field = useRef<HTMLTextAreaElement | null>(null);
  const latest = useRef(composer);
  latest.current = composer;

  // Keys by a native listener: Monaco's own, on the editor's element, never
  // hear the field's.
  useEffect(() => {
    const element = field.current;
    if (element === null) return;
    const onKey = (event: KeyboardEvent) => {
      event.stopPropagation();
      const read = readKey(event, false);
      if (read.kind !== "key") return;
      const now = latest.current;
      const submit =
        submitsField(event) ||
        (now.submit.key !== undefined && read.key === now.submit.key);
      if (submit) {
        event.preventDefault();
        // Held down, it is one submit: a comment is posted once.
        if (!event.repeat) page.endComment(region, "submit");
      } else if (now.cancel.key !== undefined && read.key === now.cancel.key) {
        event.preventDefault();
        page.endComment(region, "cancel");
      } else if (read.key === "<Esc>") {
        event.preventDefault();
        leave(element);
      }
    };
    element.addEventListener("keydown", onKey);
    return () => {
      element.removeEventListener("keydown", onKey);
    };
  }, [page, region]);

  return (
    <div className="devhub-view-composer" data-composer={composer.id}>
      <textarea
        ref={(element) => {
          field.current = element;
          focusRef.current = element;
          if (element !== null && focusRef.pending) {
            focusRef.pending = false;
            focusRef.reveal();
            focusWhenPlaced(element);
          }
        }}
        className={`mac-field devhub-view-composer-input ${PAGE_INPUT}`}
        data-size="panel"
        value={draft}
        placeholder={composer.placeholder}
        aria-label={composer.placeholder ?? composer.submit.label}
        rows={3}
        onChange={(event) => {
          page.writeComment(region, event.target.value);
        }}
        onBlur={(event) => {
          page.fieldBlurred(windowBlurred(event.currentTarget));
        }}
      />
      <div className="devhub-view-actions">
        <ActionButton
          action={composer.submit}
          primary
          onPress={() => {
            page.endComment(region, "submit");
          }}
        />
        <ActionButton
          action={composer.cancel}
          onPress={() => {
            page.endComment(region, "cancel");
          }}
        />
      </div>
    </div>
  );
}

/**
 * Give a zone's field the keys once Monaco draws the zone (on its next
 * frame, and only in sight): a detached or hidden element takes no focus.
 */
export function focusWhenPlaced(element: HTMLElement, tries = 40): void {
  if (isLaidOut(element)) {
    element.focus();
  } else if (tries > 0) {
    setTimeout(() => {
      focusWhenPlaced(element, tries - 1);
    }, 25);
  }
}

/** Out of the composer: the keys go back to the page (the area's element with them). */
function leave(element: HTMLElement): void {
  element.blur();
  const back = element.parentElement?.closest<HTMLElement>(".page-host-page");
  back?.focus();
}

// ---- the view's search line and its refused actions ------------------------

function useViewKeys(keys: ViewKeys | undefined): number {
  return useSyncExternalStore(
    (listener) => keys?.subscribe(listener) ?? (() => undefined),
    () => keys?.version ?? 0,
  );
}

/**
 * The line `/` or `?` waits for: the one command line (`CommandLine.tsx`),
 * drawn where every line is (`lineLayer.ts`), run in this view's engine
 * (`ViewKeys.lineContext`). It is the Editor's `/` `?`: the same field and
 * keys, history, and what it finds shown as it is typed. Done or cancelled,
 * the page has the keys again. (What the engine says otherwise is a
 * notice: `ViewKeys`.)
 */
export function ViewLine({ keys }: { readonly keys: ViewKeys | undefined }) {
  useViewKeys(keys);
  const kind = keys?.line;
  // One context per line opened: the line keeps the one it was made with.
  // What had the keys when `/` was typed (the side area's page, the
  // Editor's own field) has them again when the line is left.
  const context = useMemo(() => {
    if (keys === undefined || !isSearchLine(kind)) return undefined;
    return keys.lineContext(kind, keysBack());
  }, [keys, kind]);
  if (keys === undefined) return null;
  if (context === undefined || !isSearchLine(kind)) return null;
  return (
    <CommandLine kind={kind} start="" note={keys.lineNote} context={context} />
  );
}

/**
 * The node's actions this view refuses (taken keys, unknown overrides),
 * said as the page's notice (`usePageNotices`), not bound.
 */
export function ViewRefused({
  region,
  keys,
}: {
  /** The view's region: what its notice is told apart by. */
  readonly region: string;
  readonly keys: ViewKeys | undefined;
}) {
  useViewKeys(keys);
  const refused = keys?.refused() ?? [];
  usePageNotices(
    `view:${region}`,
    refused.length === 0
      ? []
      : [
          {
            key: `view-refused:${region}`,
            level: "error",
            summary:
              "このビューのアクションに割り当てられていないキーがあります。",
            detail: refused.join("; "),
          },
        ],
  );
  return null;
}

/**
 * The one editor a view draws in: made once the theme is known, with its
 * marks' hover and its keys; what it shows is its view's to set.
 */
export function useOneEditor({
  page,
  region,
  focused,
  marks,
  lineNumbers,
  lineOf,
  merged,
  compose,
}: {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly focused: boolean;
  readonly marks: { readonly current: readonly ViewMark[] };
  readonly lineNumbers: monaco.editor.LineNumbersType;
  /** The line of the text a mark stands on. */
  readonly lineOf: (
    model: monaco.editor.ITextModel,
    mark: ViewMark,
  ) => number | undefined;
  readonly merged?: () => readonly MergedLine[];
  readonly compose?: () => void;
}) {
  const theme = useEditorTheme();
  const host = useRef<HTMLDivElement | null>(null);
  const [editor, setEditor] = useState<monaco.editor.IStandaloneCodeEditor>();
  const [keys, setKeys] = useActingKeys(focused);
  const decorations = useRef<
    monaco.editor.IEditorDecorationsCollection | undefined
  >(undefined);
  const ready = theme !== undefined;
  useEffect(() => {
    if (!ready || host.current === null) return;
    const model = viewModel("", "plaintext");
    const made = monaco.editor.create(host.current, {
      ...viewOptions(theme, lineNumbers, marks.current.length > 0),
      model,
    });
    const hover = hoverMarks(
      made,
      () => marks.current,
      (mark) => lineOf(model, mark),
    );
    const viewKeys = new ViewKeys({
      page,
      region,
      sides: [{ editor: made, ...(merged === undefined ? {} : { merged }) }],
      selectedText: () => selected(made),
      ...(compose === undefined ? {} : { compose }),
    });
    const unlayout = layoutOnResize(made, host.current);
    setEditor(made);
    setKeys(viewKeys);
    return () => {
      unlayout();
      viewKeys.dispose();
      setKeys(undefined);
      hover.dispose();
      made.dispose();
      model.dispose();
      decorations.current = undefined;
      setEditor(undefined);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one editor per drawn view
  }, [ready, page, region]);
  return { theme, host, editor, keys, decorations };
}
