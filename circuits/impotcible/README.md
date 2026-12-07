# impotcible circuit

Noir circuit proven with [ProveKit](https://github.com/worldfnd/ProveKit)
(Spartan + WHIR), a proof system whose security rests only on hash functions
(SHA-256 here): no elliptic curve, no pairing, no trusted setup. It replaced
the UltraHonk (BN254) version on 7 December 2026, after the Ethereum
Foundation warning that BN254 should be treated as insecure
(https://blog.ethereum.org/2026/12/06/bn254-security-warning).

ProveKit does not lower Noir's `EcdsaSecp256r1` black box, so the DGFiP
signature is checked with zkpassport's `noir-ecdsa` (emulated P-256 arithmetic
over `noir-bignum` and `noir_bigcurve`), as ProveKit's own P-256 benchmark
does. Public inputs and outputs are the same as in the UltraHonk version.
Field elements live in the BN254 *scalar field*, used only as a prime field:
nothing depends on the curve.

## Build and run

`tools/provekit/build.sh` builds everything the website needs (ProveKit CLI,
WASM module, prover and verifier keys) from a pinned ProveKit revision plus
`tools/provekit/impotcible.patch`. ProveKit pins Noir 1.0.0-beta.26 and a
nightly Rust toolchain (see its `rust-toolchain.toml`).

```sh
tools/provekit/build.sh
PK=tools/provekit/.build/ProveKit/target/release/provekit-cli

.venv/bin/python tools/prover_inputs.py samples/<notice>.pdf --statement "..." \
  --threshold 1000 --tag 4V -o circuits/impotcible/Prover.toml
cd circuits/impotcible
../../$PK prove --prover ../../web/public/provekit/impotcible.pkp --input Prover.toml --out proof.np
../../$PK verify --verifier ../../web/public/provekit/impotcible.pkv --proof proof.np
```

## Measurements (6–7 December 2026, 8-core x86-64, ProveKit @ 893f6d5)

The table compares with the former UltraHonk circuit, at ProveKit's default
parameters; the site uses rate 1/16 and 16 PoW bits (next section).

| | UltraHonk (BN254, former) | ProveKit (SHA-256 Merkle hashing) |
|---|---|---|
| Circuit | 161k gates | 304k R1CS constraints |
| Proving, native | ~3 s | 1.7 s, 334 MB peak |
| Proving, browser (Chromium) | 8–13 s | 2.3 s witness + 2.2 s proof (4+ threads); 5 s proof on 1 thread |
| Proof | 14.6 KB | 445 KB binary (668 KB as JSON from the WASM build), incompressible |
| Verification, browser | ~1 s | 0.4–0.7 s |
| Prover download | 8 MB CRS + bb.js | 1.2 MB WASM (gzip) + 2.6 MB prover key |
| Verifier download | 3.7 KB VK + bb.js | 3.9 MB verifier key + WASM |
| Security | BN254 (now deemed insecure) | 128 bits, Johnson-bound regime, 10 PoW bits |

### Proof size vs. WHIR parameters

ProveKit hard-codes rate 1/4 and 10 proof-of-work bits
(`provekit/common/src/whir_r1cs.rs`). Measured with a build that reads them
from the environment, all at 128-bit security, native proving on the same
machine:

| Rate, PoW bits | Proof | Native proving |
|---|---|---|
| 1/4, 10 (default) | 446 KB | 2.0 s |
| 1/4, 20 | 404 KB | 2.1 s |
| 1/8, 16 | 365 KB | 2.1 s |
| **1/16, 16 (site)** | 324 KB | 2.7 s |
| 1/32, 20 | 298 KB | 4.0 s |

`tools/provekit/impotcible.patch` sets rate 1/16 and 16 PoW bits. The
parameters are written into the keys by `prepare`, so proofs and keys stay
consistent whatever binary reads them. The site stores proofs in
ProveKit's postcard encoding, 356–357 KB including the 73 public inputs
(the table above is the CLI's `.np` file).

## Review of the signature check (noir-ecdsa v0.4.1, noir_bigcurve v0.14.0-1, noir-bignum v0.10.0-1)

The circuit now uses noir-ecdsa v0.5.0 (noir_bigcurve v0.14.0-2,
noir-bignum v0.10.0-2), which fixes the acceptance of a non-canonical R.x
reported by molly.sh. The review below is of v0.4.1 and was not redone.

Checked by reading the code on 6 December 2026. No soundness issue found on
the path used here; this is not an audit.

- `verify_ecdsa`: asserts r ≠ 0 and s ≤ n/2 (low-s: the website already
  normalises signatures), checks the unconstrained inverse with s·w = 1,
  validates the public key on the curve, computes R = u₁G + u₂Q and compares
  R.x with r modulo n. The public key is also a public input, matched by the
  verifier against the DGFiP trust list, so invalid-key attacks do not apply.
- Final comparison: `BigNum ==` is `sub` then `is_zero`. `sub` is documented
  as only "conditionally sound" (the prover picks the underflow flags), but the
  integer relation result = lhs − rhs + k·MOD (k ∈ {0,1}) still forces
  lhs ≡ rhs (mod n) whenever the result is 0 or MOD. So equality is sound
  modulo n, which is exactly ECDSA's "r = R.x mod n".
- The compiler warning "Brillig function call isn't properly covered by a
  manual constraint" points at `compute_linear_expression_transcript`
  (noir_bigcurve `ops/msm.nr`): the MSM transcript is computed unconstrained,
  then every step is replayed in constrained code. Each doubling checks the
  tangent slope (y ≠ 0 holds: P-256 has prime order), each addition asserts
  x₁ ≠ x₂ (`assert_is_not_equal` also rejects values differing by the modulus)
  and checks the chord slope, and all outputs are range-checked. The final
  offset-generator removal (`sub_with_hint`) handles the edge cases with sound
  modular predicates. The warning is a false positive of that pattern.
- Scalars: the wNAF slices are range-checked to 4 bits and recombined, then
  compared with the scalar modulo n.
- Malleability: r is not range-checked below n, so (r + n, s) could also pass
  when r + n < 2²⁵⁶. Harmless here: nothing depends on the signature bytes.
- Negative tests through ProveKit: a flipped signature bit, the high-s
  variant, another public key, a modified message and a threshold above the
  amount are all refused (at witness solving).

Not covered: `evaluate_quadratic_expression` and the range checks of
noir-bignum were trusted, not re-derived, and ProveKit's own ACIR→R1CS
compiler (with its Gaussian elimination pass) is a separate trust point that
the negative tests above do not exercise at the constraint level.
