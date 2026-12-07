# impotcible — design and feasibility

## Goal

Let a taxpayer attach a sentence, and later a pseudonymous per-domain
identifier, to a publicly checkable proof that their French tax notice states
an amount above a threshold for a given year. The notice, the amount and the
taxpayer's identity stay private. Everything runs in the browser.

## What the tax notice gives us

The *avis d'impôt sur le revenu* carries a **2D-Doc**: a DataMatrix defined by
ANTS / France Titres. Decoded, it is ASCII:

```
DC04 FR04 FPE3 FFFF 2190 04 01 FR   43 1 <GS> 44 ...13... 45 2022 46 NAME <GS> 4A 31072023 47 ...13... 41 RFR <GS> <US> BASE32(signature)
└──────────── header (26) ───────┘   └──────────────── fields (tag + value) ─────────────────────────────────────────┘
 ver  CA   cert emis  sig  type perim country
```

* Signature: ECDSA P-256 over SHA-256 of the header plus fields, up to but not
  including `<US>` (the trailing `<GS>` is included). Encoded as base32 r‖s
  (64 bytes).
* Keys: the ANTS Trust Service List (`pub.ants.gouv.fr/2D-DOC/V1/PRD/01_TSL/tsl_signed.xml`)
  lists the CAs (FR01…FR09). Each CA publishes a bundle of leaf certificates
  named by a 4-character id (`FPE3`…).
* **A CA certifies many issuers.** FR04 also signs keys for Bouygues
  Telecom, Free, Imprimerie Nationale and others. Only certificates whose
  subject carries the DGFiP SIREN **130004955** are trusted for tax notices.
  Otherwise any 2D-Doc issuer could mint a fake "tax notice".
* DGFiP keys in the current TSL: FR04/FPE0–FPE9 (all expired by 2025-05-20),
  and FR06/FPE0–FPE6 (valid until 2027–2028), which signs current notices.
* Fields (perimeter 01, tags 40–4Z) are either fixed-length (no separator) or
  variable-length, ended by `<GS>`, by the end of the message, or by reaching
  their maximum length.

**Two document types.** Notices up to 2024 are type `04` and contain only
**field 41, revenu fiscal de référence (RFR)**. From 2025 notices are type
**`28`** ("Avis IR V2", FR06 keys) and also carry `4Y` (full address), **`4V`
(impôt sur le revenu net)**, `4X` (retenue à la source) and `4Z`
(prélèvements sociaux nets, from 2026). Amounts are whole euros and match the
printed notice. The circuit takes the amount field as a public parameter, so
the same proof system covers "impôt net ≥ X" (2025+) and "RFR ≥ X" (all
years). The DataMatrix printed for payment is not signed and is useless here.

**How the code is drawn in the PDF.** The notice PDFs (Scribus 1.4.6 +
iText 2.1.7) do not contain the 2D-Doc as an image. The 72×72 DataMatrix is
typeset as 36 lines of 36 characters in an embedded `CodeDatamatrix`
TrueType font: each glyph `A`–`P` draws a 2×2 block of modules
(value = letter − `A`; bit 0 top-left, bit 1 top-right, bit 2 bottom-left,
bit 3 bottom-right), every module a separate square in the outline. Line
positions are rounded to 0.01 pt (2.42/2.43 pt pitch, glyph cell 2.4316 pt).
Rasterised, the glyphs leave 1-pixel seams between lines and between modules
at many zoom levels, and decoding then fails. With pdfium, about 40 % of zoom
levels between 100 % and 600 % fail, with or without anti-aliasing. The site
therefore rebuilds the module matrix from the PDF text (exact), and only
renders the page as a fallback for scanned or image-based PDFs.

## Architecture

```
 ┌───────────── browser (nothing leaves it) ─────────────────────────────────┐
 │ PDF / image / camera ─► zxing-wasm ─► 2D-Doc parser ─► WebCrypto check    │
 │                                                    │                      │
 │                       Noir circuit (ACVM witness) ◄┘                      │
 │                                  │                                        │
 │             ProveKit prover (Spartan + WHIR, WASM, worker, multithreaded) │
 │                                  │                                        │
 │        proof bundle (~350 KB) ─► JSON file / PNG image with a data band   │
 └───────────────────────────────────────────────────────────────────────────┘
 Verifier: same page, "Vérifier" tab. It recomputes the public inputs from the
 displayed claims, checks the key against the embedded DGFiP list, and runs
 the ProveKit verifier with the shipped verifier key.
```

### The circuit (`circuits/impotcible/src/main.nr`)

Private inputs: the signed 2D-Doc message (zero-padded to 400 bytes, enough for
every field at its maximum length, including a 155-character address), its
length, and the signature (normalised to low-s).

