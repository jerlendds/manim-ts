# manim-ts-studio

Studio provides an **inline TypeScript scene editor and a WebGL 2 or WebGPU
preview** of the `manim-ts` scene in that editor. The headless controller
doesn't choose your editor, mount controls, or load CSS. Use it with your own
UI, or opt into the small DOM adapter and [default.css](./default.css).
No framework or Python runtime is required.

## Run from this repository

From the workspace root, using Node 26:

```sh
npm ci
npm run build
python3 -m http.server 8080 --bind 127.0.0.1
```

Open [Studio](http://127.0.0.1:8080/examples/studio.html) or
[Studio with WebGPU](http://127.0.0.1:8080/examples/studio.html?webgpu).
The HTTP server just serves static files. Any static server works.
Use localhost or HTTPS for WebGPU. The selected backend is explicit: errors
are reported rather than silently switching to another renderer.

## Optional ready-made editor

With a bundler that supports CSS imports:

```ts
import { mountStudio } from "manim-ts-studio";
import "manim-ts-studio/default.css"; // optional

const container = document.getElementById("lesson");
if (!container) throw new Error("Missing lesson container");
const view = mountStudio(container, { backend: "webgl2", fps: 30 });
// Later, when the component unmounts:
function unmount() { view.dispose(); }
```

The adapter adds a textarea, backend selector, Run/Stop controls, status and
preview. It runs the example immediately. Edits rerun after 350 ms by default;
Ctrl/Cmd + Enter runs immediately. Pass `debounce: false` for manual runs.
The return value exposes `studio`, `root`, `editor`, `preview`, and `dispose()`.
Style the DOM directly or override variables such as `--studio-accent` on
`.manim-studio`. The theme affects only the optional shell, not scene colors.

## Headless integration

Provide a textarea and an empty preview container. The controller creates
only the isolated preview iframe inside that container.

```ts
import { bindEditor, createStudio } from "manim-ts-studio";

const studio = createStudio({
  width: 960, height: 540, backend: "webgpu", debounce: 500,
  source: `import { Scene, Square, ShowCreation } from "manim-ts";
export default class Lesson extends Scene {
  async construct() {
    const size: number = 3;
    await this.play_async(new ShowCreation(new Square({ side_length: size })));
  }
}`,
});

const editor = document.querySelector("textarea");
const preview = document.getElementById("preview");
if (!editor || !preview) throw new Error("Missing editor or preview");
const unbind = bindEditor(studio, editor);
const detach = studio.attachPreview(preview);
const unsubscribe = studio.subscribe(({ status, diagnostics }) => {
  console.log(status, diagnostics);
});
await studio.run();

function unmount() {
  unsubscribe();
  unbind();
  detach();
  studio.dispose();
}
```

For CodeMirror, Monaco, or another editor, omit `bindEditor`. Initialize it
from `studio.state.source` and send changes to `studio.setSource(text)`.
Use `studio.setBackend("webgl2")` or `studio.setBackend("webgpu")` to change
backends. `run()` starts a new preview; subscribe to observe `compiling`,
`starting`, `playing`, `ready` (construction finished), or `error`.
`stop()` cancels pending edits and removes the current preview. `dispose()`
also releases subscriptions. A new run starts from a fresh scene, not a
mutation of the previous scene.

## Scene and execution contract

- Write a single TypeScript module importing from `"manim-ts"`. Default-export
  a class extending `Scene` or `ThreeDScene`. Forward camera and fps to
  `super` if overriding its constructor. Use `await this.play_async(...)`
  and `await this.wait_async(...)` in `async construct()`.
- Studio bundles the workspace engine and lazy-loads the TypeScript compiler.
  `compileScene(source)` returns transpiled code and syntax diagnostics with
  one-based positions, **not** a project-wide semantic type check.
- Preview code executes in an iframe with `sandbox="allow-scripts"`, a
  private message port and a restricted content policy. The parent never
  evaluates scene source. This is for **trusted lessons**, not hostile
  submissions: an infinite loop can still stall the tab. Network assets,
  arbitrary npm imports, Node-only adapters, and external WASM files are not
  provided. Hosting policies must permit the sandbox, its inline bootstrap,
  import map and blob modules.
- Limits: 262,144 UTF-16 source units, 8,192 pixels per dimension, 16,777,216
  pixels per frame and 240 fps. GPU/device limits can be lower. The startup
  timeout is 20 seconds. Keep the full `dist/` directory together when serving
  this package without a bundler.
