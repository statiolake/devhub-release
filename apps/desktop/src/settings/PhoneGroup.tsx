/**
 * General → Phone: DevHub's page for a phone (`docs/web-ui.md`), turned on and
 * off, and signing a phone in to it.
 *
 * The code is asked of main (`ipc/web.ts`) and replaced by a new one when it
 * runs out while still shown.
 */

import {
  SETTINGS_HEADINGS,
  SHOW_QR_LABEL,
  PHONE_PAGE,
} from "../model/settingsSections";
import { useCallback, useEffect, useRef, useState } from "react";
import { setTo } from "../model/settingsChange";
import type { SettingsPartProps } from "./SettingRow";
import type { WebCodeWire, WebSignInApi, WebStatusWire } from "../ipc/web";
import { Group, Row, SwitchRow, useAttempt } from "./controls";
import { AskButton } from "../shell/components/AskButton";
import { failureWords } from "../shell/failure";
import { Waiting } from "../shell/components/shell/SurfaceState";
import { timeLength } from "../model/amounts";
import { dateTime } from "../model/clockTime";
import { CODE_MS, SESSION_MS } from "../ipc/web";

function QrCode({ modules }: { readonly modules: readonly string[] }) {
  const size = modules.length;
  const quiet = 4;
  let path = "";
  modules.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] === "1")
        path += `M${String(x + quiet)} ${String(y + quiet)}h1v1h-1z`;
    }
  });
  const whole = size + quiet * 2;
  return (
    <svg
      className="sf-qr"
      role="img"
      aria-label="スマートフォンでサインインするための QR コード"
      viewBox={`0 0 ${String(whole)} ${String(whole)}`}
      shapeRendering="crispEdges"
    >
      <rect width={whole} height={whole} fill="#ffffff" />
      <path d={path} fill="#000000" />
    </svg>
  );
}

export function PhoneGroup({
  client,
  config,
  change,
}: SettingsPartProps & {
  readonly client: WebSignInApi;
}) {
  const { enabled } = config.web;
  const [status, setStatus] = useState<WebStatusWire>();
  const [code, setCode] = useState<WebCodeWire>();
  const [codeError, setCodeError] = useState<string>();
  const signOut = useAttempt();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => client.onStatus(setStatus), [client]);

  /**
   * Counts what the code was last asked or hidden by: an answer to an earlier
   * one is not drawn.
   */
  const latest = useRef(0);
  const show = useCallback(async () => {
    const asked = (latest.current += 1);
    setCodeError(undefined);
    try {
      const made = await client.showCode();
      if (asked !== latest.current) return;
      setNow(Date.now());
      setCode(made);
    } catch (failure: unknown) {
      if (asked !== latest.current) return;
      setCode(undefined);
      setCodeError(failureWords(failure));
    }
  }, [client]);

  // The button gives way to a code many times its height: all of it is brought
  // into the window, for the camera, once as it appears.
  const codeBox = useRef<HTMLDivElement>(null);
  const shown = code !== undefined;
  useEffect(() => {
    if (shown) codeBox.current?.scrollIntoView({ block: "nearest" });
  }, [shown]);

  // The address the page is on changed since the code was made (Tailscale came
  // up, or got another address): the code opens one no longer answered on.
  const moved =
    code !== undefined && status?.url !== undefined && code.page !== status.url;
  useEffect(() => {
    if (moved) void show();
  }, [moved, show]);

  useEffect(() => {
    if (code === undefined) return undefined;
    let renewing = false;
    const timer = setInterval(() => {
      const at = Date.now();
      setNow(at);
      if (at < code.expiresAt || renewing) return;
      renewing = true;
      void show();
    }, 3_000);
    return () => {
      clearInterval(timer);
    };
  }, [code, show]);

  if (status === undefined) {
    return (
      <Group heading={SETTINGS_HEADINGS.phone}>
        <Row>
          <Waiting line label={`${PHONE_PAGE}の状態を読み込み中…`} />
        </Row>
      </Group>
    );
  }

  const left = code === undefined ? 0 : Math.max(0, code.expiresAt - now);

  return (
    <Group
      heading={SETTINGS_HEADINGS.phone}
      note={`コードは 1 回だけ ${timeLength(CODE_MS)}間有効。サインインは ${timeLength(SESSION_MS)}間有効。`}
    >
      <SwitchRow
        label={PHONE_PAGE}
        setting="web.enabled"
        help={status.opens}
        checked={enabled}
        onChange={(next) => {
          change([setTo(["web", "enabled"], next)]);
        }}
      />
      <Row label="アドレス" help={status.problem}>
        <span>{status.url ?? "なし"}</span>
      </Row>
      {status.enabled ? (
        <Row label="サインイン" help={codeError}>
          {code === undefined ? (
            <AskButton disabled={status.listening === undefined} ask={show}>
              {SHOW_QR_LABEL}
            </AskButton>
          ) : (
            <div className="sf-qr-box" ref={codeBox}>
              <QrCode modules={code.modules} />
              <span className="mac-caption">
                残り {timeLength(left, { running: true })}
                {" — "}期限が切れると新しいコードに替わる。
              </span>
              <button
                type="button"
                className="mac-button"
                onClick={() => {
                  latest.current += 1;
                  setCode(undefined);
                }}
              >
                隠す
              </button>
            </div>
          )}
        </Row>
      ) : null}
      <Row label="サインイン中" help={signOut.failure}>
        <div className="sf-phone-sessions">
          {status.sessions.length === 0 ? (
            <span>スマートフォンなし</span>
          ) : (
            <ul>
              {status.sessions.map((each) => (
                <li key={each.createdAt}>
                  {dateTime(each.createdAt)} から {dateTime(each.expiresAt)}{" "}
                  まで
                </li>
              ))}
            </ul>
          )}
          {status.sessions.length > 0 ? (
            <AskButton ask={() => signOut.attempt(client.signOutAll())}>
              すべてのスマートフォンをサインアウト
            </AskButton>
          ) : null}
        </div>
      </Row>
    </Group>
  );
}
