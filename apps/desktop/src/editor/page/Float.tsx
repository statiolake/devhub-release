/**
 * A float (`docs/language-servers.md` "Floats"), drawn as VS Code draws a
 * hover (`docs/decisions/editor.md`): the UI font, a widget with a border
 * and a shadow, prose as the conversation view's Markdown, code coloured by
 * Monaco's tokenizers in the editor's font. It is anchored at a text cell
 * of a window and sits above it, or below where there is no room.
 *
 * It opens unfocused: the editor keeps the keys. Focused (`K` again) it has
 * them (it carries `FLOAT_INPUT`, which the page's listeners let through):
 * `j k <C-d> <C-u> <C-f> <C-b> gg G` scroll, `y` copies, `<Esc>` `q` close
 * (`floatParts.ts` `floatKey`), and any other key is the text's: the float
 * goes and the key is typed there. Closing on an edit or a move, and
 * following its text, are `pageFloat.ts`'s.
 *
 * `Markdown` is the conversation view's, so it asks for what a conversation
 * can do (`ConversationActions`); the Editor can do two of them, copy and
 * report a failure. A link or a context menu is not one: the link's open
 * is a failure the person sees, and a menu is dismissed. A word spelled as
 * a path (`lsp/info`, `src/main.rs`) is asked about as the conversation
 * asks (`PathLinks`), and a float's answer is always "no file": it stays
 * text.
 */

import { whileAsked } from "../../shell/useReading";
import { onResize } from "../../shell/onResize";
import type { FloatShown } from "./pageFloat";
import { isImeComposing } from "../../model/ime";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Markdown } from "../../shell/conversation/Markdown";
import { useKeptClear } from "../../shell/toasts/clearPlaces";
import "../../shell/conversation/conversation.css";
import { ConversationActionsProvider } from "../../shell/conversation/ConversationContext";
import {
  PathLinks,
  PathLinksProvider,
} from "../../shell/conversation/pathLinks";
import { BaseKeys } from "../../shell/surfaces/baseKeys";
import type { Key } from "../core/types";
import { monaco } from "../monaco/load";
import { readKey } from "../monaco/keys";
import { resolveLanguage } from "../monaco/languageConfig";
import { placedAt, type LayoutRect } from "../../model/geometry";
import {
  FLOAT_KEYS_START,
  FLOAT_MAX_HEIGHT,
  FLOAT_MAX_WIDTH,
  floatKey,
  floatText,
  placeFloat,
  sections,
  type FloatKeyState,
  scrollBody,
} from "./floatParts";
import { markdownActions } from "./markdownActions";
import { barsOf } from "../../shell/scrollRoom";

/** The class the focused float carries: the page's listeners let its events through. */
export const FLOAT_INPUT = "devhub-editor-float-input";

/** What a float asks of the page. */
export interface FloatPorts {
  readonly writeClipboard: (text: string) => Promise<void>;
  /** A failure the person should see (the page's root handler). */
  readonly reportFailure: (error: unknown) => void;
}

