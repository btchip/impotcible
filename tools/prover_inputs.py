#!/usr/bin/env python3
"""Build a Noir Prover.toml for the impotcible circuit from a 2D-Doc image.

Usage: python tools/prover_inputs.py IMAGE --statement TEXT --threshold N
           [--tag 41] [--domain example.org] [-o circuits/impotcible/Prover.toml]

Mirrors web/src/inputs.js: both must encode inputs identically.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import twoddoc  # noqa: E402

MAX_LEN = 400
P256_N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551


def text_to_field(text: str) -> int:
    """SHA-256 of the UTF-8 text, truncated to 31 bytes so it fits in a BN254 field."""
    if not text:
        return 0
    return int.from_bytes(hashlib.sha256(text.encode("utf-8")).digest()[:31], "big")


def low_s(sig: bytes) -> bytes:
    r, s = sig[:32], int.from_bytes(sig[32:64], "big")
    if s > P256_N // 2:
        s = P256_N - s
    return r + s.to_bytes(32, "big")


def build(doc: twoddoc.TwoDDoc, cert, statement: str, threshold: int, tag: str, domain: str,
          created: dt.datetime, time_zone: str) -> str:
    msg = doc.signed_data
    if len(msg) > MAX_LEN:
        raise SystemExit(f"message too long for the circuit ({len(msg)} > {MAX_LEN})")
    nums = cert.public_key().public_numbers()
    arr = lambda bs: "[" + ", ".join(str(b) for b in bs) + "]"  # noqa: E731
    return "\n".join([
        f"msg = {arr(msg + bytes(MAX_LEN - len(msg)))}",
        f"msg_len = {len(msg)}",
        f"signature = {arr(low_s(doc.signature))}",
        f"pubkey_x = {arr(nums.x.to_bytes(32, 'big'))}",
        f"pubkey_y = {arr(nums.y.to_bytes(32, 'big'))}",
        f'statement_hash = "{text_to_field(statement)}"',
        f"amount_tag = {ord(tag[1])}",
        f"threshold = {threshold}",
        f'domain_hash = "{text_to_field(domain)}"',
        f"created_at = {int(created.timestamp())}",
        f'created_zone = "{text_to_field(created.isoformat(timespec="seconds")[-6:] + " " + time_zone)}"',
        "",
    ])


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("image")
    ap.add_argument("--statement", required=True)
    ap.add_argument("--threshold", type=int, required=True)
    ap.add_argument("--tag", default="41", help="41 (revenu fiscal de référence) or 4V (impôt net)")
    ap.add_argument("--domain", default="")
    ap.add_argument("-o", "--output", default=str(Path(__file__).resolve().parent.parent / "circuits/impotcible/Prover.toml"))
    a = ap.parse_args()
    payloads = twoddoc.decode_image(a.image)
    if not payloads:
        raise SystemExit("no DataMatrix found")
    doc = twoddoc.parse(payloads[0])
    v = twoddoc.verify(doc)
    if not v.ok:
        raise SystemExit("2D-Doc does not verify: " + "; ".join(v.reasons))
    created = dt.datetime.now().astimezone().replace(microsecond=0)
    # Same "<offset> <zone>" string as web/src/lib/inputs.js zoneField(); the
    # IANA zone name comes from $TZ when set.
    import os
    time_zone = os.environ.get("TZ", "")
    Path(a.output).write_text(build(doc, v.cert, a.statement, a.threshold, a.tag, a.domain, created, time_zone))
    print(f"wrote {a.output}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
