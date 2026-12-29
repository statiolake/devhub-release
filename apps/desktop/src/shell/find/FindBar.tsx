/**
 * The one find bar (`docs/keybindings.md`, "Find in a page"): a small bar at
 * the top right of what it searches, like VS Code's find widget. A
 * conversation, a terminal, a browser tab's page and a Markdown preview
 * mount it over the search of their own text (`FindEngine`), and nothing
 * else about it differs.
 *
 * It never hides the match it goes to: one that would be under it, which no
 * scrolling can always help (the top of a history, a full-screen program),
 * has the bar just beneath it instead (`clearOf`), until the next one is
 * somewhere else.
 *
 * It opens with the words last searched for, selected (`lastSearch.ts`).
 * They are searched once the person asks for them (a step, a switch, the
 * field changed): until then the page stays where it is read.
 *
 * The count is what is found so far, and grows while the search runs on
 * (`…`). Keys, from the field: Return and Shift+Return go to the next and
 * the previous match, and Esc closes the bar and gives the keyboard back to
 * where it was, the page staying at the match (F3 is the field's too where
 * main leaves it: the Editor's keys). The keys that open it and
 * step from anywhere in the page are the table's (`find_in_page`,
 * `find_in_page_next`, `find_in_page_previous`), heard by `useFind`.
 */

import { grouped } from "../../model/amounts";
import { leavesBy } from "../components/shell/leavesBy";
import { ownBox } from "../cssZoom";
import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  NOTHING_FOUND,
  type FindOptions,
  type FindStatus,
} from "../../model/find";
import { displayKeys, withKeys } from "../../model/keyNotation";
import { isImeComposing } from "../../model/ime";
import { ArrowDownIcon, ArrowUpIcon, CloseIcon } from "../conversation/icons";
import { useKeysHere } from "../model/keysByLine";
import type { FindEngine, StartFind } from "./engine";
import { lastSearch, searchedFor } from "./lastSearch";
import "./find.css";
import { named } from "../components/named";

const WHOLE_WORD = "単語単位で検索";

export interface FindBarHandle {
  /** Put the keyboard in the field, its words selected. */
  focus(): void;
  /** Go to the next match (1) or the previous (-1), around the ends. */
  step(delta: 1 | -1): void;
}

/**
 * Which match is current of how many: `3 / 2,596,112`, with `…` after it
 * while the count still grows.
 */
export function countText(query: string, status: FindStatus): string {
  if (query === "") return "";
  if (status.total === 0) return status.complete ? "一致なし" : "検索中…";
  const which =
    status.current === undefined ? "–" : grouped(status.current + 1);
  return `${which} / ${grouped(status.total)}${status.complete ? "" : "…"}`;
}

/**
 * How far down the bar goes to leave the match `at` seen: not at all, unless it
 * would be under the bar where that belongs; else to just beneath it. A
 * page with no room there keeps the bar in its place.
 */
function clearOf(bar: HTMLElement, at: DOMRect): number {
  const page = bar.offsetParent;
  if (page === null) return 0;
  // Where the bar belongs, whatever moves it now.
  const within = ownBox(page);
  const match = ownBox(bar, at);
  const left = within.left + bar.offsetLeft;
  const top = within.top + bar.offsetTop;
  const covered =
    match.bottom > top &&
    match.top < top + bar.offsetHeight &&
    match.right > left &&
    match.left < left + bar.offsetWidth;
  if (!covered) return 0;
  const gap = Number.parseFloat(getComputedStyle(bar).paddingTop) || 0;
  const down = match.bottom + gap - top;
  return top + down + bar.offsetHeight <= within.bottom ? down : 0;
}

export const FindBar = forwardRef<
  FindBarHandle,
  {
    /** The search of the page's text; run once what it searches is drawn. */
    readonly start: StartFind;
    /**
     * A key for what is searched (another one is another search), and what
     * the bar says it searches.
     */
    readonly scope: { readonly key: string; readonly name: string };
    /** Changes whenever what is searched may have been drawn again. */
    readonly revision?: unknown;
    /** Why whole words cannot be asked for here, when they cannot. */
    readonly noWord?: string;
    readonly onClose: () => void;
  }
