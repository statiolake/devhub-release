/**
 * A browser pane's address: the page's own while nothing is typed, what is
 * typed until it is gone to, as browsers have it: the keyboard may leave and
 * come back, and Escape lets go of it. A page its tab goes to otherwise is let
 * have the field, unless the person is typing in it. What is no address is not let go of: it stays,
 * selected, with why under it. While one is typed, the pages DevHub already
 * holds that match are under it (`getKnownAddresses`), ranked as every list
 * is; none is highlighted until an arrow, so Return goes to what was typed.
 */

import { entersBy } from "../components/shell/entersBy";
import { whileAsked } from "../useReading";
import { leavesBy } from "../components/shell/leavesBy";
import type { BrowserTabId } from "../../model/browserTabId";
import { FieldError } from "../components/FieldError";
import type { ShownTab } from "../../model/browserStates";
import { isImeComposing } from "../../model/ime";
import { isBlankTab } from "../../model/browserAddress";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type { KnownAddressWire } from "../../ipc/pageHost";
import { notAnAddress, personUrl } from "../../model/browserAddress";
import { searchNames } from "../../model/fuzzy";
import { nameWithKeys } from "../../model/keybindings";
import { openPicker } from "../../model/picker";
import { OptionList, optionKey } from "../components/OptionList";
import { walks } from "../components/ListRow";
import { useKeysByLine } from "../model/keysByLine";
import { useFloatSlot } from "../window/floats";
import { usePageHost } from "./pageHostBridge";
import { commandLabel } from "../../model/commands";
import { pageName } from "../../model/browserStates";
import type { BrowserPaneProps } from "./BrowserPage";

/** What is typed in one tab's address and not gone to. */
interface Typed {
  readonly text: string;
  /** The page its tab showed then: another since is the tab's address. */
  readonly over: string;
  /** It was asked for, and is no address: why. */
  readonly refused?: string;
  /** The page highlighted of those offered, by its address. */
  readonly chosen?: string;
  /** The list was closed over this text. */
  readonly dismissed?: boolean;
}

/** How many pages are offered at once: the best of them. */
const OFFERED = 20;

const FROM_WORDS: Record<KnownAddressWire["from"], string> = {
  open: "開いているタブ",
  trail: "タブの履歴",
  closed: "最近閉じたタブ",
};

/** The pages known that match what is typed, the best first. */
function matching(known: readonly KnownAddressWire[], text: string) {
  if (text.trim() === "") return [];
  const items = known.map((page) => ({
    ...page,
    id: page.url,
    label: pageName(page),
    names: searchNames([page.title, page.url]),
  }));
  return openPicker(items, { query: text.trim() })
    .rows.slice(0, OFFERED)
    .map((row) => row.item);
}

