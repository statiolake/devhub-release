/** A command a part registers (`commands.register`): its id, and what it says it does. */
export interface RegisteredCommand {
  readonly id: string;
  readonly title?: string;
}
