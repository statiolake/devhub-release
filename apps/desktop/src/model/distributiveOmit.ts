/** Unlike `Omit`, it keeps the members of a union apart. */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;
