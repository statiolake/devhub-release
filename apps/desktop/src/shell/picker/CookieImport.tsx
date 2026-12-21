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
 * import button counts each kind apart. What Agents may then do with them,
 * and what the operating system will ask before the values are read (the
 * Keychain on macOS), is said above the buttons.
 *
 * Keys: the field first; Down from it reaches the rows, whose checkboxes
 * are one tab stop (a roving tabindex): Up and Down move between sites in
 * the same column, Left and Right between a site's two boxes, Space
 * toggles, Return imports, Escape cancels. Everything the pointer does,
 * the keyboard does.
 */

import { useRef, useState } from "react";
import { Dialog } from "../components/shell/Dialog";
import {
  type CookieSiteRow,
  FULL_MODE_NOTE,
  IMPORT_KIND_LABELS,
  IMPORT_KINDS,
  type ImportChoice,
  type ImportKind,
  initiallyChecked,
  PASSWORD_NOTE,
  SENSITIVE_LABELS,
} from "../../model/cookieSites";
import { useInitialFocus } from "./initialFocus";

export interface CookieImportProps {
  readonly source: string;
  readonly sites: readonly CookieSiteRow[];
  /** What the operating system will ask before the values are read. */
  readonly keyNote: string;
  /** The sites checked for each kind: 「取り込む」. */
  readonly onImport: (choice: ImportChoice) => void;
  readonly onCancel: () => void;
}

type Checked = Readonly<Record<ImportKind, ReadonlySet<string>>>;

const counted = (n: number) => n.toLocaleString("en-US");

/** A kind as it follows の in a box's name, spaced as Japanese spaces a Latin word. */
const AFTER_NO: Readonly<Record<ImportKind, string>> = {
  cookies: ` ${IMPORT_KIND_LABELS.cookies}`,
  passwords: IMPORT_KIND_LABELS.passwords,
};

