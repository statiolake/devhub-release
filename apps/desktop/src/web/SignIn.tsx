import { SETTINGS_HEADINGS, SHOW_QR_LABEL } from "../model/settingsSections";
import { Waiting } from "../shell/components/shell/SurfaceState";
import { RETRY_LABEL } from "../model/noticeWords";
import { settingsPath } from "../model/menuPath";
import { CONNECTING } from "./linkWords";

export function SignIn({ message }: { readonly message: string }) {
  return (
    <main className="web-signin">
      <h1>DevHub</h1>
      <p role="status">{message}</p>
      <ol>
        <li>
          DevHub で {settingsPath("General", SETTINGS_HEADINGS.phone)}{" "}
          を開き、「
          {SHOW_QR_LABEL}」を選んでください。
        </li>
        <li>このスマートフォンのカメラで読み取り、リンクを開いてください。</li>
      </ol>
    </main>
  );
}

export function Connecting() {
  return (
    <main className="web-signin">
      <h1>DevHub</h1>
      <Waiting line atOnce label={CONNECTING} />
    </main>
  );
}

/**
 * Never an empty page: on a phone in dark mode that is a black screen that says
 * nothing.
 */
export function CannotStart({
  message,
  retry,
}: {
  readonly message: string;
  readonly retry: () => void;
}) {
  return (
    <main className="web-signin">
      <h1>DevHub</h1>
      <p role="alert">{message}</p>
      <button type="button" className="mac-button" onClick={retry}>
        {RETRY_LABEL}
      </button>
    </main>
  );
}
