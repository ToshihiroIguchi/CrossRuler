# CrossRuler - working agreement

## Language
- Conversation with the user, including plans and progress reports: **Japanese**.
- Everything else (source code, comments, UI text, documentation, commit messages, file names): **English**.

## Product
- CrossRuler is a general-purpose tool that measures layer dimensions in images of stacked structures.
- Keep all wording domain-neutral: "layer", "phase A", "phase B", "interface". Do not tie code, docs, samples or commit messages to a particular product or industry.

## Technical constraints
- Served as plain static files: no backend, no runtime dependencies, no CDN, no special HTTP headers (so no `SharedArrayBuffer`).
- A build step is allowed in development only. Built files are committed, and the browser downloads them ready to use. At present this is `js/core/kernels.wasm`, built from the Rust crate in `wasm/`; the JavaScript itself is not built. The networks `js/core/grains.model`, `js/core/particles.model`, `js/core/labels.model` and `js/core/layers.model` are trained offline with the scripts in `training/` (Python, development only) and committed as well.
- Images never leave the browser.
- `js/core/` holds pure functions with no DOM access, so that Node can test them. UI code lives in `js/`.
- Heavy work runs in `js/worker.js`, which hands independent parts to a pool of `js/helper.js` workers (`js/pool.js`). Such calculations are generators (`js/core/steps.js`), so the same code also runs in one thread.
- The result must not depend on the number of workers or on the order in which they finish.

## Workflow
- Delegate simple operations (searches, file look-ups, downloads, routine checks, mechanical edits) to subagents. Keep design decisions and the final check of their results in the main session.
- Tests: `npm test` (Node 20+, on Windows 21+). It runs `tests/` only, unlike a bare `node --test`, which also finds copies in `data/`. Run them before every commit.
- After changing anything in `wasm/`: `npm run build` (needs Rust with the `wasm32-unknown-unknown` target), and commit `kernels.wasm` and `wasm/built-from.txt` together with the source. A test fails if they do not match.
- Every function in `wasm/` has a plain JavaScript version in `tests/reference.mjs`; change both together. Changes for speed alone must not change results.
- Local preview: `python serve.py` (standard library only; keep it that way), which opens the app in the browser.
- Changes to the measurement algorithm need a test against synthetic images with known thickness (`js/core/synthetic.js`).
- Third-party images stay in the untracked `data/` directory. Only images whose licence allows redistribution may go into `samples/`, with source and licence listed in `samples/README.md`.
- Commit in small steps and push to https://github.com/ToshihiroIguchi/CrossRuler regularly.
