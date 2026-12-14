# Interactive scenes and drawings

Build with `source "$HOME/.nvm/nvm.sh" && nvm use 26 && npm run build`.
Serve the repository root locally (for example `python3 -m http.server 8000 --bind 127.0.0.1`)
and open [the editor](http://127.0.0.1:8000/examples/editor.html). Python here
only serves static files. The example is untested.

Click the canvas to focus. Move the pointer without holding the mouse button.
Tap S over an object or hold S across a region. G moves, H and V constrain
movement, Shift+T starts corner resizing, U deselects. Browser-reserved
shortcuts may intercept editor commands. The pinned default config and
on_key_press use S despite the Ctrl selection description.

The fourth InteractiveScene constructor argument supplies optional adapters:
`glyphs` for I (information), synchronous `text` and `tex` factories for
pasting strings, and a synchronous `clipboard` with read and write methods.
Without a clipboard adapter, copied IDs are local to the scene. Object IDs
are not persistent. The preview owns event listeners, not the renderer;
dispose both when leaving the page.

- Use `await Title.create(input, provider, options)`,
  `await BulletedList.create(items, provider, options)`, or
  `await Checkmark.fromProvider(provider)`. The TeX provider needs support
  for the requested environment and commands, including dingbats for marks.
- Pass `{svg_string}` to Lightbulb, VideoIcon and VectorizedEarth, and a
  string directly to VideoSeries. Legacy bubble options accept svg_string.
  Supply a prepared VMobject as content or pass a synchronous textFactory.
- Initialize [PathKit](fractals-and-interaction.md) before constructing
  SpeechBubble, ThoughtBubble, Piano or Piano3D. ThoughtBubble uses Math.random
  unless given a random callback. Supply a deterministic stream for replay.
- Speedometer takes prepared DecimalGlyphs first. ClockPassesTime accepts a
  Clock and an options object; the pinned constructor does not forward its
  rate_func argument to AnimationGroup.
- ValueTracker supports a scalar or a one-dimensional real array; a single
  component reads as a scalar. Multi-component real reads expose live storage.
  ComplexValueTracker instead returns snapshots of {real, imag} values and
  is a separate Mobject subclass. Explicitly copy live values to retain a frame.
