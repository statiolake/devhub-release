/**
 * Which sites' cookies to bring in from the person's Chrome or Edge, in one
 * dialog (`components/shell/Dialog`) of checkbox rows: the trust review's
 * rows, one per site, with how many cookies it has
 * (`main/browser/cookieImport.ts`, `docs/browser.md`).
 *
 * **Banking, mail and sign-in sites start unchecked**, and say which they
 * are; every other site starts checked (`model/cookieSites.ts`). A field
 * narrows the list, and 「すべて選択」/「すべて解除」 act on what it shows.
 * What Agents may then do with them is said above the buttons.
 *
 * Keys: the field first; Down from it reaches the rows, which are one tab
 * stop (a roving tabindex): Up and Down move, Space toggles, Return
 * imports, Escape cancels. Everything the pointer does, the keyboard does.
 */

import { useRef, useState } from "react";
import { Dialog } from "../components/shell/Dialog";
import {
  type CookieSiteRow,
  FULL_MODE_NOTE,
  initiallyChecked,
  SENSITIVE_LABELS,
} from "../../model/cookieSites";
import { useInitialFocus } from "./initialFocus";

export interface CookieImportProps {
  readonly source: string;
  readonly sites: readonly CookieSiteRow[];
  /** The sites checked: 「取り込む」. */
  readonly onImport: (sites: readonly string[]) => void;
  readonly onCancel: () => void;
}

function CheckGlyph() {
  return (
    <svg viewBox="0 0 12 12" aria-hidden="true" focusable="false">
      <path d="M2.6 6.3 5 8.6l4.4-5" />
    </svg>
  );
}

export function CookieImport({
  source,
  sites,
  onImport,
  onCancel,
}: CookieImportProps) {
  const [checked, setChecked] = useState<ReadonlySet<string>>(() =>
    initiallyChecked(sites),
  );
  const [filter, setFilter] = useState("");
  const [active, setActive] = useState(0);
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const field = useInitialFocus<HTMLInputElement>();
  const needle = filter.trim().toLowerCase();
  const shown = sites.filter((row) => row.site.includes(needle));
  const chosen = sites
    .filter((row) => checked.has(row.site))
    .map((row) => row.site);
  const cookies = sites
    .filter((row) => checked.has(row.site))
    .reduce((sum, row) => sum + row.cookies, 0);
  const current = Math.max(0, Math.min(active, shown.length - 1));

  const setAll = (on: boolean) => {
    setChecked((before) => {
      const next = new Set(before);
      for (const row of shown) {
        if (on) next.add(row.site);
        else next.delete(row.site);
      }
      return next;
    });
  };
  const toggle = (site: string) => {
    setChecked((before) => {
      const next = new Set(before);
      if (next.has(site)) next.delete(site);
      else next.add(site);
      return next;
    });
  };
  const move = (to: number) => {
    const next = Math.max(0, Math.min(shown.length - 1, to));
    setActive(next);
    rows.current[next]?.focus();
  };

  return (
    <Dialog
      size="wide"
      focus="content"
      title="ブラウザの Cookie を取り込む"
      question={`${source} の Cookie を、選んだサイトの分だけ DevHub のブラウザに取り込みます。銀行・金融、メール、ログイン・認証のサイトは最初は選ばれていません。`}
      note={FULL_MODE_NOTE}
      answers={{
        default: {
          id: "import",
          label:
            chosen.length === 0
              ? "取り込む"
              : `${chosen.length.toLocaleString("en-US")} サイト（${cookies.toLocaleString("en-US")} 件）を取り込む`,
          ...(chosen.length === 0
            ? { unavailable: "取り込むサイトを選んでください。" }
            : {}),
        },
      }}
      onChoose={() => {
        onImport(chosen);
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
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown") {
              event.preventDefault();
              move(current);
            }
          }}
        />
        <button
          type="button"
          className="mac-button"
          data-size="small"
          onClick={() => {
            setAll(true);
          }}
        >
          すべて選択
        </button>
        <button
          type="button"
          className="mac-button"
          data-size="small"
          onClick={() => {
            setAll(false);
          }}
        >
          すべて解除
        </button>
      </div>
      <div
        className="trust-review-list cookie-import-list"
        role="group"
        aria-label="取り込むサイト"
      >
        {shown.length === 0 ? (
          <span className="cookie-import-empty mac-caption">
            一致するサイトはありません。
          </span>
        ) : null}
        {shown.map((row, index) => {
          const on = checked.has(row.site);
          return (
            <div
              key={row.site}
              ref={(element) => {
                rows.current[index] = element;
              }}
              role="checkbox"
              aria-checked={on}
              aria-label={row.site}
              tabIndex={index === current ? 0 : -1}
              className="trust-review-row"
              onFocus={(event) => {
                if (event.target === event.currentTarget) setActive(index);
              }}
              onClick={() => {
                setActive(index);
                toggle(row.site);
              }}
              onKeyDown={(event) => {
                if (event.key === " ") {
                  event.preventDefault();
                  toggle(row.site);
                } else if (event.key === "ArrowDown") {
                  event.preventDefault();
                  move(index + 1);
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  if (index === 0) field.current?.focus();
                  else move(index - 1);
                } else if (event.key === "Home") {
                  event.preventDefault();
                  move(0);
                } else if (event.key === "End") {
                  event.preventDefault();
                  move(shown.length - 1);
                }
              }}
            >
              <span
                className={`trust-review-box${on ? " is-checked" : ""}`}
                aria-hidden="true"
              >
                {on ? <CheckGlyph /> : null}
              </span>
              <span className="trust-review-text">
                <span className="trust-review-title">
                  <span className="trust-review-path">{row.site}</span>
                </span>
                <span className="trust-review-fact mac-caption">
                  Cookie {row.cookies.toLocaleString("en-US")} 件
                  {row.sensitive === undefined
                    ? ""
                    : ` · ${SENSITIVE_LABELS[row.sensitive]}`}
                </span>
              </span>
            </div>
          );
        })}
      </div>
    </Dialog>
  );
}
