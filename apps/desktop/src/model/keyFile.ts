/** An SSH key file a remembered passphrase opens: nothing in it is secret. */
export interface KeyFile {
  /** Where it is: an absolute path, or under `~` as the person is shown it. */
  readonly file: string;
  /** The key's, as `ssh-keygen -l` prints it. */
  readonly fingerprint: string;
}
