# Fractals, path operations, and preview

Build with Node 26 using `npm ci` and `npm run build`. Serve the repository
root over localhost (e.g. `python3 -m http.server 8080 --bind 127.0.0.1`).
Open [/examples/fractal.html?webgl2](http://127.0.0.1:8080/examples/fractal.html?webgl2)
or [the WebGPU version](http://127.0.0.1:8080/examples/fractal.html?webgpu).
These are reproduction instructions; the new runtime paths have not yet been tested.

## Scene authoring

```ts
import { ComplexPlane, JuliaFractal, Scene } from "manimts";

const plane = new ComplexPlane([-3, 3], [-2, 2], { unit_size: 2 });
const julia = new JuliaFractal(plane, { parameter: -0.8 });
const scene = new Scene();
scene.add(julia);
const frames = scene.frames(
  julia.animate.set_anim_args({ run_time: 2 }).set_c({ real: -0.8, imag: 0.156 }),
);
```

The plane supplies the initial scale and offset, not a live constraint. Call
`match_plane` again after moving the plane to refit. Use `set_colors`, not
`set_color`, for the palette. `NewtonFractal` accepts coefficients lowest
power first. For stable color assignments supply ordered `roots` instead:
the TS solver does not guarantee NumPy's eigenvalue order. The shader uses
up to five roots. Iteration counts are limited to 4096. Singular Newton
iterations and extreme zoom still need cross-device evaluation.

## Boolean paths

The root entry point does not load WebAssembly. For Node:

```ts
import { loadPathOps } from "manimts/pathops";
import { Circle, Difference, RIGHT } from "manimts";
await loadPathOps();
const crescent = new Difference(new Circle(), new Circle().shift(RIGHT), {
  fill_opacity: 1, stroke_width: 0,
});
```

In browsers, serve the **matching pair** of files from
`node_modules/pathkit-wasm/bin/` and include `pathkit.js` as a classic script.
Before constructing Boolean objects, call
`installPathOps(await globalThis.PathKitInit({ locateFile: name => "/pathkit/" + name }))`
from a module importing `installPathOps` from ManimTS. Serve WASM as
`application/wasm`. Retain the dependency's BSD license when redistributing it.
Union, Intersection and Exclusion accept variadic operands or an array and
style. Operations project to XY and produce editable VMobjects, not live masks.
The module instance is shared; individual native paths are temporary.

## Input ownership

`attachPreview(canvas, scene, renderer)` starts a live browser clock for a
scene not already playing. Do not consume an offline frame iterator on the
same scene while previewing it. The canvas takes keyboard focus on press.
Hold **F** while moving to pan, **D** to orbit, or scroll to zoom. Set
`scene.drag_to_pan = false` when a drag should only move a control: the
reference applies drag pan before dispatch. A callback returning exactly
`false` stops propagation. Registration follows the reference's global
dispatcher and its spelling, e.g. `mob.add_mouse_press_listner(callback)`.

Call `preview.dispose()` to release DOM handlers and stop the clock. Call
`root.detach_events()` on each discarded interactive family and separately
dispose the renderer. Merely removing the root from the scene or using
`clear_event_listners()` does not deregister global handlers at the pin.
Use a single active interactive scene per JS realm. Textbox accepts a
synchronous `text_factory` returning shaped outlines; ControlPanel takes
a prepared opener label. Neither invokes a font service on the input thread.
