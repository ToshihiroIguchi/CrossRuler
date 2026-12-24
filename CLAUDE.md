# CrossRuler - working agreement

## Language
- Conversation with the user, including plans and progress reports: **Japanese**.
- Everything else (source code, comments, UI text, documentation, commit messages, file names): **English**.

## Product
- CrossRuler is a general-purpose tool that measures layer dimensions in images of stacked structures.
- Keep all wording domain-neutral: "layer", "phase A", "phase B", "interface". Do not tie code, docs, samples or commit messages to a particular product or industry.

## Technical constraints
- Must run from a plain static file server: no build step, no backend, no runtime dependencies, no CDN.
- Images never leave the browser.
- `js/core/` holds pure functions with no DOM access, so that Node can test them. UI code lives in `js/`.
- Heavy work runs in `js/worker.js`.

## Workflow
- Tests: `node --test` (Node 20+). Run them before every commit.
- Local preview: `python -m http.server 8000`, then open http://localhost:8000.
- Changes to the measurement algorithm need a test against synthetic images with known thickness (`js/core/synthetic.js`).
- Third-party images stay in the untracked `data/` directory. Only images whose licence allows redistribution may go into `samples/`, with source and licence listed in `samples/README.md`.
- Commit in small steps and push to https://github.com/ToshihiroIguchi/CrossRuler regularly.