export function CookieImport({
  source,
  sites,
  keyNote,
  onImport,
  onCancel,
}: CookieImportProps) {
  const [checked, setChecked] = useState<Checked>(() =>
    initiallyChecked(sites),
  );
  const [filter, setFilter] = useState("");
  const [active, setActive] = useState<{ row: number; kind: ImportKind }>({
    row: 0,
    kind: "cookies",
  });
  const boxes = useRef(new Map<string, HTMLInputElement>());
  const field = useInitialFocus<HTMLInputElement>();
  const needle = filter.trim().toLowerCase();
  const shown = sites.filter((row) => row.site.includes(needle));
  const choice: ImportChoice = {
    cookies: sites
      .filter((row) => checked.cookies.has(row.site))
      .map((row) => row.site),
    passwords: sites
      .filter((row) => checked.passwords.has(row.site))
      .map((row) => row.site),
  };
  const total = (kind: ImportKind) =>
    sites
      .filter((row) => checked[kind].has(row.site))
      .reduce((sum, row) => sum + row[kind], 0);
  const cookies = total("cookies");
  const passwords = total("passwords");
  const nothing = choice.cookies.length === 0 && choice.passwords.length === 0;
  const importLabel = nothing
    ? "取り込む"
    : `${[
        choice.cookies.length > 0
          ? `Cookie ${counted(cookies)} 件（${counted(choice.cookies.length)} サイト）`
          : undefined,
        choice.passwords.length > 0
          ? `パスワード ${counted(passwords)} 件（${counted(choice.passwords.length)} サイト）`
          : undefined,
      ]
        .filter((part) => part !== undefined)
        .join("と")}を取り込む`;

  // The box a row's focus lands on: the kind asked for, or the row's other
  // one when it has none of that kind (every row has one of the two).
  const kindOn = (row: CookieSiteRow, kind: ImportKind): ImportKind =>
    row[kind] > 0 ? kind : kind === "cookies" ? "passwords" : "cookies";
  const currentRow = Math.max(0, Math.min(active.row, shown.length - 1));
  const currentKind =
    shown[currentRow] === undefined
      ? active.kind
      : kindOn(shown[currentRow], active.kind);
  const keyOf = (site: string, kind: ImportKind) => `${kind}\n${site}`;

  const setKind = (kind: ImportKind, on: boolean) => {
    setChecked((before) => {
      const next = new Set(before[kind]);
      for (const row of shown) {
        if (row[kind] === 0) continue;
        if (on) next.add(row.site);
        else next.delete(row.site);
      }
      return { ...before, [kind]: next };
    });
  };
  const toggle = (site: string, kind: ImportKind) => {
    setChecked((before) => {
      const next = new Set(before[kind]);
      if (next.has(site)) next.delete(site);
      else next.add(site);
      return { ...before, [kind]: next };
    });
  };
  const move = (row: number, kind: ImportKind) => {
    const index = Math.max(0, Math.min(shown.length - 1, row));
    const target = shown[index];
    if (target === undefined) return;
    const on = kindOn(target, kind);
    // The column asked for is kept, so moving on through a row without it
    // comes back to it.
    setActive({ row: index, kind });
    boxes.current.get(keyOf(target.site, on))?.focus();
  };

  return (
    <Dialog
      size="wide"
      focus="content"
      title="ブラウザの Cookie とパスワードを取り込む"
      question={`${source} の Cookie と保存されたパスワードを、サイトごとに選んだ分だけ取り込みます。Cookie は DevHub のブラウザに、パスワードは DevHub のログイン情報になります。銀行・金融、メール、ログイン・認証のサイトは、どちらも最初は選ばれていません。`}
      note={
        <>
          {FULL_MODE_NOTE}
          <br />
          {PASSWORD_NOTE}
          <br />
          {keyNote}
        </>
      }
      answers={{
        default: {
          id: "import",
          label: importLabel,
          ...(nothing
            ? { unavailable: "取り込む Cookie かパスワードを選んでください。" }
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
          placeholder="サイトを絞り込む"
          aria-label="サイトを絞り込む"
          value={filter}
          onChange={(event) => {
            setFilter(event.target.value);
            setActive({ row: 0, kind: active.kind });
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              move(currentRow, active.kind);
            }
          }}
        />
      </div>
      <div
        className="trust-review-list cookie-import-list"
        role="group"
        aria-label="取り込むサイト"
      >
        <div className="cookie-import-head mac-caption">
          <span>サイト</span>
          {IMPORT_KINDS.map((kind) => {
            const offered = shown.filter((row) => row[kind] > 0);
            const all =
              offered.length > 0 &&
              offered.every((row) => checked[kind].has(row.site));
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
          <div key={row.site} className="trust-review-row cookie-import-row">
            <span className="trust-review-text">
              <span className="trust-review-title">
                <span className="trust-review-path">{row.site}</span>
              </span>
              {row.sensitive === undefined ? null : (
                <span className="trust-review-fact mac-caption">
                  {SENSITIVE_LABELS[row.sensitive]}
                </span>
              )}
            </span>
            {IMPORT_KINDS.map((kind) =>
              row[kind] === 0 ? (
                <span
                  key={kind}
                  className="cookie-import-cell cookie-import-none mac-caption"
                >
                  なし
                </span>
              ) : (
                <label key={kind} className="cookie-import-cell">
                  <input
                    ref={(element) => {
                      const key = keyOf(row.site, kind);
                      if (element === null) boxes.current.delete(key);
                      else boxes.current.set(key, element);
                    }}
                    type="checkbox"
                    className="mac-checkbox"
                    aria-label={`${row.site} の${AFTER_NO[kind]}`}
                    tabIndex={
                      index === currentRow && kind === currentKind ? 0 : -1
                    }
                    checked={checked[kind].has(row.site)}
                    onChange={() => {
                      toggle(row.site, kind);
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
                      if (event.key === "ArrowDown") {
                        event.preventDefault();
                        move(index + 1, kind);
                      } else if (event.key === "ArrowUp") {
                        event.preventDefault();
                        if (index === 0) field.current?.focus();
                        else move(index - 1, kind);
                      } else if (
                        event.key === "ArrowLeft" ||
                        event.key === "ArrowRight"
                      ) {
                        event.preventDefault();
                        const other =
                          kind === "cookies" ? "passwords" : "cookies";
                        if (row[other] > 0) move(index, other);
                      } else if (event.key === "Home") {
                        event.preventDefault();
                        move(0, kind);
                      } else if (event.key === "End") {
                        event.preventDefault();
                        move(shown.length - 1, kind);
                      }
                    }}
                  />
                  {`${counted(row[kind])} 件`}
                </label>
              ),
            )}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
