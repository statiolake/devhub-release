/**
 * Which sites' cookies and which sites' saved passwords to bring in from
 * the person's Chrome or Edge, in one dialog (`components/shell/Dialog`):
 * one row per site, and on each a checkbox for its cookies and one for its
 * passwords, each with how many it has (`main/browser/cookieImport.ts`,
 * `docs/browser.md`). A kind a site has none of has no box to check.
 *
 * **Banking, mail and sign-in sites start with neither**, and say which
 * they are; every other site starts with each kind it has
 * (`model/cookieSites.ts`). A field narrows the list, and each column's
 * header checkbox checks or clears that kind on every site it shows. The
 * import button counts each kind apart. What Agents may then do with them is
 * said above the buttons.
 *
 * **A password that would replace DevHub's is a row of its own**, naming the
 * user, and starts unchecked. Its own box is the only one that checks it: not
 * its site's, and not the column's header. One DevHub has already is not
 * listed; how many there are is said.
 *
 * **Where no saved password can be brought in** (DevHub's logins cannot be
 * read), the sheet is of cookies alone, and says how many passwords stay out,
 * why, and what to do.
 *
 * Keys: the field first; Down from it reaches the rows, whose checkboxes
 * are one tab stop (a roving tabindex): Up and Down move between sites in
 * the same column, Left and Right between a site's two boxes, Space
 * toggles, Return imports, Escape cancels. Everything the pointer does,
 * the keyboard does.
 */

import { hasTypedWords } from "../../model/listFilter";
import { isImeComposing } from "../../model/ime";
import { isAlone } from "../../model/keyPress";
import { clamp } from "../../model/clamp";
import { toggled } from "../../model/toggled";
import { grouped } from "../../model/amounts";
import { stepTo } from "../accessibility/roleKeys";
import { useRef, useState } from "react";
import type { ModalShows } from "../../ipc/modals";
import { Dialog } from "../components/shell/Dialog";
import {
  type CookieSiteRow,
  FULL_MODE_NOTE,
  broughtWords,
  IMPORT_KIND_LABELS,
  IMPORT_KINDS,
  type ImportChoice,
  type ImportKind,
  IMPORT_HEADING,
  initiallyChecked,
  importOffer,
  PASSWORD_NOTE,
  cookieRowKey,
  SENSITIVE_LABELS,
} from "../../model/cookieSites";
import { useInitialFocus } from "./initialFocus";

const otherKind = (kind: ImportKind): ImportKind =>
  kind === "cookies" ? "passwords" : "cookies";

const KEPT_APART = `${Object.values(SENSITIVE_LABELS).join("、")}のサイトは、`;

export interface CookieImportProps
  extends Omit<ModalShows<"cookie-import">, "importId"> {
  /** What is checked: 「取り込む」. */
  readonly onImport: (choice: ImportChoice) => void;
  readonly onCancel: () => void;
}

type Checked = Readonly<Record<keyof ImportChoice, ReadonlySet<string>>>;

/** What a row's box of `kind` chooses. */
const chosenBy = (row: CookieSiteRow, kind: ImportKind): keyof ImportChoice =>
  row.replaces === undefined ? kind : "replace";

/** A kind as it follows の in a box's name, spaced as Japanese spaces a Latin word. */
const AFTER_NO: Readonly<Record<ImportKind, string>> = {
  cookies: ` ${IMPORT_KIND_LABELS.cookies}`,
  passwords: IMPORT_KIND_LABELS.passwords,
};

const FILTER_SITES = "サイトを絞り込む";

