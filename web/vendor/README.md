# Vendored browser assets

Pinned, self-hosted copies of the third-party browser libraries published to `rhenium.accurova.com`.
Licences travel with the files in `web/dist/vendor/`.

| File | Package | Version | Licence | Source |
|---|---|---|---|---|
| `mediabunny.min.mjs` | `mediabunny` | 1.66.8 | MPL-2.0 (`mediabunny.LICENSE`) | `node_modules/mediabunny/dist/bundles/mediabunny.min.mjs` |
| `mediabunny.LICENSE` | `mediabunny` | 1.66.8 | MPL-2.0 | `node_modules/mediabunny/LICENSE` |

The Phase 0 spike (`spike/package-lock.json`) pins the same versions. When upgrading, replace the files
here from the installed package and update this table. transformers.js / its ONNX WASM binary are
not vendored yet; they arrive with the transcription work (Phase 2).
