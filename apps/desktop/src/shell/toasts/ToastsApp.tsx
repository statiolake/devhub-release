/**
 * The notices: the toasts main's notice board holds
 * (`main/shell/noticeBoard.ts`), drawn at the window's corner over every
 * region (`styles/toast.css`), and what the person did with them, told back
 * (`ShellBridge.notices`). Every notice DevHub raises, whoever raised it, and
 * what each button does are main's; this draws the toasts it is told.
 */

import { useEffect, useState } from "react";
import { DEFAULT_NOTICE_SECONDS, type ToastWire } from "../../ipc/contract";
import { shellBridge } from "../window/bridge";
import { ToastStack } from "./ToastStack";

export function ToastsApp() {
  const [toasts, setToasts] = useState<readonly ToastWire[]>([]);
  useEffect(() => shellBridge().notices.onNotices(setToasts), []);

  const [hideAfterSeconds, setHideAfterSeconds] = useState(
    DEFAULT_NOTICE_SECONDS,
  );
  useEffect(
    () =>
      shellBridge().notices.onNoticeSettings((settings) => {
        setHideAfterSeconds(settings.hideAfterSeconds);
      }),
    [],
  );

  // After every listener above: effects run in order, so by now whatever main
  // sends is drawn. What it holds is sent in answer to this.
  useEffect(() => {
    shellBridge().notices.reportListening();
  }, []);

  return (
    <ToastStack
      toasts={toasts}
      hideAfterSeconds={hideAfterSeconds}
      onDismiss={(id) => {
        shellBridge().notices.hide(id, "person");
      }}
      onHide={(id) => {
        shellBridge().notices.hide(id, "timeout");
      }}
      onSeen={(id) => {
        shellBridge().notices.seen(id);
      }}
      onAct={(id, index) => {
        shellBridge().notices.act(id, index);
      }}
      onCopy={(text) => shellBridge().writeClipboard(text)}
    />
  );
}