/** Code, coloured by Monaco's tokenizers for `language` (a name or alias). */
function Code({
  language,
  text,
  ports,
}: {
  readonly language: string;
  readonly text: string;
  readonly ports: FloatPorts;
}): ReactNode {
  const [html, setHtml] = useState<string | undefined>(undefined);
  const { reportFailure } = ports;
  useEffect(() => {
    const id = resolveLanguage(language) ?? "plaintext";
    return whileAsked(
      monaco.editor.colorize(text, id, { tabSize: 4 }),
      setHtml,
      { say: reportFailure },
    );
  }, [language, text, reportFailure]);
  // Until it is coloured the text is there, plain.
  return html === undefined ? (
    <pre className="mac-float-code devhub-editor-float-code" data-plain="">
      {text}
    </pre>
  ) : (
    // Monaco's own output: the text escaped, and spans of its token classes.
    <pre
      className="mac-float-code devhub-editor-float-code"
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export function Float({
  parts,
  anchor,
  area,
  prefer,
  focused,
  ports,
  onFocus,
  onClose,
  onPass,
}: Omit<FloatShown, "top"> & {
  /** The windows' area: it stays inside. */
  readonly area: LayoutRect;
  readonly ports: FloatPorts;
  readonly onFocus: () => void;
  readonly onClose: () => void;
  /** Keys that are the text's (`PageFloat.pass`). */
  readonly onPass: (keys: readonly Key[]) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<
    | {
        readonly width: number;
        readonly height: number;
        /** What a scrollbar takes of the width. */
        readonly bar: number;
      }
    | undefined
  >(undefined);
  const keys = useRef<FloatKeyState>(FLOAT_KEYS_START);
  const layout = useMemo(() => new BaseKeys(), []);
  const actions = useMemo(() => markdownActions(ports, "フロート"), [ports]);
  // A path in a float links nothing (see the top).
  const links = useMemo(
    () =>
      new PathLinks(
        (_cwd, paths) => Promise.resolve(paths.map(() => null)),
        ports.reportFailure,
      ),
    [ports],
  );

  // Its natural size: as wide as its content up to the limit, as tall as
  // its content up to the limit. It grows as its Markdown is drawn, code is
  // coloured and images load, so it is measured again whenever the content
  // changes size.
  useLayoutEffect(() => {
    const inner = content.current;
    if (inner === null) return;
    const measure = () => {
      // The float's own 1px border is outside the content on every side, so
      // each size is the content's and two more. Short by those two on the
      // height, the box scrolls by two pixels, its scrollbar takes width from
      // the text, and a horizontal one follows: a hover cut off by both.
      //
      // And the width a scrollbar takes (a classic one, as on Linux and
      // Windows, is inside the box and narrows the room the content has): a
      // box sized to its content alone leaves the content a scrollbar's width
      // too little, so it wraps narrower, so the next measure makes the box
      // narrower again, and so on a few pixels a frame until the text breaks
      // at every character and the box scrolls through thousands of pixels.
      //
      // The content's size is its layout size, fractional, rounded up: not
      // `scrollWidth`, which is rounded to the nearest pixel, so a content
      // 81.02px wide got a box of 81 and `var i int` wrapped to `var i in`
      // and `t`.
      const box = el.current;
      const bar = box === null ? 0 : barsOf(box).x;
      const drawn = inner.getBoundingClientRect();
      const width = Math.min(
        FLOAT_MAX_WIDTH,
        Math.ceil(Math.max(drawn.width, inner.scrollWidth)) + bar,
      );
      const height = Math.min(
        FLOAT_MAX_HEIGHT,
        Math.ceil(Math.max(drawn.height, inner.scrollHeight)),
      );
      setSize((was) =>
        was?.width === width && was.height === height && was.bar === bar
          ? was
          : { width, height, bar },
      );
    };
    measure();
    // And whenever a scrollbar comes into the box or leaves it.
    return onResize(
      el.current === null ? [inner] : [inner, el.current],
      measure,
    );
  }, [parts]);

  useEffect(() => {
    if (focused) el.current?.focus();
  }, [focused]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const native = event.nativeEvent;
    if (isImeComposing(native)) return;
    event.preventDefault();
    const read = readKey(native, false, layout);
    if (read.kind !== "key") return;
    layout.learn(native);
    const result = floatKey(keys.current, read.key);
    keys.current = result.state;
    const { action } = result;
    const body = el.current;
    if (action.kind === "close") onClose();
    else if (action.kind === "pass") onPass(action.keys);
    else if (action.kind === "copy") {
      ports.writeClipboard(floatText(parts)).catch(ports.reportFailure);
    } else if (action.kind === "scroll" && body !== null) {
      scrollBody(body, action);
    }
  };

  const placed =
    size === undefined ? undefined : placeFloat(anchor, size, area, prefer);
  const rect: LayoutRect | undefined = placed;
  useKeptClear(el, rect === undefined ? undefined : JSON.stringify(rect));
  return (
    <div
      ref={el}
      className={`mac-float devhub-editor-float ${FLOAT_INPUT}`}
      role="tooltip"
      aria-label="ホバー"
      tabIndex={-1}
      data-focused={focused ? "" : undefined}
      data-side={placed?.side}
      style={
        rect === undefined
          ? { left: 0, top: 0, width: FLOAT_MAX_WIDTH, visibility: "hidden" }
          : placedAt(rect)
      }
      onKeyDown={onKeyDown}
      // The pointer takes the keys to it, as a click in a hover does in VS Code.
      onMouseDown={onFocus}
    >
      <div
        ref={content}
        className="devhub-editor-float-content"
        // The room it may take, never the box it was last given: a content
        // held to its box could wrap narrower, and never grow again.
        style={{
          maxWidth: Math.min(FLOAT_MAX_WIDTH, area.width) - (size?.bar ?? 0),
        }}
      >
        <ConversationActionsProvider value={actions}>
          <PathLinksProvider value={links}>
            {sections(parts).map((section, i) => (
              <div key={i} className="mac-float-section">
                {section.map((part, j) =>
                  part.kind === "markdown" ? (
                    <Markdown
                      key={j}
                      source={part.text}
                      streaming={false}
                      until="wait"
                    />
                  ) : (
                    <Code
                      key={j}
                      language={part.language}
                      text={part.text}
                      ports={ports}
                    />
                  ),
                )}
              </div>
            ))}
          </PathLinksProvider>
        </ConversationActionsProvider>
      </div>
    </div>
  );
}