Public inputs: DGFiP public key (x, y), `statement_hash`, `amount_tag`,
`threshold`, `domain_hash`, `created_at` (Unix seconds) and `created_zone`
(hash of the creator's "UTC offset + IANA zone", e.g. `+01:00 Europe/Paris`). Public outputs: `year` (field 45),
`signature_date` (days since 2000-01-01, from the header), `nullifier`.

Constraints:

1. `sha256_var(msg, len)` and `ecdsa_secp256r1::verify_signature(pubkey, sig, digest)`.
2. Header: `DC04`, document type `04` or `28`, perimeter `01`.
3. **Sound field parsing**: one pass over the message with a state machine
   (tag → fixed or variable length from a 36-entry table). A prover cannot
   point at a `41…` substring inside another field's value. That attack is
   real: in the samples, field 47's digits followed by `41…` would otherwise
   allow a forged reading. The requested amount, the year and the fiscal
   number must each appear exactly once, and must be digits.
4. `amount ≥ threshold`.
5. `nullifier = Poseidon2(fiscal_number_of_declarant_1, domain_hash)` when a
   domain is given, else 0.

Text is bound as `SHA-256(UTF-8 text)` truncated to 31 bytes, a field
element (Noir's native field, the BN254 scalar field, used by ProveKit only
as a prime field: no curve operation is involved). The verifier recomputes it, so editing the sentence invalidates the
proof.

The verifier checks outside the circuit: the key is in the DGFiP list for the
claimed `ca/cert`, the signature date falls in that certificate's validity
period, and every displayed claim matches the public inputs.

## Proof system

Since 7 December 2026 proofs use **ProveKit** (Spartan over R1CS, WHIR
polynomial commitments, SHA-256 Merkle hashing), whose security rests only
on hash functions. It replaced Barretenberg UltraHonk, whose commitments rely
on the BN254 curve, after the Ethereum Foundation warning that BN254 should be
treated as insecure (https://blog.ethereum.org/2026/12/06/bn254-security-warning).

* Build: `tools/provekit/build.sh` (pinned ProveKit revision plus
  `tools/provekit/impotcible.patch`) produces the WASM module
  (`web/src/provekit/`) and the keys (`web/public/provekit/`, with their
  SHA-256 in `keys.json`, checked by the worker before use).
* Parameters: 128-bit security, rate 1/16, 16 proof-of-work bits, instead
  of ProveKit's 1/4 and 10: proofs shrink from 446 KB to about 330 KB for
  0.7 s more native proving. See `circuits/impotcible/README.md`.
* The proof embeds its public inputs. The verifier recomputes them from the
  displayed claims and the DGFiP key list and requires all 73 (70 inputs and
  3 outputs) to match, so a proof cannot be reused with other claims.
* The prover and verifier run in a module worker (`provekit.worker.js`):
  ProveKit's thread pool blocks with `Atomics.wait`, which the main thread
  may not do.
* Key preparation is not byte-reproducible, but keys from different runs are
  interchangeable (checked: a proof made with one run's prover key verifies
  with another run's verifier key).
* The patch includes ProveKit PR #523 (merged into ProveKit's `v1` branch,
  not `main`), which fixes issue #503: the witness splitter could commit the
  LogUp lookup multiplicities after the challenge, so a prover could satisfy
  range checks with out-of-range values. With the fix, every
  challenge-independent witness is committed before the challenge. Proofs
  made with the earlier keys (format version 1) are refused.
* The patch also makes WebAssembly use ProveKit's portable NTT. The faster
  one computes products with `f64x2.relaxed_madd` and is only correct if the
  engine fuses it, which WebAssembly does not require: WebKit does not, and
  its proofs were invalid (reported by molly.sh). It costs about 4–6 s of
  proving. The worker also verifies every proof before returning it, so an
  engine that computes something differently gives an error, not a proof
  nobody can verify.

### What the verifier checks outside the circuit

The proof file is untrusted. `verifyBundle` (`web/src/lib/proof.js`):

* accepts only the known fields, each with its expected type, and takes the
  DGFiP public key from the trust list only (a `key` field in the claims
  used to replace it, reported by molly.sh on 7 December 2026);
* accepts only the amount fields the site offers (41, 4V, 4X, 4Z): the
  circuit binds only the second character of the tag;
* accepts the identifier only in one spelling (`0x` and 64 lowercase hex
  digits) and the domain only in canonical form (lowercase ASCII, `xn--`
  for internationalised names, no spaces or invisible characters), so that
  one taxpayer cannot show several identifiers for the same domain;
* checks the signature date against the certificate's validity period.

## Feasibility: measured

| | |
|---|---|
| Circuit size | 304,190 R1CS constraints (P-256 signature checked with noir-ecdsa) |
| Proving, headless, 8 threads | Chromium 14.5–17 s, Firefox 17 s, WebKit 19–21 s, from clicking to the proof |
| Verification in browser | 0.4–0.5 s once loaded, 1.6 s for an image including decoding |
| Proof | 356–357 KB (postcard encoding), incompressible |
| Static assets | ~18 MB uncompressed: ProveKit WASM 5.4 MB (1.2 MB gzip), prover key 2.6 MB, verifier key 3.9 MB, ACVM 3 MB, zxing, pdf.js |

Network: only the page's own origin is contacted.

ProveKit's WASM uses shared memory (threads), so the page must be
cross-origin isolated (`COOP: same-origin`, `COEP: require-corp`); there is
no single-threaded fallback. Where the host cannot send those headers, a
service worker (`web/public/coi-sw.js`) adds them; if that is impossible too
(service workers disabled), the page says so instead of proving.

## Sharing as an image

A 330 KB proof does not fit in QR codes (at most 2,953 bytes each). The
"Image à partager" is a PNG 2048 px wide: on top, the logo, the sentence and
the verified claim; below, the whole proof in a **data band** of grey cells.
The site reads the band back when the image is imported in the "Vérifier"
tab.

* Compact form (`web/src/lib/compact.js`, version 1): claims plus the proof,
  about 348 KB. The public inputs are recomputed from the claims.
* Band (`web/src/lib/band.js`): one cell per pixel, 2 bits per cell (grey
  levels 0, 85, 170, 255), 2016 cells per row starting at x = 16 and y = 960,
  so about 760 rows and an image about 2048 × 1770. Container: `IPB` magic,
  version, length, SHA-256 prefix. Error correction: Reed–Solomon (255, 223)
  over GF(256), codewords interleaved across the whole band, so each block
  corrects 16 wrong bytes and a damaged area is spread over many blocks.
* Tested on X (December 2026, 14 uploads from the desktop site and Android
  app): X keeps a PNG pixel-identical if it has at most 256 colours or if it
  is smaller than X's own JPEG (quality 85, 4:2:0) of it; otherwise it
  converts to JPEG. Images are served up to 2048 px (4096 px originals are
  kept too). The card is kept as an identical PNG; it also decodes without
  error after a JPEG conversion at quality 85, which the end-to-end test
  checks. An invisible (LSB) encoding was tried and fails: the PNG becomes
  large, X converts it to JPEG and the hidden bits are lost.
* The image must not be resized: reading needs exactly 2048 px of width, and
  a resized image is refused with an explicit message.
* Each proof carries its **creation timestamp**, taken when "Générer la
  preuve" is clicked: the creator's local wall time with UTC offset and IANA
  zone, e.g. `"createdAt": "2026-12-06T13:39:46+01:00", "timeZone":
  "Europe/Paris"` in the claims (Unix seconds, offset and zone name in the
  compact form). It is a **public input**: the creator can choose any time
  by setting their clock, but once the proof exists nobody can change the
  time, the offset or the zone. Every display (result card, verification,
  image) shows that wall time and zone, whatever the viewer's own time zone.
* The text drawn on the image is for people only. The verifier shows the
  claims decoded from the band, so editing the text in an image editor
  changes nothing.

## Privacy and security notes

* What a proof reveals: the sentence, the threshold, the amount field, the
  income year, the signature date, and which DGFiP certificate signed the
  notice. The last two are shared by millions of notices from the same batch.
* **The proof does not identify the holder.** Anyone who holds a copy of a
  notice (a landlord who received it as a rental document, for instance) can
  generate proofs from it. The 2D-Doc contains no key controlled by the
  taxpayer, so this cannot be fixed with this source document alone.
* **Domain identifiers** are deterministic: `Poseidon2(fiscal number, domain)`.
  They are unlinkable across domains for someone who does not know the fiscal
  number. But the fiscal number is a 13-digit identifier printed on many
  documents: anyone who knows it can recompute the identifier, and so check
  whether that person belongs to the group. Brute-forcing the whole space
  (~10^13, less with the checksum structure) is expensive but not impossible
  for a determined attacker. Stronger unlinkability would need a secret held
  by the user, for example a passphrase mixed into the hash, at the cost of
  that secret becoming the uniqueness key: losing it means losing the
  identifier.
* For a couple, both spouses share one notice. The identifier comes from
  declarant 1 (field 47), so "one per taxpayer" means one per tax household.
* Trust list freshness: the DGFiP key list is built at publish time
  (`tools/build_trust.py --refresh`). The TSL's CAdES signature is not
  verified yet; it is fetched over HTTPS from `pub.ants.gouv.fr`.
* Verification-key integrity: the "Comment ça marche" tab shows the
  verification key's SHA-256 so third parties can rebuild and compare.

## Limits / next steps

* Notices with field 42 longer than 38 characters, or another document type,
  are rejected. Extend the table and the header check when samples appear.
* Camera scanning is implemented (zxing-wasm on video frames) but has not been
  tested on a real phone.
