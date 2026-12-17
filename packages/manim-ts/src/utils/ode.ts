// Autonomous binary64 IVPs: Dormand–Prince 5(4), Shampine quartic extension.
// Matches solve_ivp's default error controller and end-exclusive t_eval
// used by manimlib/mobject/vector_field.py. No external solver runtime.
type State = readonly number[];
const stages = [
  [1 / 5],
  [3 / 40, 9 / 40],
  [44 / 45, -56 / 15, 32 / 9],
  [19372 / 6561, -25360 / 2187, 64448 / 6561, -212 / 729],
  [9017 / 3168, -355 / 33, 46732 / 5247, 49 / 176, -5103 / 18656],
  [35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84],
];
const errorWeights = [
  -71 / 57600,
  0,
  71 / 16695,
  -71 / 1920,
  17253 / 339200,
  -22 / 525,
  1 / 40,
];
const quartic = [
  [
    1,
    -8048581381 / 2820520608,
    8663915743 / 2820520608,
    -12715105075 / 11282082432,
  ],
  [0, 0, 0, 0],
  [
    0,
    131558114200 / 32700410799,
    -68118460800 / 10900136933,
    87487479700 / 32700410799,
  ],
  [
    0,
    -1754552775 / 470086768,
    14199869525 / 1410260304,
    -10690763975 / 1880347072,
  ],
  [
    0,
    127303824393 / 49829197408,
    -318862633887 / 49829197408,
    701980252875 / 199316789632,
  ],
  [0, -282668133 / 205662961, 2019193451 / 616988883, -1453857185 / 822651844],
  [0, 40617522 / 29380423, -110615467 / 29380423, 69997945 / 29380423],
] as const;
function component(v: State, i: number) {
  const value = v[i];
  if (value === undefined) throw new RangeError("Missing ODE component");
  return value;
}
function weighted(derivatives: State[], weights: State, i: number) {
  return derivatives.reduce(
    (sum, k, j) => sum + component(k, i) * component(weights, j),
    0,
  );
}
function rms(v: State) {
  return Math.sqrt(v.reduce((sum, x) => sum + x * x, 0) / v.length);
}
const tolerance = (x: number) => 1e-6 + 1e-3 * Math.abs(x);
export function ode_solution_points(
  fn: (y: State) => State,
  state0: State,
  time: number,
  dt = 0.01,
): number[][] {
  const n = Math.ceil(time / dt);
  if (
    !state0.length ||
    !state0.every(Number.isFinite) ||
    !Number.isFinite(dt) ||
    !(dt > 0) ||
    !(time > 0) ||
    !Number.isSafeInteger(n) ||
    n * state0.length > 4_000_000
  )
    throw new RangeError(
      "Expected finite state, positive interval and at most four million output components",
    );
  function derivative(state: State) {
    const v = fn(state);
    if (v.length !== state0.length || !v.every(Number.isFinite))
      throw new RangeError("Invalid ODE derivative");
    return [...v];
  }
  let y = [...state0],
    f = derivative(y);
  const d0 = rms(y.map((x) => x / tolerance(x)));
  const d1 = rms(y.map((x, i) => component(f, i) / tolerance(x)));
  const probe = Math.min(
    time,
    Math.min(d0, d1) < 1e-5 ? 1e-6 : (0.01 * d0) / d1,
  );
  const trial = derivative(y.map((x, i) => x + probe * component(f, i)));
  const d2 =
    rms(
      y.map((x, i) => (component(trial, i) - component(f, i)) / tolerance(x)),
    ) / probe;
  const rate = Math.max(d1, d2);
  let h = Math.min(
    time,
    100 * probe,
    rate <= 1e-15 ? Math.max(1e-6, probe * 0.001) : (0.01 / rate) ** 0.2,
  );
  let t = 0,
    attempts = 0,
    rejected = false;
  const out: number[][] = [];
  while (t < time) {
    if (++attempts > 100000 || !(t + h > t))
      throw new RangeError("ODE solver step budget or precision exhausted");
    const end = Math.min(time, t + h);
    h = end - t;
    const k = [f];
    let candidate = y;
    for (const weights of stages) {
      candidate = y.map((x, i) => x + h * weighted(k, weights, i));
      k.push(derivative(candidate));
    }
    const error = rms(
      y.map(
        (x, i) =>
          (h * weighted(k, errorWeights, i)) /
          tolerance(Math.max(Math.abs(x), Math.abs(component(candidate, i)))),
      ),
    );
    if (!Number.isFinite(error))
      throw new RangeError("Non-finite ODE step error");
    const factor = error === 0 ? 10 : 0.9 * error ** -0.2;
    if (error >= 1) {
      h *= Math.max(0.2, factor);
      rejected = true;
      continue;
    }
    while (out.length < n && out.length * dt <= end) {
      const u = (out.length * dt - t) / h;
      const weights = quartic.map(
        ([a, b, c, d]) => u * (a + u * (b + u * (c + u * d))),
      );
      out.push(y.map((x, i) => x + h * weighted(k, weights, i)));
    }
    y = candidate;
    const last = k.at(-1);
    if (!last) throw new Error("Missing final derivative");
    f = last;
    t = end;
    h *= Math.min(rejected ? 1 : 10, factor);
    rejected = false;
  }
  return out;
}
