# Current sales workflow documentation

Source baseline: **17 September 2026**. These are source-code-verified descriptions,
not production acceptance results or certification of provider file formats.

## Documents

- [C4 architecture PDF](architecture.pdf) — 9 pages: actual two-lane workflow,
  C4 levels 1–3, state/data ownership, execution rules, controls, gaps and evidence.
- [User manual PDF](user-manual.pdf) — 10 pages: role/navigation guide, capture,
  QA, private exports, feedback, bank repairs, operational records, historical
  register questions and troubleshooting.
- [Standalone architecture HTML](architecture.html)
- [Standalone user manual HTML](user-manual.html)

The HTML documents are self-contained: styles and architecture diagrams are
embedded, with no external font, image or diagram-rendering dependency.

## Important distinctions

- Native sales and FoxPro staging are separate data lanes.
- FoxPro QA writeback does not itself populate native export eligibility.
- A completed generated file is not provider transmission or acceptance.
- Provider feedback does not activate policies or credit activation earnings.
- Operational Master Records and Historical Registers are different datasets.

## Maintaining the documents

Edit `architecture.body.html` / `user-manual.body.html` and the shared
`document-style.css`. The diagram definitions and PDF assembly are in
`build-documents.mjs`. From the project root:

```sh
node docs/workflow/build-documents.mjs
```

The renderer uses the project's existing Playwright package and system Chromium.
It reads local documentation only; it does not run the application workflow,
query data, change configuration, or contact providers.

Verify source claims and PDF layout after edits. Preserve existing historical
architecture documents rather than treating their older integration claims as
proof of current behavior.