# impotcible

Prove, without revealing it, that your French tax notice (*avis d'impôt*)
states an amount above a threshold, and bind that proof to a sentence. The
proof is a zk-SNARK over the DGFiP-signed **2D-Doc** code, generated entirely
in the browser (Noir + Barretenberg UltraHonk). Anyone can verify it from a
link or a JSON file.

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
| `circuits/impotcible/` | Noir circuit |
| `web/` | Website (French), Vite |

## Usage

```sh
# Python tools
python3 -m venv .venv && .venv/bin/pip install zxing-cpp pillow cryptography pypdfium2
.venv/bin/python tools/verify_samples.py              # sample report
.venv/bin/python tools/build_trust.py --refresh       # refresh trusted DGFiP keys

# Circuit (nargo 1.0.0)
cd circuits/impotcible && nargo compile
../../.venv/bin/python ../../tools/prover_inputs.py ../../samples/2024_1.png --statement "…" --threshold 30000
nargo execute

# Website
cd web && npm install
node scripts/build-circuit.mjs        # after recompiling the circuit: copies it and derives the VK
node scripts/test-e2e.mjs ../samples/2022_1.png ../samples/2023_1.png ../samples/2024_1.png
npm run dev                            # http://localhost:5173
npm run build                          # static site in web/dist
```

Deploy `web/dist` on any static host that sends
`Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp`. These enable multithreaded
proving; without them proving still works, just more slowly.

`samples/` contains real tax data and is git-ignored.
