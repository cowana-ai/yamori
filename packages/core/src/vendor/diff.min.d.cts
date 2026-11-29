// jsdiff (MIT), vendored as a UMD bundle. Only what Yamori uses is declared.
export interface ArrayChange<T> {
  value: T[];
  count?: number;
  added?: boolean;
  removed?: boolean;
}
export declare function diffArrays<T>(oldArr: T[], newArr: T[], options?: { comparator?: (a: T, b: T) => boolean }): ArrayChange<T>[];