>(function FindBar({ start, scope, revision, noWord, onClose }, handle) {
  const field = useRef<HTMLInputElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [down, setDown] = useState(0);
  const [{ query, caseSensitive, word }, setSearch] = useState(lastSearch);
  /** The person has asked for them since the bar opened. */
  const [asked, setAsked] = useState(false);
  const searched = asked ? query : "";
  const [engine, setEngine] = useState<FindEngine | undefined>();
  const [status, setStatus] = useState<FindStatus>(NOTHING_FOUND);

  /** The next or the previous match; of words not searched yet, the first. */
  const step = (delta: 1 | -1) => {
    if (asked) engine?.step(delta);
    else setAsked(true);
  };

  useImperativeHandle(handle, () => ({
    focus: () => {
      field.current?.focus();
      field.current?.select();
    },
    step,
  }));

  useEffect(() => {
    searchedFor({ query, caseSensitive, word });
  }, [query, caseSensitive, word]);

  // One search per thing searched: another scope is another search.
  useLayoutEffect(() => {
    const created = start({
      changed: () => {
        if (created !== undefined) setStatus(created.status());
      },
      shown: (at) => {
        if (bar.current !== null) setDown(clearOf(bar.current, at));
      },
    });
    if (created === undefined) return;
    setEngine(created);
    return () => {
      created.dispose();
      setEngine(undefined);
      setStatus(NOTHING_FOUND);
      setDown(0);
    };
  }, [start, scope.key]);

  useLayoutEffect(() => {
    engine?.setQuery(searched, { caseSensitive, word });
  }, [engine, searched, caseSensitive, word]);

  // What React drew since is taken in before the page paints it.
  useLayoutEffect(() => {
    engine?.refresh?.();
  }, [engine, revision]);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (isImeComposing(event.nativeEvent)) return;
    if (
      event.key === "F3" ||
      (event.key === "Enter" && event.target === field.current)
    ) {
      event.preventDefault();
      step(event.shiftKey ? -1 : 1);
    } else if (leavesBy(event)) {
      onClose();
    }
  };
  const none = asked ? status.total === 0 : query === "";
  /** A step's name, with the bar's own keys for it (`onKeyDown`) and those bound to it. */
  const bound = useKeysHere();
  const keyed = (name: string, own: readonly string[], command: string) =>
    withKeys(
      name,
      [
        ...new Set(
          [...own, ...(bound?.[command] ?? [])].map((k) => displayKeys(k)),
        ),
      ].join(" · "),
    );
  const toggle = (option: keyof FindOptions) => () => {
    setAsked(true);
    setSearch((was) => ({ ...was, [option]: !was[option] }));
  };
  return (
    <div
      ref={bar}
      className="find-bar mac-float"
      style={{ translate: `0 ${String(down)}px` }}
      role="search"
      aria-label="ページ内を検索"
      onKeyDown={onKeyDown}
      onMouseDown={(event) => {
        // A press on a switch or an arrow leaves the keys in the field.
        if (event.target !== field.current) event.preventDefault();
      }}
    >
      <div className="find-bar-row">
        <input
          ref={field}
          type="text"
          className="mac-field find-bar-field"
          aria-label="検索"
          placeholder="検索"
          spellCheck={false}
          value={query}
          onChange={(event) => {
            const { value } = event.target;
            setAsked(true);
            setSearch((was) => ({ ...was, query: value }));
          }}
        />
        <span
          className="find-bar-count"
          data-none={(searched !== "" && none && status.complete) || undefined}
          aria-live="polite"
        >
          {countText(searched, status)}
        </span>
        <button
          type="button"
          className="mac-icon-button find-bar-switch"
          data-size="small"
          {...named("大文字と小文字を区別")}
          aria-pressed={caseSensitive}
          onClick={toggle("caseSensitive")}
        >
          Aa
        </button>
        <button
          type="button"
          className="mac-icon-button find-bar-switch"
          data-size="small"
          aria-label={WHOLE_WORD}
          title={noWord ?? WHOLE_WORD}
          aria-pressed={word && noWord === undefined}
          disabled={noWord !== undefined}
          onClick={toggle("word")}
        >
          <span className="find-bar-word">ab</span>
        </button>
        <button
          type="button"
          className="mac-icon-button"
          data-size="small"
          aria-label="前の一致"
          title={keyed("前の一致", ["⇧↩", "⇧F3"], "find_in_page_previous")}
          disabled={none}
          onClick={() => step(-1)}
        >
          <ArrowUpIcon />
        </button>
        <button
          type="button"
          className="mac-icon-button"
          data-size="small"
          aria-label="次の一致"
          title={keyed("次の一致", ["↩", "F3"], "find_in_page_next")}
          disabled={none}
          onClick={() => step(1)}
        >
          <ArrowDownIcon />
        </button>
        <button
          type="button"
          className="mac-icon-button"
          data-size="small"
          aria-label="閉じる"
          title={`閉じる（${displayKeys("⎋")}）`}
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      <div className="find-bar-scope">{scope.name}</div>
    </div>
  );
});
