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
 │                Barretenberg UltraHonk prover (bb.js, WASM, multithreaded) │
 │                                  │                                        │
 │                     proof bundle (JSON, ~20 KB) ─► file / link #preuve=…  │
 └───────────────────────────────────────────────────────────────────────────┘
 Verifier: same page, "Vérifier" tab. It recomputes the public inputs from the
 displayed claims, checks the key against the embedded DGFiP list, and runs
 the UltraHonk verifier with the shipped verification key.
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

Text is bound as `SHA-256(UTF-8 text)` truncated to 31 bytes, a BN254 field
element. The verifier recomputes it, so editing the sentence invalidates the
proof.

The verifier checks outside the circuit: the key is in the DGFiP list for the
claimed `ca/cert`, the signature date falls in that certificate's validity
period, and every displayed claim matches the public inputs.

## Feasibility: measured

| | |
|---|---|
| Circuit size | 161,290 gates (UltraHonk, 2^18 tier; with a 192-byte message it was 103k / 2^17, but that does not fit the 2025+ format with a long address or two declarants) |
| Proving, Node (bb.js) | 2.8–3.5 s |
| Proving, headless Chromium, WASM multithreaded | **8–10 s** |
| Verification in browser | ~3 s, including loading the WASM |
| Proof | 14.6 KB (link ≈ 17 KB) |
| Static assets | ~17 MB uncompressed: bb.js ×2 (threads / no threads), ACVM, zxing, pdf.js, CRS 8 MB |

Network: only the page's own origin is contacted. The proving CRS (first 2^18
points of the Aztec ceremony, `web/public/crs/`) is served with the page
instead of the Aztec CDN.

Multithreading needs cross-origin isolation (`COOP: same-origin`,
`COEP: require-corp`). Without it bb.js runs single-threaded, which is
several times slower but still works.

## Sharing as an image

The "Image à partager" is a PNG (2400 px wide) showing the logo, the
sentence and the verified claim, plus the whole proof as QR codes. The site
reads those codes back when the image is imported in the "Vérifier" tab.

* Compact form (`web/src/lib/compact.js`): claims, the three circuit outputs
  and the 14.6 KB proof, 14.7 KB in all. The 71 public inputs are omitted:
  they are recomputed from the claims and the DGFiP key list, then checked
  by the normal verification.
* One proof cannot fit in "a couple" of QR codes: a QR code holds at most
  2,953 bytes (version 40, ECC L). The compact form is split evenly over
  **6 codes**. Each starts with a 9-byte header (magic, version, 4-byte set
  id = SHA-256 prefix of the data, index, count), so the codes can be read
  in any order and a missing one is reported.
* Layout: 2 codes per row. In tests, the image still verifies after
  downscaling to 600 px wide with JPEG compression (q70), and at 1080 px
  with q50, which is harsher than what the main social networks apply. With
  3 per row the image is less tall but fails below about 1000 px. The
  drawback is the tall format (about 1:1.9), which feeds limited to 4:5,
  such as Instagram, will crop.
* Each proof carries its **creation timestamp**, taken when "Générer la
  preuve" is clicked: the creator's local wall time with UTC offset and IANA
  zone, e.g. `"createdAt": "2026-12-06T13:39:46+01:00", "timeZone":
  "Europe/Paris"` in the claims (Unix seconds, offset and zone name in the QR
  form, compact format v3). It is a **public input**: the creator can choose
  any time by setting their clock, but once the proof exists nobody can
  change the time, the offset or the zone. Every display (result card,
  verification, image) shows that wall time and zone, whatever the viewer's
  own time zone.
* The text drawn on the image is for people only. The verifier shows the
  claims decoded from the QR codes, so editing the text in an image editor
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
