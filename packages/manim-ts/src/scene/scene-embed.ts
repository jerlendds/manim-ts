// scene/scene_embed.py. Execution is an explicit host capability, not eval().
import { Scene, SceneState, EndScene } from "./scene.js";
import { FullScreenRectangle } from "../mobject/frame.js";
import { VFadeInThenOut } from "../animation/fading.js";
import { RED } from "../constants.js";
export type EmbeddedCell = (scene: Scene) => void | Promise<void>;
export interface EmbeddedHost {
  launch(shell: InteractiveSceneEmbed): void | Promise<void>;
  focus?(): void;
  clipboard?(): string | Promise<string>;
  // Supply only for trusted source in an isolated interpreter.
  run_cell?(source: string, scene: Scene): void | Promise<void>;
  validate_syntax?(line?: number): boolean | Promise<boolean>;
  reload?(line?: number): void | Promise<void>;
  before_cell?(): void | Promise<void>;
  record?<T>(body: () => Promise<T>): Promise<T>;
  progress?(visible: boolean): void;
}
function dedent(source: string) {
  const lines = source.split(/\r\n?|\n/).map((s) => s.trimEnd());
  if (/[\r\n]$/.test(source)) lines.pop();
  let margin: string | undefined;
  for (const line of lines) {
    if (!line) continue;
    const leading = /^[ \t]*/.exec(line)?.[0] ?? "";
    if (margin === undefined) margin = leading;
    else while (!leading.startsWith(margin)) margin = margin.slice(0, -1);
  }
  return lines.map((s) => s.slice(margin?.length ?? 0)).join("\n");
}
export class CheckpointManager {
  readonly checkpoint_states = new Map<string, SceneState>();
  static get_leading_comment(code: string) {
    const first = code.split("\n", 1)[0]?.trimStart() ?? "";
    return first.startsWith("#") || first.startsWith("//") ? first : "";
  }
  handle_checkpoint_key(scene: Scene, key: string) {
    if (!key) return;
    const state = this.checkpoint_states.get(key);
    if (!state) {
      this.checkpoint_states.set(key, scene.get_state());
      return;
    }
    scene.restore_state(state);
    let later = false;
    for (const other of this.checkpoint_states.keys()) {
      if (later) this.checkpoint_states.delete(other);
      if (other === key) later = true;
    }
  }
  clear_checkpoints() {
    this.checkpoint_states.clear();
  }
  async checkpoint_paste(
    scene: Scene,
    code: string,
    run: (s: string) => void | Promise<void>,
  ) {
    const source = dedent(code);
    this.handle_checkpoint_key(
      scene,
      CheckpointManager.get_leading_comment(source),
    );
    await run(source);
  }
}
export class InteractiveSceneEmbed {
  readonly checkpoint_manager = new CheckpointManager();
  private busy = false;
  private launched = false;
  private reloadBeforeCell = false;
  constructor(
    readonly scene: Scene,
    readonly host: EmbeddedHost,
  ) {}
  async launch() {
    if (this.launched) throw new Error("Already embedded");
    this.launched = true;
    try {
      await this.host.launch(this);
    } finally {
      this.launched = false;
    }
  }
  get_shortcuts() {
    const s = this.scene;
    return {
      play: s.play_async.bind(s),
      wait: s.wait_async.bind(s),
      add: s.add.bind(s),
      remove: s.remove.bind(s),
      remove_all_except: s.remove_all_except.bind(s),
      clear: s.clear.bind(s),
      focus: () => {
        if (!this.host.focus) throw new Error("Host has no window");
        this.host.focus();
      },
      save_state: s.save_state.bind(s),
      undo: s.undo.bind(s),
      redo: s.redo.bind(s),
      i2g: s.i2g.bind(s),
      i2m: s.i2m.bind(s),
      checkpoint_paste: this.checkpoint_paste.bind(this),
      clear_checkpoints: this.checkpoint_manager.clear_checkpoints.bind(
        this.checkpoint_manager,
      ),
      reload: this.reload_scene.bind(this),
    };
  }
  /** Redraw while the interpreter waits, never advancing simulation time.
   * Finish the in-flight presentation before allowing the next cell to play. */
  async enable_gui(input_is_ready: () => boolean, signal?: AbortSignal) {
    const scene = this.scene;
    const host = scene.get_window();
    if (!host) throw new Error("Embedded GUI requires a presentation");
    while (!input_is_ready() && !signal?.aborted) {
      if (scene.is_window_closing()) throw new EndScene();
      const deadline = performance.now() + 1000 / scene.camera.fps;
      await scene.present_update();
      const delay = deadline - performance.now();
      if (delay > 0 && !input_is_ready() && !signal?.aborted)
        await new Promise<void>((done) => setTimeout(done, delay));
    }
  }
  auto_reload() {
    if (!this.host.before_cell)
      throw new Error("Host does not support automatic reloading");
    this.reloadBeforeCell = true;
  }
  async validate_syntax(line?: number) {
    if (!this.host.validate_syntax)
      throw new Error("Host does not support validation");
    if (line !== undefined && (!Number.isSafeInteger(line) || line < 1))
      throw new RangeError("Invalid line");
    return this.host.validate_syntax(line);
  }
  async reload_scene(line?: number) {
    if (!this.host.reload || !this.host.validate_syntax)
      throw new Error("Host must support validation and reload");
    if (!(await this.validate_syntax(line))) return false;
    await this.host.reload(line);
    return true;
  }
  private async exclusive(body: () => Promise<void>) {
    if (this.busy) throw new Error("Await the previous embedded operation");
    this.busy = true;
    try {
      await body();
    } finally {
      this.busy = false;
    }
  }
  private async execute(cell: EmbeddedCell) {
    const scene = this.scene;
    try {
      if (this.reloadBeforeCell) await this.host.before_cell?.();
      await cell(scene);
    } catch (error) {
      if (error instanceof EndScene) throw error;
      await this.ensure_flash_on_error(error);
      throw error;
    } finally {
      await this.ensure_frame_update_post_cell();
    }
  }
  async ensure_frame_update_post_cell() {
    if (!this.scene.is_window_closing())
      await this.scene.present_update(0, true);
  }
  async ensure_flash_on_error(error: unknown) {
    const scene = this.scene;
    try {
      const border = new FullScreenRectangle()
        .set_stroke(RED, 30)
        .set_fill(undefined, 0)
        .fix_in_frame();
      await scene.play_async(new VFadeInThenOut(border, { run_time: 0.5 }));
    } catch (flash) {
      throw new AggregateError(
        [error, flash],
        "Embedded cell and error display failed",
      );
    }
  }
  run_cell(cell: EmbeddedCell, key = "") {
    return this.exclusive(async () => {
      this.checkpoint_manager.handle_checkpoint_key(this.scene, key);
      await this.execute(cell);
    });
  }
  checkpoint_paste(skip = false, record = false, progress_bar = true) {
    return this.exclusive(async () => {
      const host = this.host,
        s = this.scene;
      if (!host.clipboard || !host.run_cell)
        throw new Error(
          "Paste requires clipboard and trusted interpreter capabilities",
        );
      if (record && !host.record && !s.file_writer?.begin_insert)
        throw new Error("Paste recording not supported by host");
      const code = await host.clipboard(),
        run = host.run_cell.bind(host);

      try {
        if (progress_bar) host.progress?.(true);
        const body = () =>
          this.checkpoint_manager.checkpoint_paste(s, code, (source) =>
            this.execute((scene) => run(source, scene)),
          );
        const hostRecord = record && host.record?.bind(host);
        await s.temp_config_change(
          () => (hostRecord ? hostRecord(body) : body()),
          { skip, record: record && !hostRecord, progress_bar },
        );
      } finally {
        if (progress_bar) host.progress?.(false);
      }
    });
  }
}

import { InteractiveScene } from "./interactive-scene.js";
/** The host supplies the namespace and interpreter rather than executing the
 * Python universal_import_line in the TypeScript runtime. */
export class BlankScene extends InteractiveScene {
  constructor(
    readonly embedHost: EmbeddedHost,
    ...options: ConstructorParameters<typeof InteractiveScene>
  ) {
    super(...options);
  }
  override async construct() {
    await this.embed(new InteractiveSceneEmbed(this, this.embedHost));
  }
}
