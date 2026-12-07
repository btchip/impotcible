#!/usr/bin/env bash
# Build the ProveKit artifacts used by the website:
#   web/src/provekit/          ProveKit prover/verifier compiled to WebAssembly
#   web/public/provekit/       prover (.pkp) and verifier (.pkv) keys of
#                              circuits/impotcible, and their SHA-256
#
# Needs git, rustup (the nightly toolchain pinned by ProveKit is installed on
# first use) and network access. ProveKit is checked out at a pinned commit
# and patched with tools/provekit/impotcible.patch:
#   - WHIR rate 1/16 and 16 proof-of-work bits (smaller proofs, same 128-bit
#     target; only key preparation depends on it, the keys carry the setting)
#   - proveCompact / verifyCompact WASM bindings (postcard-encoded proofs)
#   - upstream PR #523 (merged into ProveKit's v1 branch, not main), the fix
#     for issue #503: the witness splitter could commit LogUp multiplicities
#     after the challenge, letting a prover bypass range checks. The split
#     is computed by `prepare` and stored in the keys.
#   - the portable (arkworks) NTT on wasm32 instead of the b51 kernel, whose
#     field multiplication needs f64x2.relaxed_madd to be fused: WebAssembly
#     leaves that to the engine, and WebKit's unfused result made every proof
#     generated in Safari's engine invalid. Proving only; keys unchanged.
#
# Key preparation is not byte-for-byte reproducible (the files differ between
# runs) but it is functionally: proofs made with one run's prover key verify
# with another run's verifier key. Regenerating the keys from the same
# circuit and patch only changes the fingerprint shown on the site; existing
# proofs remain valid. A change to the circuit or to the splitter does not
# keep them valid.
#
# Set PROVEKIT_SRC to reuse an existing checkout.
set -euo pipefail

PROVEKIT_REPO=https://github.com/worldfnd/ProveKit.git
PROVEKIT_REV=893f6d5866d52124e12c4a90a71c0f4d625f083b
WASM_BINDGEN_VERSION=0.2.113

ROOT=$(cd "$(dirname "$0")/../.." && pwd)
SRC=${PROVEKIT_SRC:-$ROOT/tools/provekit/.build/ProveKit}
PATCH=$ROOT/tools/provekit/impotcible.patch
WASM_OUT=$ROOT/web/src/provekit
KEYS_OUT=$ROOT/web/public/provekit

if [ ! -d "$SRC/.git" ]; then
  git clone "$PROVEKIT_REPO" "$SRC"
fi
git -C "$SRC" fetch --quiet origin "$PROVEKIT_REV" 2>/dev/null || true
if git -C "$SRC" apply --reverse --check "$PATCH" 2>/dev/null; then
  echo "patch already applied"
else
  git -C "$SRC" checkout --quiet "$PROVEKIT_REV"
  git -C "$SRC" apply "$PATCH"
fi
[ "$(git -C "$SRC" rev-parse HEAD)" = "$PROVEKIT_REV" ] || { echo "ProveKit is not at $PROVEKIT_REV" >&2; exit 1; }

cd "$SRC"
cargo build --release --bin provekit-cli
cargo build --release -p provekit-wasm --target wasm32-unknown-unknown -Z build-std=std,panic_abort
if ! wasm-bindgen --version 2>/dev/null | grep -q "$WASM_BINDGEN_VERSION"; then
  cargo +stable install wasm-bindgen-cli --version "$WASM_BINDGEN_VERSION" --locked
fi
rm -rf "$WASM_OUT"
wasm-bindgen --target web --out-dir "$WASM_OUT" target/wasm32-unknown-unknown/release/provekit_wasm.wasm
# wasm-bindgen-rayon's worker imports its package with `import('../../..')`,
# which bundlers resolve through a package.json.
echo '{"name":"provekit-wasm","private":true,"type":"module","main":"provekit_wasm.js"}' > "$WASM_OUT/package.json"

mkdir -p "$KEYS_OUT"
cd "$ROOT/circuits/impotcible"
"$SRC/target/release/provekit-cli" prepare --hash sha256 \
  --pkp "$KEYS_OUT/impotcible.pkp" --pkv "$KEYS_OUT/impotcible.pkv"
node -e '
  const fs = require("fs"), crypto = require("crypto");
  const dir = process.argv[1];
  const out = {};
  for (const f of ["impotcible.pkp", "impotcible.pkv"]) {
    const b = fs.readFileSync(dir + "/" + f);
    out[f] = { bytes: b.length, sha256: crypto.createHash("sha256").update(b).digest("hex") };
  }
  fs.writeFileSync(dir + "/keys.json", JSON.stringify(out, null, 2) + "\n");
  console.log(out);
' "$KEYS_OUT"
