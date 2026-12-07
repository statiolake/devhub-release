/** What the page shows while no phone is signed in: how to sign one in. */

export function SignIn({ message }: { readonly message: string }) {
  return (
    <main className="web-signin">
      <h1>DevHub</h1>
      <p role="status">{message}</p>
      <ol>
        <li>
          In DevHub, open Settings → General → Phone and choose Show QR code.
        </li>
        <li>Scan it with this phone's camera and open the link.</li>
      </ol>
    </main>
  );
}

/** What the page shows from its first moment until it has DevHub's answer. */
export function Connecting() {
  return (
    <main className="web-signin">
      <h1>DevHub</h1>
      <p role="status">Connecting to DevHub…</p>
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
        Try again
      </button>
    </main>
  );
}
