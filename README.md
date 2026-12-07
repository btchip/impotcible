# impotcible

Prove, without revealing it, that your French tax notice (*avis d'impôt*)
states an amount above a threshold, and bind that proof to a sentence. The
proof is a zero-knowledge proof over the DGFiP-signed **2D-Doc** code,
generated entirely in the browser (Noir + ProveKit, a hash-based proof
system). Anyone can verify it from a JSON file or from the shareable image,
which carries the whole proof in a data band.

* [`docs/DESIGN.md`](docs/DESIGN.md): how it works, feasibility measurements,
  privacy and security notes.

## Layout

| Path | |
|---|---|
| `tools/twoddoc.py` | Python 2D-Doc decoder, parser and verifier (TSL, DGFiP chain, ECDSA) |
| `tools/verify_samples.py` | Report on `samples/*.png` and `samples/*.pdf` |
| `tools/build_trust.py` | Builds the DGFiP key list from the ANTS TSL and CA bundles (`--refresh` re-downloads) |
| `tools/prover_inputs.py` | Writes a `Prover.toml` from an image, for `nargo execute` |
| `trust/` | Copies of the ANTS TSL and CA certificate bundles |
| `circuits/impotcible/` | Noir circuit, measurements and review of the signature check |
| `tools/provekit/` | ProveKit build script and patch (WASM module and keys for the site) |
| `web/` | Website (French), Vite |

## Usage

```sh
# Python tools
python3 -m venv .venv && .venv/bin/pip install zxing-cpp pillow cryptography pypdfium2
.venv/bin/python tools/verify_samples.py              # sample report
.venv/bin/python tools/build_trust.py --refresh       # refresh trusted DGFiP keys

# Proof system: ProveKit CLI, WASM module and keys (Rust nightly, ~15 min the first time)
tools/provekit/build.sh               # rerun after changing the circuit

# Website
cd web && npm install
npx playwright install chromium        # for the end-to-end test
node scripts/test-band.mjs             # data band and Reed–Solomon
node scripts/test-e2e.mjs ../samples/2024_1.png ../samples/Avis_2026.pdf
BROWSER=webkit node scripts/test-e2e.mjs ../samples/Avis_2026.pdf   # also firefox
npm run dev                            # http://localhost:5173
npm run build                          # static site in web/dist
```

Deploy `web/dist` on any static host that sends
`Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp`: ProveKit's WebAssembly needs
shared memory, which requires a cross-origin isolated page. On hosts that
cannot send headers (GitHub Pages), `coi.js` installs a service worker
(`coi-sw.js`) that adds them and reloads the page once.

`samples/` contains real tax data and is git-ignored.

## Security reports

Report vulnerabilities in [GitHub issues](https://github.com/btchip/impotcible/issues).

| Date | Reporter | Report |
|---|---|---|
| 2026-12-07 | Molly | [I paid €9,999,999,999 in income tax, and I have the zero-knowledge proof](https://molly.sh/posts/impotcible-zkp-claims-key-forgery/) |
