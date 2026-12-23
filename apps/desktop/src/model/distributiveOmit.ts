/** `Omit` of each member of a union, which keeps them apart. */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;
