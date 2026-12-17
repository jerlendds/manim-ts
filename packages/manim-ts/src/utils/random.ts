// Scene.__init__ seeds two module-level generators. Both use Matsumoto and
// Nishimura's MT19937, but CPython initializes from a key array whereas
// NumPy's legacy RandomState initializes directly from a uint32.
// Reference: CPython Modules/_randommodule.c and NumPy random/src/mt19937.
const size = 624;
function scramble(x: number, multiplier: number) {
  return Math.imul(x ^ (x >>> 30), multiplier);
}

class Twister {
  private readonly state = new Uint32Array(size);
  private cursor = 0;

  constructor(seed: number, python: boolean) {
    const s = this.state;
    s[0] = python ? 19650218 : seed;
    for (let i = 1; i < size; i++) s[i] = scramble(s[i - 1]!, 1812433253) + i;
    if (!python) return;

    // The intersection of the two seed domains is a single unsigned word.
    // Walk indices 1..623 cyclically, carrying the last word across the wrap.
    let i = 1;
    for (let step = 0; step < 2 * size - 1; step++) {
      const first = step < size;
      const mixed = scramble(s[i - 1]!, first ? 1664525 : 1566083941);
      s[i] = (s[i]! ^ mixed) + (first ? seed : -i);
      if (++i === size) {
        s[0] = s[size - 1]!;
        i = 1;
      }
    }
    s[0] = 0x80000000;
  }

  word() {
    // Twist just the next word. Wrapped references deliberately consume
    // already twisted words, exactly as in a bulk in-place twist.
    const s = this.state,
      i = this.cursor;
    this.cursor = (i + 1) % size;
    const bits = (s[i]! & 0x80000000) | (s[this.cursor]! & 0x7fffffff);
    let x = s[(i + 397) % size]! ^ (bits >>> 1) ^ (bits & 1 ? 0x9908b0df : 0);
    s[i] = x;
    x ^= x >>> 11;
    x ^= (x << 7) & 0x9d2c5680;
    x ^= (x << 15) & 0xefc60000;
    return (x ^ (x >>> 18)) >>> 0;
  }

  sample() {
    return ((this.word() >>> 5) * 2 ** 26 + (this.word() >>> 6)) / 2 ** 53;
  }
}

let python: Twister | undefined;
let numpy: Twister | undefined;

export function seedSceneRandom(seed: number | null) {
  if (seed === null) return;
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff)
    throw new RangeError("Scene random_seed must be a uint32 or null");
  python = new Twister(seed, true);
  numpy = new Twister(seed, false);
}

export const pythonRandom = () => python?.sample() ?? Math.random();
export const numpyRandom = () => numpy?.sample() ?? Math.random();

export function shuffleInPlace<T>(items: T[], random?: () => number) {
  for (let n = items.length; n > 1; n--) {
    let j: number;
    if (random || !python) {
      j = Math.floor((random ?? Math.random)() * n);
      if (!(j >= 0 && j < n)) throw new RangeError("Invalid random sample");
    } else {
      // random.shuffle uses _randbelow(n), not int(random() * n).
      const shift = Math.clz32(n);
      do {
        j = python.word() >>> shift;
      } while (j >= n);
    }
    [items[n - 1], items[j]] = [items[j]!, items[n - 1]!];
  }
}