export function CookieImport({
  source,
  sites,
  same,
  keptOut,
  onImport,
  onCancel,
}: CookieImportProps) {
  const [checked, setChecked] = useState<Checked>(() => {
    const { cookies, passwords, replace } = initiallyChecked(sites);
    return {
      cookies: new Set(cookies),
      passwords: new Set(passwords),
      replace: new Set(replace),
    };
  });
  // The columns: a kind none of which can be brought in has none.
  const kinds =
    keptOut === undefined
      ? IMPORT_KINDS
      : IMPORT_KINDS.filter((kind) => kind !== "passwords");
  const [filter, setFilter] = useState("");
  const [active, setActive] = useState<{ row: number; kind: ImportKind }>({
    row: 0,
    kind: "cookies",
  });
  const boxes = useRef(new Map<string, HTMLInputElement>());
  const field = useInitialFocus<HTMLInputElement>();
  const shown = sites.filter((row) => hasTypedWords(filter, row.site));
  const isOn = (row: CookieSiteRow, kind: ImportKind) =>
    row[kind] > 0 && checked[chosenBy(row, kind)].has(cookieRowKey(row));
  const offer = importOffer(sites);
  const choice: ImportChoice = {
    cookies: offer.cookies.filter((site) => checked.cookies.has(site)),
    passwords: offer.passwords.filter((site) => checked.passwords.has(site)),
    replace: offer.replace.filter((ref) => checked.replace.has(ref)),
  };
  const replaced = choice.replace.length;
  const brought = (kind: ImportKind, more = "") => {
    const rows = sites.filter((row) => isOn(row, kind));
    if (rows.length === 0) return undefined;
    const count = rows.reduce((sum, row) => sum + row[kind], 0);
    const on = new Set(rows.map((row) => row.site)).size;
    return broughtWords(kind, count, on, more);
  };
  const parts = [
    brought("cookies"),
    brought(
      "passwords",
      replaced > 0 ? `、うち ${grouped(replaced)} 件は置き換え` : "",
    ),
  ].filter((part) => part !== undefined);
  const nothing = parts.length === 0;
  const importLabel = `${parts.join("と")}${nothing ? "" : "を"}取り込む`;

  // The box a row's focus lands on: the kind asked for, or the row's other
  // one when it has none of that kind (every row has one of the two).
  const kindOn = (row: CookieSiteRow, kind: ImportKind): ImportKind =>
    row[kind] > 0 ? kind : otherKind(kind);
  // -1 while none is shown.
  const rowWithin = (row: number) => clamp(row, 0, shown.length - 1);
  const currentRow = rowWithin(active.row);
  const currentKind =
    shown[currentRow] === undefined
      ? active.kind
      : kindOn(shown[currentRow], active.kind);
  const keyOf = (row: CookieSiteRow, kind: ImportKind) =>
    `${kind}\n${cookieRowKey(row)}`;

  const offeredHere = importOffer(shown);
  const setKind = (kind: ImportKind, on: boolean) => {
    setChecked((before) => {
      const next = new Set(before[kind]);
      for (const site of offeredHere[kind]) {
        if (on) next.add(site);
        else next.delete(site);
      }
      return { ...before, [kind]: next };
    });
  };
  const toggle = (row: CookieSiteRow, kind: ImportKind) => {
    const what = chosenBy(row, kind);
    const key = cookieRowKey(row);
    setChecked((before) => ({
      ...before,
      [what]: toggled(before[what], key),
    }));
  };
  const move = (row: number, kind: ImportKind) => {
    const index = rowWithin(row);
    const target = shown[index];
    if (target === undefined) return;
    const on = kindOn(target, kind);
    // The column asked for is kept, so moving on through a row without it
    // comes back to it.
    setActive({ row: index, kind });
    boxes.current.get(keyOf(target, on))?.focus();
  };

  return (
    <Dialog
      size="wide"
      focus="content"
      title={IMPORT_HEADING}
      question={
        keptOut === undefined
          ? `${source} の Cookie と保存されたパスワードを、サイトごとに選んだ分だけ取り込みます。Cookie は DevHub のブラウザに、パスワードは DevHub のログイン情報になります。${KEPT_APART}どちらも最初は選ばれていません。${
              offer.replace.length === 0
                ? ""
                : "DevHub にあるものと違うパスワードは、選んだものだけを置き換えます。"
            }${
              same === 0
                ? ""
                : `DevHub にあるものと同じパスワード ${grouped(same)} 件は、一覧に出していません。`
            }`
          : `${source} の Cookie を、サイトごとに選んだ分だけ DevHub のブラウザに取り込みます。${KEPT_APART}最初は選ばれていません。保存されたパスワード ${grouped(keptOut.count)} 件は取り込めません。${keptOut.reason.shown}`
      }
      note={
        keptOut === undefined ? (
          <>
            {FULL_MODE_NOTE}
            <br />
            {PASSWORD_NOTE}
          </>
        ) : (
          FULL_MODE_NOTE
        )
      }
      answers={{
        default: {
          id: "import",
          label: importLabel,
          ...(nothing
            ? {
                unavailable:
                  keptOut === undefined
                    ? "取り込む Cookie かパスワードを選んでください。"
                    : "取り込む Cookie を選んでください。",
              }
            : {}),
        },
      }}
      onChoose={() => {
        onImport(choice);
      }}
      onCancel={onCancel}
    >
      <div className="cookie-import-tools">
        <input
          ref={field}
          className="mac-field cookie-import-filter"
          type="search"
          placeholder={FILTER_SITES}
          aria-label={FILTER_SITES}
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value);
            setActive({ row: 0, kind: active.kind });
          }}
          onKeyDown={(event) => {
            // The input method's list of candidates takes the arrows first.
            if (
              event.key === "ArrowDown" &&
              isAlone(event) &&
              !isImeComposing(event.nativeEvent)
            ) {
              event.preventDefault();
              move(currentRow, active.kind);
            }
          }}
        />
      </div>
      <div
        className="trust-review-list cookie-import-list"
        data-kinds={kinds.length}
        role="group"
        aria-label="取り込むサイト"
      >
        <div className="cookie-import-head mac-caption">
          <span>サイト</span>
          {kinds.map((kind) => {
            const offered = offeredHere[kind];
            const all =
              offered.length > 0 &&
              offered.every((site) => checked[kind].has(site));
            return (
              <label key={kind} className="cookie-import-cell">
                <input
                  type="checkbox"
                  className="mac-checkbox"
                  aria-label={`表示しているサイトすべての${AFTER_NO[kind]}`}
                  checked={all}
                  disabled={offered.length === 0}
                  onChange={() => {
                    setKind(kind, !all);
                  }}
                />
                {IMPORT_KIND_LABELS[kind]}
              </label>
            );
          })}
        </div>
        {shown.length === 0 ? (
          <span className="cookie-import-empty mac-caption">
            一致するサイトはありません。
          </span>
        ) : null}
        {shown.map((row, index) => (
          <div
            key={cookieRowKey(row)}
            className="trust-review-row cookie-import-row"
          >
            <span className="trust-review-text">
              <span className="trust-review-title">
                <span className="trust-review-path">
                  {row.replaces?.host ?? row.site}
                </span>
              </span>
              {row.replaces === undefined ? null : (
                <span className="trust-review-fact mac-caption">
                  {`DevHub にある ${row.replaces.user} のパスワードを置き換えます`}
                </span>
              )}
              {row.sensitive === undefined ? null : (
                <span className="trust-review-fact mac-caption">
                  {SENSITIVE_LABELS[row.sensitive]}
                </span>
              )}
            </span>
            {kinds.map((kind) =>
              row[kind] === 0 ? (
                <span
                  key={kind}
                  className="cookie-import-cell cookie-import-none mac-caption"
                >
                  {row.replaces === undefined ? "なし" : null}
                </span>
              ) : (
                <label key={kind} className="cookie-import-cell">
                  <input
                    ref={(element) => {
                      const key = keyOf(row, kind);
                      if (element === null) boxes.current.delete(key);
                      else boxes.current.set(key, element);
                    }}
                    type="checkbox"
                    className="mac-checkbox"
                    aria-label={
                      row.replaces === undefined
                        ? `${row.site} の${AFTER_NO[kind]}`
                        : `${row.replaces.host} の ${row.replaces.user} のパスワードを置き換える`
                    }
                    tabIndex={
                      index === currentRow && kind === currentKind ? 0 : -1
                    }
                    checked={isOn(row, kind)}
                    onChange={() => {
                      toggle(row, kind);
                    }}
                    onFocus={() => {
                      // Focus moved here by a key keeps the column asked
                      // for; a click or Tab takes this box's.
                      setActive((before) =>
                        before.row === index &&
                        kindOn(row, before.kind) === kind
                          ? before
                          : { row: index, kind },
                      );
                    }}
                    onKeyDown={(event) => {
                      // A grid: over the columns to the row's other box,
                      // and over the rows as in any list, out at the top to
                      // the field.
                      if (!isAlone(event)) return;
                      const to = stepTo(event, index, shown.length);
                      if (event.key === "ArrowUp" && index === 0) {
                        event.preventDefault();
                        field.current?.focus();
                      } else if (to !== undefined) {
                        event.preventDefault();
                        move(to, active.kind);
                      } else if (
                        event.key === "ArrowLeft" ||
                        event.key === "ArrowRight"
                      ) {
                        event.preventDefault();
                        const other = otherKind(kind);
                        if (row[other] > 0) move(index, other);
                      }
                    }}
                  />
                  {`${grouped(row[kind])} 件`}
                </label>
              ),
            )}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
