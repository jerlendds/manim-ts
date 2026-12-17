/** Python round uses nearest even, including at negative half-integers. */
export function nearestEven(x: number) {
  const lo = Math.floor(x);
  return x - lo === 0.5 ? (lo % 2 === 0 ? lo : lo + 1) : Math.round(x);
}