export function Address({
  tab: shown,
  act,
  toPage,
  inFront,
  blankWithKeys,
  disabled,
  lead,
}: {
  readonly tab: ShownTab;
  readonly act: BrowserPaneProps["act"];
  readonly toPage: () => void;
  /** Its tab is the browser's in front: `Cmd+L` is its. */
  readonly inFront: boolean;
  /** Its tab is blank and its pane has the keys: they go to the address. */
  readonly blankWithKeys: boolean;
  readonly disabled: boolean;
  /** What stands before the address: the tab's container. */
  readonly lead: ReactNode;
}) {
  const { bridge } = usePageHost();
  const keys = useKeysByLine();
  const noteId = useId();
  const listId = useId();
  // The address typed and not yet gone, and the tab whose address was
  // given until its page answers: each its tab's. The toolbar is its
  // pane's and stays across a switch; what was typed for one tab is not
  // another's.
  const tab = shown.id;
  const [kept, setKept] = useState<ReadonlyMap<number | undefined, Typed>>(
    new Map(),
  );
  const typed = kept.get(tab);
  const setTyped = useCallback(
    (next: Omit<Typed, "over"> | undefined) => {
      setKept((now) => {
        const then = new Map(now);
        if (next === undefined) then.delete(tab);
        else then.set(tab, { ...next, over: shown.url });
        return then;
      });
    },
    [shown.url, tab],
  );
  const address = useRef<HTMLInputElement>(null);
  const over = typed?.over;
  useLayoutEffect(() => {
    if (
      over !== undefined &&
      over !== shown.url &&
      document.activeElement !== address.current
    )
      setTyped(undefined);
  }, [over, setTyped, shown.url]);
  const [box, setBox] = useState<HTMLLabelElement | null>(null);
  const toAddress = useCallback(() => {
    address.current?.focus();
    address.current?.select();
  }, []);
  useEffect(
    () =>
      bridge.onFocusAddress(() => {
        if (inFront) toAddress();
      }),
    [bridge, inFront, toAddress],
  );
  useEffect(() => {
    if (blankWithKeys) toAddress();
  }, [blankWithKeys, toAddress]);
  // A blank tab's keys are its address's, until an address is given: the
  // page is on its way, and the keys are its.
  const [askedFor, setAskedFor] = useState<
    { readonly tab: BrowserTabId | undefined; readonly url: string } | undefined
  >(undefined);
  const asked = askedFor !== undefined && askedFor.tab === tab;
  useEffect(() => {
    setAskedFor(undefined);
  }, [shown.url]);
  useEffect(() => {
    if (!shown.loading) setAskedFor(undefined);
  }, [shown.loading]);
  const blank = isBlankTab(shown.url);
  const go = useCallback(
    (text: string) => {
      if (personUrl(text) === undefined) {
        setTyped({ text, refused: notAnAddress(text) });
        address.current?.select();
        return;
      }
      act({ kind: "navigate", url: text });
      setTyped(undefined);
      setAskedFor({ tab, url: text });
      toPage();
    },
    [act, setTyped, tab, toPage],
  );
  // Asked for as typing starts: what is known then is what is offered.
  const [known, setKnown] = useState<{
    readonly tab: BrowserTabId | undefined;
    readonly pages: readonly KnownAddressWire[];
  }>();
  const typing = typed !== undefined && typed.dismissed !== true;
  useEffect(() => {
    if (!typing) return;
    return whileAsked(bridge.getKnownAddresses(tab), (pages) => {
      setKnown({ tab, pages });
    });
  }, [bridge, tab, typing]);
  const refused = typed?.refused;
  const text = typed?.text;
  const offers =
    typed !== undefined && refused === undefined && typed.dismissed !== true;
  const offered = useMemo(
    () =>
      offers && known?.tab === tab
        ? matching(known?.pages ?? [], text ?? "")
        : [],
    [known, offers, tab, text],
  );
  const highlighted = offered.findIndex((page) => page.url === typed?.chosen);
  const floats = useFloatSlot(
    refused === undefined && offered.length === 0 ? null : box,
  );
  return (
    <label
      ref={setBox}
      className="mac-field mac-field-box browser-address"
      data-incognito={lead === null ? undefined : ""}
      // Its key is told here, as a button's is: never on its face.
      title={nameWithKeys(
        commandLabel("browser_focus_address"),
        ["browser_focus_address"],
        keys,
      )}
    >
      {lead}
      <span className="mac-sr-only">
        {commandLabel("browser_focus_address")}
      </span>
      <input
        ref={address}
        // A blank tab: the keys placed on its pane are the address's
        // (`window/keyboard.ts`).
        data-focus-home={blank && !asked ? "" : undefined}
        // While the page asked for is on its way, it is the address; a
        // blank tab has none.
        value={
          typed?.text ??
          (asked && shown.loading ? askedFor.url : blank ? "" : shown.url)
        }
        disabled={disabled}
        spellCheck={false}
        aria-invalid={refused === undefined ? undefined : true}
        aria-describedby={refused === undefined ? undefined : noteId}
        {...walks(offered.length > 0 ? listId : undefined, highlighted)}
        aria-expanded={offered.length > 0}
        onChange={(event) => setTyped({ text: event.target.value })}
        onBlur={() => {
          // Only what is under it goes: read as it is now, since going to an
          // address and Escape let go of it before the keyboard leaves.
          setKept((now) => {
            const mine = now.get(tab);
            return mine === undefined
              ? now
              : new Map(now).set(tab, {
                  text: mine.text,
                  over: shown.url,
                  dismissed: true,
                });
          });
        }}
        onKeyDown={(event) => {
          // An input method's own keys.
          if (isImeComposing(event.nativeEvent)) return;
          const key = optionKey(event, highlighted, offered.length);
          if (key !== undefined && typed !== undefined) {
            event.preventDefault();
            if (key.kind === "take") go(offered[highlighted]!.url);
            else setTyped({ ...typed, chosen: offered[key.to]!.url });
            return;
          }
          if (typed !== undefined && entersBy(event)) {
            if (typed.text.trim() !== "") go(typed.text);
          }
          if (!leavesBy(event)) return;
          if (offered.length > 0 && typed) {
            // The list closes; what was typed stays.
            setTyped({ text: typed.text, dismissed: true });
            return;
          }
          setTyped(undefined);
          toPage();
        }}
      />
      {floats === null
        ? null
        : createPortal(
            <div className="browser-address-float mac mac-float">
              {refused === undefined ? (
                <OptionList
                  id={listId}
                  label="開いたことのあるページ"
                  options={offered.map((page) => ({
                    id: page.id,
                    name: page.label,
                    subtitle: `${FROM_WORDS[page.from]} · ${page.url}`,
                  }))}
                  highlighted={highlighted}
                  onChoose={(index) => {
                    go(offered[index]!.url);
                  }}
                />
              ) : (
                <FieldError id={noteId}>{refused}</FieldError>
              )}
            </div>,
            floats,
          )}
    </label>
  );
}
