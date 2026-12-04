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
