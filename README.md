# manim-ts

`manim-ts` is a **work-in-progress** port of the [Manim](https://3b1b.github.io/manim/index.html) animation engine to [`TypeScript`](https://www.typescriptlang.org/), [`WebGL`](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API), and [`wgpu`](https://developer.mozilla.org/en-US/docs/Web/API/WebGPU_API) built for web environments with many additional feature. `manim-ts` may be used as an animation engine for explanatory math videos, interactive math diagrams, and more. Use `manim-ts` when you need to create precise animations programmatically, as in the videos at [3Blue1Brown](https://www.3blue1brown.com/).


<!-- 
TODO: rename this repo directory from manimts -> manim-ts
 -->

<!-- 
TODO: use quartz for github.io docs site...
- https://3b1b.github.io/manim/index.html
- https://3b1b.github.io/manim/getting_started/quickstart.html
- https://3b1b.github.io/manim/getting_started/configuration.html
- https://3b1b.github.io/manim/getting_started/example_scenes.html
- https://3b1b.github.io/manim/getting_started/structure.html
- https://3b1b.github.io/manim/getting_started/whatsnew.html
- https://3b1b.github.io/manim/documentation/constants.html
- https://3b1b.github.io/manim/documentation/custom_config.html
- https://3b1b.github.io/manim/development/changelog.html
- https://3b1b.github.io/manim/development/about.html
- https://3b1b.github.io/manim/development/contributing.html
 -->

<!-- 

a computational animation runtime/evaluable computational graph

IDEAS::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::::
## 1.  Random-access time

Make time an explicit input rather than a side effect of execution.
```
const compiled = compile(scene);

compiled.evaluate({ time: 10.5 });
compiled.evaluate({ time: 2.1 });
compiled.evaluate({ time: 10.5 });
``` 
The first and third evaluations should produce equivalent logical scene states.


## 2. Reactive dependency graphs

Integrate reactivity deeply into geometry, constraints, simulation and rendering.

## 3. . Semantic mathematics
Develop an optional symbolic layer that understands the underlying mathematical expressions i.e. make manim-ts useful for generating entire mathematical explanations.
could support expression ASTs, subtree matching, algebraic rewrite rules, automatic term correspondence, equation layout, dimensional analysis, integration with symbolic computation engines and proof-step visualization.

## 4. Scientific computing and emergent systems
- Reaction-diffusion
- Dynamic systems
- Adaptive networks
- Cellular automata
- Neural computation
- Continuous fields
Define common computational primitives. The same simulation could then produce a reproducible video, an interactive article, a research instrument or a parameter-space explorer.
differentiation would be the general-purpose integration of computation, animation, reproducibility and interactive experimentation.

## Performance engineering

Technique	Benefit
Structure-of-arrays storage	Cache locality and SIMD opportunities
Typed-array geometry buffers	Lower allocation overhead
GPU instancing	Large populations of repeated objects
Compute shaders	GPU-resident simulations
GPU curve evaluation	Reduced CPU tessellation
Spatial indexing	Efficient picking and culling
Adaptive curve subdivision	Resolution-dependent geometric accuracy
Content-addressed geometry caching	Geometry reuse
Web Workers	Reduced main-thread contention
Incremental scene evaluation	Avoid recomputing unchanged state
Batched draw commands	Reduced CPU/GPU submission overhead

## Build a differential testing framework.

manim-web calculates its API coverage by matching exported names against normalized ManimCE symbol names. Of 685 upstream symbols, 256 are excluded, and 429 have matching exports. This does not establish semantic equivalence.

Publish a compatibility dashboard that separately measures:
- Exported symbol coverage.
- Method and parameter coverage.
- Numerical agreement.
- Animation interpolation agreement.
- Scene-level behavioral agreement.
- Visual similarity.
- Unsupported features and known deviations.

Use property-based testing for geometric invariants, transformation composition, interpolation boundaries and object lifecycle semantics.

You could eventually turn this into an independent Manim Conformance Suite that other implementations can use. Owning the benchmark and interoperability standard could be strategically more valuable than owning another implementation.

## DX
```
npm create manim-ts@latest
cd my-animation
npm run dev
```
And immediately getting a development environment...
The most important capabilities would be instant feedback on source edits, a scrubbable timeline, object inspection, visual bounding boxes, dependency graph inspection, source-to-object navigation, keyframe inspection and performance profiling.

I would build the debugging interface before attempting a complete no-code editor. It serves both engine developers and advanced users while requiring fewer architectural compromises.
## AI

```
agent.inspectScene();
agent.inspectObject(id);
agent.getBoundingBoxes();
agent.detectOverlaps();
agent.getTimeline();
agent.getDependencyGraph();
agent.renderFrame(time);
agent.renderContactSheet(times);
agent.validateScene();
agent.applyPatch(patch);
```
## Distribution

Provide an online playground, shareable scene URLs, one-click example remixing, interactive documentation, standalone HTML export, notebook integrations, MDX components, embeddable players and a well-documented plugin SDK. Every documentation example should be a runnable, editable, shareable animation. For the launch, build five exceptional demonstrations instead of 200 mediocre ones. A well-designed interactive explanation of a reaction-diffusion system, a symbolic derivation or a self-organizing network could communicate the advantages of the engine better than a README containing hundreds of supported classes.

Manim-ts could make mathematical ideas executable, interactive, inspectable and animatable within the same runtime. aka the executable substrate for mathematical thought. The animation becomes a projection of a computational system. Multiple visualizations can observe the same system simultaneously, at different scales, through different representations. Now generalize that principle to arbitrary graphs, differential equations, cellular automata, neural networks, physical systems and symbolic structures. Give every mathematical object identity, provenance, observable state, temporal behavior and composable representations.

- Differentiable scenes: optimize scene parameters against mathematical or visual objectives.
- Semantic morphogenesis: derive visual transformations from structural changes in underlying mathematical objects.
- Multiscale visualization: traverse between microscopic mechanisms and macroscopic behavior.
- Executable publications: export scientific explanations as interactive, reproducible documents.
- Human–AI co-exploration: let agents construct, modify and experimentally investigate mathematical systems.
- Composable computational worlds: connect independent simulations through typed interfaces.
- Self-organizing visualization: automatically adapt layout and representation to changing system structure.

Instead of manually writing Manim animations about mathematics, compile formally verified mathematics into visual experiences. `manim-ts lean Mathlib --theorem Nat.Prime.infinite_setOf`

The intended output would be:
- An animated mathematical explanation.
- An interactive theorem explorer.
- A navigable proof dependency graph.
- Symbolically grounded equation transformations.
- Concrete examples and computational experiments.
- Traceability from visual claims back to Lean expressions.
- Expandable proofs, from intuitive explanations down to formal derivations.

Prior art — and how to go beyond it
There are already several projects moving in this direction:
Project	Capability
[Animate Lean Proofs](https://github.com/dwrensha/animate-lean-proofs)	Compiles Lean proof steps into Blender animations
[Lean Proof Videos](https://github.com/Enmendurana/lean-proof-videos)	Semantic expression transformations and proof animations using Manim and Remotion
[Paperproof](https://github.com/Paper-Proof/paperproof)	Visual, interactive proof trees
[ProofWidgets4](https://github.com/leanprover-community/ProofWidgets4)	Extensible mathematical visualization inside Lean
[LeanDojo](Structured proof extraction and programmatic theorem proving)	Structured proof extraction and programmatic theorem proving

It is automatically constructing visual representations of the mathematical objects that the proof is reasoning about, connecting them to the formal proof, and allowing users to explore them...

Imagine automatically selecting visual representations based on the mathematical structures detected in a theorem.

Geometry
Construct constrained geometric configurations. Animate transformations, congruences, intersections and invariants.

Topology
Visualize homeomorphisms, homotopies, open sets, embeddings and continuous deformations.

Abstract algebra
Generate Cayley graphs, group actions, quotient structures, symmetry operations and homomorphisms.

Real analysis
Animate convergence, continuity, integration, bounding arguments and epsilon-delta relationships.

Category theory
Generate commutative diagrams, functors, natural transformations and universal constructions.

Probability theory
Generate sample spaces, stochastic processes, distributions and interactive Monte Carlo illustrations.

Type theory and logic
Visualize dependent types, lambda expressions, inference rules, quantifiers and proof construction.

Now imagine being able to click on the factorial operation, inspect its formal definition, animate its recursive construction, and descend into the lemmas establishing its divisibility properties.

Lean -> mathematical IR -> visual IR

Extend semantic zoom across several levels:
Level	Representation
L0	Intuitive explanation
L1	Concrete examples
L2	Geometric or computational representation
L3	Mathematical notation
L4	Abstract mathematical structure
L5	Formal Lean statement
L6	Proof strategy
L7	Elaborated proof term
L8	Foundational axioms
A user could progressively descend into mathematical foundations without losing the relationships to the higher-level concepts.

A generative visual reasoning engine
Here is the more speculative part: treat visualization generation as a search problem. Given a theorem, search for a visual explanation that optimizes:
- semantic faithfulness
- measures explanatory usefulness
- measures visual clarity
- penalizes unnecessary complexity

An AI agent could search for useful examples, generate geometric configurations, identify invariants, synthesize alternative proofs and propose animation sequences. Lean verifies the mathematical obligations, while manim-ts renders the resulting visual program.

an entirely new class of tooling: automated mathematical explanation synthesis. The AI is a search mechanism for discovering useful ways to represent verified mathematical relationships.

Universal structural visualization is a reasonable engineering objective. Universal intuitive visualization is an open research problem.

Think of browser developer tools, but for mathematical reality represented on screen.

# Mathlib as a navigable universe
Go beyond individual theorems. Represent the entire library as a multiscale graph.
Users could navigate through theorem dependencies, shared proof strategies, structural analogies, generalizations, specializations and cross-domain connections.

Raw dependency graphs already exist. The more ambitious contribution is connecting those graphs to executable mathematical representations.

Imagine traveling from Euler's identity into complex analysis, from there into topology, then into abstract algebra, with every transition accompanied by an interactive explanation of the mathematical connection.

# visual mathematical discovery
At that point, the system could become useful not just for communicating known mathematics but for investigating unknown mathematics.

A researcher could manipulate a mathematical object visually, observe a candidate invariant, ask an agent to formulate it as a conjecture, search for counterexamples, invoke Lean to attempt a proof, and visualize the successful proof or unresolved obligations.
A visual interface to the universe of formal mathematics.
 -->

 <!-- +------------------+      +------------------+      +------------------+ -->
<!-- |     Explore      |-----|     Observe      |-----|    Conjecture    | -->
<!-- +------------------+      +------------------+      +------------------+ -->
<!-- ^                                                   | -->
<!-- |                                                   | -->
<!-- |             Mathematical discovery                | -->
<!-- |           Human / AI / Lean / manim-ts            | -->
<!-- |                                                   | -->
<!-- |                                                   v -->
<!-- +------------------+      +------------------+      +------------------+ -->
<!-- |    Visualize     |<-----|  Prove / refute  |<-----|    Formalize     | -->
<!-- +------------------+      +------------------+      +------------------+ -->