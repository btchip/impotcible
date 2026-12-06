#!/usr/bin/env python3
"""Decode and cryptographically verify every sample image.

Usage: python tools/verify_samples.py [samples/*.png|*.pdf] [--show-personal-data]

Prints a Markdown report. Personal data (names, tax numbers, notice
reference, income) is masked unless --show-personal-data is given.
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import twoddoc  # noqa: E402

PERSONAL = {"40", "41", "44", "46", "47", "48", "49", "4N", "4O", "4P", "4Q", "4V", "4W", "4X", "4Y", "4Z"}


def mask(tag: str, value: str, show: bool) -> str:
    if show or tag not in PERSONAL:
        return value
    if len(value) <= 2:
        return "•" * len(value)
    return value[0] + "•" * (len(value) - 2) + value[-1]


def main(argv: list[str]) -> int:
    show = "--show-personal-data" in argv
    paths = [Path(a) for a in argv if not a.startswith("--")] or sorted([*Path("samples").glob("*.png"), *Path("samples").glob("*.pdf")])
    tsl = twoddoc.load_tsl()
    bundles: dict = {}
    n_ok = 0
    print("| Fichier | Décodage | Type | Certificat | Signature | Remarques |")
    print("|---|---|---|---|---|---|")
    details = []
    for p in paths:
        payloads = twoddoc.decode_image(p)
        if not payloads:
            print(f"| {p.name} | ❌ illisible | – | – | – | DataMatrix non décodable |")
            continue
        raw = payloads[0]
        if not raw.startswith(b"DC"):
            print(f"| {p.name} | ✅ | autre DataMatrix ({len(raw)} o) | – | ❌ absente | pas un 2D-Doc : aucune signature, non vérifiable |")
            continue
        try:
            doc = twoddoc.parse(raw)
        except twoddoc.TwoDDocError as e:
            print(f"| {p.name} | ✅ | 2D-Doc | – | ❌ | analyse impossible : {e} |")
            continue
        h = doc.header
        v = twoddoc.verify(doc, tsl, bundles)
        n_ok += v.ok
        cert = f"{h.ca_id}/{h.cert_id}"
        if v.cert is not None:
            cert += f" ({v.cert.not_valid_before_utc.date()} → {v.cert.not_valid_after_utc.date()})"
        print(
            f"| {p.name} | ✅ | 2D-Doc v{h.version:02d}, type {h.doc_type} | {cert} | "
            f"{'✅ valide' if v.ok else '❌ invalide'} | {'; '.join(v.reasons) or f'signé le {h.signature_date}'} |"
        )
        lines = [f"### {p.name}", "", f"- En-tête : version {h.version}, AC {h.ca_id}, certificat {h.cert_id}, "
                 f"type {h.doc_type} ({twoddoc.DOC_TYPES.get(h.doc_type, '?')}), périmètre {h.perimeter}, pays {h.country}",
                 f"- Date de signature : {h.signature_date}, message signé : {len(doc.signed_data)} octets, "
                 f"signature : {len(doc.signature)} octets"]
        for tag, val in doc.fields:
            lines.append(f"- `{tag}` {twoddoc.FISCAL_FIELDS[tag][0]} : `{mask(tag, val, show)}`")
        details.append("\n".join(lines))
    print()
    print(f"**{n_ok} / {len(paths)} codes vérifiés cryptographiquement.**")
    print()
    print("\n\n".join(details))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
