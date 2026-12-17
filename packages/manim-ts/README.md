# manim-ts

Work-in-progress TypeScript port of [ManimGL](https://github.com/3b1b/manim)
at `fafa083a4fb274bba9cabde0b6e2f50ba6da0622`. This package contains the
standalone engine and CLI. The browser editor is a separate workspace,
[manim-ts-studio](../studio/README.md), and is not an engine dependency.

From the repository root: `npm ci`, then `npm run build -w manim-ts`.

```ts
import { Camera, Circle, Scene, attachPreview, createRenderer } from "manim-ts";

export async function preview(canvas: HTMLCanvasElement) {
  const scene = new Scene(new Camera(canvas.width, canvas.height));
  scene.add(new Circle({ radius: 2, stroke_width: 5 }));

  const renderer = await createRenderer(canvas, "webgl2");
  const player = attachPreview(canvas, scene, renderer);

  return () => { 
    player.dispose();
    renderer.dispose(); 
  };
}
```

Use the browser entry point for scenes and rendering. Local adapters have
separate exports such as `manim-ts/media`, `manim-ts/assets`, `manim-ts/pango`
and `manim-ts/latex`. See the repository's [docs](../../docs/content/index.md) and [CLI guide](../../docs/cli.md) for limitations and external prerequisites.
