/** Largest and smallest of a list of any length: Math.max(...list) fails with more than about 120,000 values. */
export const maxOf = (list: readonly number[], least = -Infinity) => list.reduce((a, b) => Math.max(a, b), least);
export const minOf = (list: readonly number[], most = Infinity) => list.reduce((a, b) => Math.min(a, b), most);
