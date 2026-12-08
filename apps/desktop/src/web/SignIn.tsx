/** What the page shows while no phone is signed in: how to sign one in. */

export function SignIn({ message }: { readonly message: string }) {
  return (
    <main className="web-signin">
      <h1>DevHub</h1>
      <p role="status">{message}</p>
      <ol>
        <li>
          DevHub で 設定 → 一般 → スマートフォン を開き、「QR
          コードを表示」を選んでください。
        </li>
        <li>このスマートフォンのカメラで読み取り、リンクを開いてください。</li>
      </ol>
    </main>
  );
}

/** What the page shows from its first moment until it has DevHub's answer. */
export function Connecting() {
  return (
    <main className="web-signin">
      <h1>DevHub</h1>
      <p role="status">DevHub に接続中…</p>
    </main>
  );
}

/**
 * The page could not start (`pageStart.ts`): said, with the way back. Never
 * an empty page — on a phone in dark mode that is a black screen that says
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
      <button type="button" className="web-button" onClick={retry}>
        再試行
      </button>
    </main>
  );
}
