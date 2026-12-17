export function positive(x: number, name: string) {
  if (!(x > 0 && Number.isFinite(x))) throw new RangeError(name);
  return x;
}
