/**
 * A browser pane's address (`docs/browser.md`, "The toolbar" and "What it
 * offers"): the page's own while nothing is typed, else what is typed, until
 * it is gone to. A page its tab goes to otherwise is let have the field,
 * unless the person is typing in it.
 */

import { entersBy } from "../components/shell/entersBy";
import { whileAsked } from "../useReading";
import { leavesBy } from "../components/shell/leavesBy";
import type { PageId } from "../../model/ids";
import { FieldError } from "../components/FieldError";
import { type ShownTab, pageName } from "../../model/browserStates";
import { isImeComposing } from "../../model/ime";
import {
  isBlankTab,
  notAnAddress,
  personUrl,
} from "../../model/browserAddress";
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
import { searchNames } from "../../model/fuzzy";
import { nameWithKeys } from "../../model/keybindings";
import { openPicker } from "../../model/picker";
import { OptionList, optionKey } from "../components/OptionList";
import { walks } from "../components/ListRow";
import { useKeysByLine } from "../model/keysByLine";
import { useFloatSlot } from "../window/floats";
import { usePageHost } from "./pageHostBridge";
import { commandLabel } from "../../model/commands";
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
  /** Its tab is the browser's in front: `browser_focus_address` is its. */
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
  // By the tab: the toolbar is its pane's and stays across a switch.
  const tabId = shown.pageId;
  const [kept, setKept] = useState<ReadonlyMap<PageId, Typed>>(new Map());
  const typed = kept.get(tabId);
  const setTyped = useCallback(
    (next: Omit<Typed, "over"> | undefined) => {
      setKept((now) => {
        const then = new Map(now);
        if (next === undefined) then.delete(tabId);
        else then.set(tabId, { ...next, over: shown.url });
        return then;
      });
    },
    [shown.url, tabId],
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
    { readonly tabId: PageId | undefined; readonly url: string } | undefined
  >(undefined);
  const asked = askedFor !== undefined && askedFor.tabId === tabId;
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
      setAskedFor({ tabId, url: text });
      toPage();
    },
    [act, setTyped, tabId, toPage],
  );
  // Asked for as typing starts: what is known then is what is offered.
  const [known, setKnown] = useState<{
    readonly tabId: PageId | undefined;
    readonly pages: readonly KnownAddressWire[];
  }>();
  const typing = typed !== undefined && typed.dismissed !== true;
  useEffect(() => {
    if (!typing) return;
    return whileAsked(bridge.getKnownAddresses(tabId), (pages) => {
      setKnown({ tabId, pages });
    });
  }, [bridge, tabId, typing]);
  const refused = typed?.refused;
  const text = typed?.text;
  const offers =
    typed !== undefined && refused === undefined && typed.dismissed !== true;
  const offered = useMemo(
    () =>
      offers && known?.tabId === tabId
        ? matching(known?.pages ?? [], text ?? "")
        : [],
    [known, offers, tabId, text],
  );
  const highlighted = offered.findIndex((page) => page.url === typed?.chosen);
  const floats = useFloatSlot(
    refused === undefined && offered.length === 0 ? null : box,
  );
  return (
    <label
      ref={setBox}
      className="mac-field mac-field-box browser-address"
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
            const mine = now.get(tabId);
            return mine === undefined
              ? now
              : new Map(now).set(tabId, {
                  text: mine.text,
                  over: shown.url,
                  dismissed: true,
                });
          });
        }}
        onKeyDown={(event) => {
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
