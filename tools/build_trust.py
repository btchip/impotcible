#!/usr/bin/env python3
"""Build the list of DGFiP 2D-Doc signing keys trusted by impotcible.

Usage: python tools/build_trust.py [--refresh]

--refresh downloads the ANTS Trust Service List and every CA's certificate
bundle into trust/ again; without it the copies in trust/ are used.
Writes web/src/trust/dgfip-keys.json: one entry per DGFiP certificate whose
signature chains to the CA certificate listed in the TSL.
"""
from __future__ import annotations

import json
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import twoddoc  # noqa: E402

TSL_URL = "https://pub.ants.gouv.fr/2D-DOC/V1/PRD/01_TSL/tsl_signed.xml"
DGFIP_SIREN = twoddoc.DGFIP_SIREN
OUT = Path(__file__).resolve().parent.parent / "web/src/trust/dgfip-keys.json"


def fetch(url: str, dest: Path) -> None:
    req = urllib.request.Request(url, headers={"User-Agent": "impotcible-trust-builder"})
    with urllib.request.urlopen(req, timeout=60) as r:  # noqa: S310 (URLs come from the TSL)
        dest.write_bytes(r.read())
    print(f"fetched {url} -> {dest.name}", file=sys.stderr)


def main() -> int:
    refresh = "--refresh" in sys.argv
    trust = twoddoc.TRUST_DIR
    trust.mkdir(exist_ok=True)
    tsl_path = trust / "tsl_signed.xml"
    if refresh or not tsl_path.exists():
        fetch(TSL_URL, tsl_path)
    tsl = twoddoc.load_tsl(tsl_path)

    keys = []
    for ca, info in sorted(tsl.items()):
        bundle_path = trust / f"{ca}.2ddoc"
        if refresh or not bundle_path.exists():
            if not info["uri"]:
                continue
            try:
                fetch(info["uri"], bundle_path)
            except OSError as e:
                print(f"warning: {ca}: {e}", file=sys.stderr)
                continue
        for cert_id, cert in sorted(twoddoc.load_bundle(bundle_path).items()):
            if DGFIP_SIREN not in cert.subject.rfc4514_string():
                continue
            if not any(twoddoc._cert_signed_by(cert, anchor) for anchor in info["certs"]):
                print(f"warning: {ca}/{cert_id} does not chain to the TSL CA, skipped", file=sys.stderr)
                continue
            nums = cert.public_key().public_numbers()
            if cert.public_key().curve.name != "secp256r1":
                print(f"warning: {ca}/{cert_id} is not P-256, skipped", file=sys.stderr)
                continue
            keys.append({
                "ca": ca,
                "cert": cert_id,
                "notBefore": cert.not_valid_before_utc.date().isoformat(),
                "notAfter": cert.not_valid_after_utc.date().isoformat(),
                "x": f"{nums.x:064x}",
                "y": f"{nums.y:064x}",
            })
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps({"source": TSL_URL, "organisation": f"DGFiP (SIREN {DGFIP_SIREN})", "keys": keys}, indent=2) + "\n")
    print(f"{len(keys)} DGFiP keys -> {OUT}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    sys.exit(main())
