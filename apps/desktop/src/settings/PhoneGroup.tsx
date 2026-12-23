/**
 * General → Phone: DevHub's page for a phone (`docs/web-ui.md`), turned on
 * and off, and signing a phone in to it.
 *
 * The switch is `[web] enabled`, an ordinary value of the settings. Beside it
 * stands what it opens, on or off: where the page answers, and that nobody
 * gets in without signing in (`WebStatusWire.opens`).
 *
 * "Show QR code" asks main for a one-time sign-in code and draws it as a QR
 * code (`ipc/web.ts`): the phone's camera opens the page with it and the
 * page signs in for a week. The code is good for a few minutes and once; it
 * is replaced by a new one when it runs out while still shown. Below it, the
 * phones signed in and when each one's sign-in ends, and a button that signs
 * them all out. A failure is said under the row it happened in.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { Config } from "../model/config";
import { setTo } from "../model/settingsChange";
import type { ApplyEdits } from "./SettingRow";
import type { WebCodeWire, WebSignInApi, WebStatusWire } from "../ipc/web";
import { Group, Row, SwitchRow } from "./controls";
import { failureWords } from "../shell/failure";
import { Waiting } from "../shell/components/shell/SurfaceState";
import { timeLength } from "../model/amounts";
import { dateTime } from "../model/clockTime";
import { CODE_MS, SESSION_MS } from "../ipc/web";

/** The QR code, drawn as one path of squares on a white field. */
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
      width={240}
      height={240}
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
}: {
  readonly client: WebSignInApi;
  readonly config: Config;
  readonly change: ApplyEdits;
}) {
  const { enabled } = config.web;
  const [status, setStatus] = useState<WebStatusWire>();
  const [code, setCode] = useState<WebCodeWire>();
  const [codeError, setCodeError] = useState<string>();
  const [signOutError, setSignOutError] = useState<string>();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => client.onStatus(setStatus), [client]);

  const show = useCallback(() => {
    setCodeError(undefined);
    void client.showCode().then(
      (made) => {
        setNow(Date.now());
        setCode(made);
      },
      (failure: unknown) => {
        setCode(undefined);
        setCodeError(failureWords(failure));
      },
    );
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
    if (moved) show();
  }, [moved, show]);

  // A code shown counts down, and a new one takes its place when it runs out.
  useEffect(() => {
    if (code === undefined) return undefined;
    const timer = setInterval(() => {
      const at = Date.now();
      setNow(at);
      if (at >= code.expiresAt) show();
    }, 3_000);
    return () => {
      clearInterval(timer);
    };
  }, [code, show]);

  if (status === undefined) {
    return (
      <Group heading="スマートフォン">
        <Row>
          <Waiting line label="スマートフォン用ページの状態を読み込み中…" />
        </Row>
      </Group>
    );
  }

  const left = code === undefined ? 0 : Math.max(0, code.expiresAt - now);
  const minutes = Math.floor(left / 60_000);
  const seconds = Math.floor((left % 60_000) / 1000);

  return (
    <Group
      heading="スマートフォン"
      note={`コードは 1 回だけ ${timeLength(CODE_MS)}間有効。サインインは ${timeLength(SESSION_MS)}間有効。`}
    >
      <SwitchRow
        label="スマートフォン用ページ"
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
            <button
              type="button"
              className="mac-button"
              disabled={status.listening === undefined}
              onClick={show}
            >
              QR コードを表示
            </button>
          ) : (
            <div className="sf-qr-box" ref={codeBox}>
              <QrCode modules={code.modules} />
              <span className="mac-caption">
                残り {String(minutes)}:{String(seconds).padStart(2, "0")}
                {" — "}期限が切れると新しいコードに替わる。
              </span>
              <button
                type="button"
                className="mac-button"
                onClick={() => {
                  setCode(undefined);
                }}
              >
                隠す
              </button>
            </div>
          )}
        </Row>
      ) : null}
      <Row label="サインイン中" help={signOutError}>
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
            <button
              type="button"
              className="mac-button"
              onClick={() => {
                setSignOutError(undefined);
                client.signOutAll().catch((failure: unknown) => {
                  setSignOutError(failureWords(failure));
                });
              }}
            >
              すべてのスマートフォンをサインアウト
            </button>
          ) : null}
        </div>
      </Row>
    </Group>
  );
}
