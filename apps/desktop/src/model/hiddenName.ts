/** Whether a completion of `typed` leaves out `name`: a dot file is offered only to who typed the dot. */
export function isHiddenFrom(name: string, typed: string): boolean {
  return name.startsWith(".") && !typed.startsWith(".");
}
