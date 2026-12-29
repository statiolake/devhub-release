/** Whom a registered password signs in, and where: everything of a login but its secret. */
export interface Login {
  /** The origins it is for: `https://console.example.test`. */
  readonly origins: readonly string[];
  /** The user id the form takes: `alice@example.test`. */
  readonly user: string;
  /** What the Agent chooses it by: `"admin test user"`. */
  readonly hints: readonly string[];
}
