"""Minimal 2D-Doc (ANTS / France Titres) decoder and verifier.

Scope: what impotcible needs. It decodes the DataMatrix image, parses the
header and the "avis d'impôt" fields (perimeter 01, tags 40..4Z), and checks
the ECDSA signature against the certificates published in the ANTS Trust
Service List (TSL) and the CA's certificate bundle.
"""
from __future__ import annotations

import base64
import datetime as dt
import email
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from pathlib import Path

from cryptography import x509
from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec, utils

GS = 0x1D  # field separator
US = 0x1F  # message / signature separator
RS = 0x1E  # signature / annex separator

TRUST_DIR = Path(__file__).resolve().parent.parent / "trust"

# Perimeter 01, "Identifiants de données fiscales" (spec v3.3.x).
# tag -> (label, min_len, max_len); min == max means fixed length (no GS).
FISCAL_FIELDS: dict[str, tuple[str, int, int]] = {
    "40": ("Numéro fiscal", 13, 13),
    "41": ("Revenu fiscal de référence", 0, 12),
    "42": ("Situation du foyer", 0, 38),
    "43": ("Nombre de parts", 0, 5),
    "44": ("Référence d'avis d'impôt", 13, 13),
    "45": ("Année des revenus", 4, 4),
    "46": ("Déclarant 1", 0, 38),
    "47": ("Numéro fiscal du déclarant 1", 13, 13),
    "48": ("Déclarant 2", 0, 38),
    "49": ("Numéro fiscal du déclarant 2", 13, 13),
    "4A": ("Date de mise en recouvrement", 8, 8),
    "4B": ("Date de la déclaration", 8, 8),
    "4C": ("Date d'enregistrement", 8, 8),
    "4D": ("Montant du don (en €)", 0, 12),
    "4E": ("Montant des droits payés (en €)", 0, 12),
    "4F": ("Référence d'enregistrement", 15, 15),
    "4G": ("Nom du donataire", 0, 38),
    "4H": ("Nom(s) du(es) donateur(s)", 0, 77),
    "4I": ("Montant taxable (en €)", 0, 12),
    "4J": ("Montant de la cession (en €)", 0, 12),
    "4K": ("Nom du cessionnaire", 0, 38),
    "4L": ("Nom du cédant", 0, 38),
    "4M": ("Taux applicable", 0, 3),
    "4N": ("Nom et prénoms du déclarant", 0, 38),
    "4O": ("Ligne 4 d'adresse du déclarant", 0, 38),
    "4P": ("Code postal du déclarant", 5, 5),
    "4Q": ("Commune du déclarant", 0, 32),
    "4R": ("SIP gestionnaire", 0, 30),
    "4S": ("Millésime", 4, 4),
    "4T": ("Administration cantonale suisse", 0, 30),
    "4U": ("Dénomination sociale de l'employeur", 0, 38),
    "4V": ("Impôt sur le revenu net (IR)", 0, 10),
    "4W": ("Reste à payer", 0, 10),
    "4X": ("Retenue à la source", 0, 10),
    "4Y": ("Adresse complète du domicile", 1, 155),
    "4Z": ("Prélèvements sociaux nets (PS)", 0, 10),
}

DGFIP_SIREN = "130004955"  # Direction générale des finances publiques

DOC_TYPES = {"04": "Avis d'impôt sur le revenu", "28": "Avis d'impôt sur le revenu (V2)"}


class TwoDDocError(Exception):
    pass


def _date(hexdays: str) -> dt.date | None:
    if hexdays.upper() == "FFFF":
        return None
    return dt.date(2000, 1, 1) + dt.timedelta(days=int(hexdays, 16))


@dataclass
class Header:
    version: int
    ca_id: str
    cert_id: str
    emission_date: dt.date | None
    signature_date: dt.date | None
    doc_type: str
    perimeter: str | None
    country: str | None
    length: int


@dataclass
class TwoDDoc:
    raw: bytes
    header: Header
    fields: list[tuple[str, str]]
    signed_data: bytes
    signature: bytes
    annex: bytes = b""
    field_offsets: list[int] = field(default_factory=list)

    def get(self, tag: str) -> str | None:
        for t, v in self.fields:
            if t == tag:
                return v
        return None


def parse_header(raw: bytes) -> Header:
    s = raw[:26].decode("ascii", "replace")
    if not s.startswith("DC"):
        raise TwoDDocError("not a 2D-Doc (no 'DC' marker)")
    version = int(s[2:4])
    if version in (1, 2):
        n, perim, country = 22, None, None
    elif version == 3:
        n, perim, country = 24, s[22:24], None
    elif version == 4:
        n, perim, country = 26, s[22:24], s[24:26]
    else:
        raise TwoDDocError(f"unsupported 2D-Doc version {version}")
    return Header(
        version=version,
        ca_id=s[4:8],
        cert_id=s[8:12],
        emission_date=_date(s[12:16]),
        signature_date=_date(s[16:20]),
        doc_type=s[20:22],
        perimeter=perim,
        country=country,
        length=n,
    )


def parse(raw: bytes) -> TwoDDoc:
    """Parse a C40-decoded 2D-Doc payload (as returned by a DataMatrix reader)."""
    header = parse_header(raw)
    us = raw.find(bytes([US]))
    if us < 0:
        raise TwoDDocError("no signature separator (US) found")
    signed = raw[:us]
    tail = raw[us + 1 :]
    rs = tail.find(bytes([RS]))
    sig_b32, annex = (tail, b"") if rs < 0 else (tail[:rs], tail[rs + 1 :])
    try:
        sig = base64.b32decode(sig_b32 + b"=" * (-len(sig_b32) % 8))
    except Exception as e:  # noqa: BLE001
        raise TwoDDocError(f"signature is not valid base32: {e}") from e

    fields, offsets = [], []
    i = header.length
    while i < len(signed):
        tag = signed[i : i + 2].decode("ascii", "replace")
        if tag not in FISCAL_FIELDS:
            raise TwoDDocError(f"unknown field tag {tag!r} at offset {i}")
        _, lo, hi = FISCAL_FIELDS[tag]
        offsets.append(i)
        i += 2
        if lo == hi:
            value = signed[i : i + hi]
            if len(value) != hi:
                raise TwoDDocError(f"truncated fixed-length field {tag}")
            i += hi
        else:
            # Variable: ends at GS, at the end of the message, or at max length.
            j = i
            while j < len(signed) and j - i < hi and signed[j] != GS:
                j += 1
            value = signed[i:j]
            i = j + 1 if j < len(signed) and signed[j] == GS else j
        fields.append((tag, value.decode("latin-1")))
    return TwoDDoc(raw, header, fields, signed, sig, annex, offsets)


# --------------------------------------------------------------------------
# Trust anchors
# --------------------------------------------------------------------------

_NS = {"tsl": "http://uri.etsi.org/02231/v2#"}


def load_tsl(path: Path = TRUST_DIR / "tsl_signed.xml") -> dict[str, dict]:
    """Return {ca_id: {"uri": bundle_url, "certs": [x509 CA certs]}}."""
    root = ET.parse(path).getroot()
    out: dict[str, dict] = {}
    for tsp in root.iter(f"{{{_NS['tsl']}}}TrustServiceProvider"):
        name = tsp.find("tsl:TSPInformation/tsl:TSPTradeName/tsl:Name", _NS)
        uri = tsp.find("tsl:TSPInformation/tsl:TSPInformationURI/tsl:URI", _NS)
        certs = []
        for c in tsp.iter(f"{{{_NS['tsl']}}}X509Certificate"):
            certs.append(x509.load_der_x509_certificate(base64.b64decode("".join(c.text.split()))))
        if name is not None:
            out[name.text.strip()] = {"uri": uri.text.strip() if uri is not None else None, "certs": certs}
    return out


def load_bundle(path: Path) -> dict[str, x509.Certificate]:
    """Parse a CA bundle (multipart/mixed of application/pkix-cert parts)."""
    data = path.read_bytes()
    msg = email.message_from_bytes(b"Content-Type: multipart/mixed; boundary=End\r\n\r\n" + data)
    out: dict[str, x509.Certificate] = {}
    for part in msg.walk():
        if part.get_content_type() != "application/pkix-cert":
            continue
        body = part.get_payload(decode=True)
        try:
            cert = x509.load_der_x509_certificate(body)
        except ValueError:
            try:
                cert = x509.load_pem_x509_certificate(body)
            except ValueError:
                continue
        cn = cert.subject.get_attributes_for_oid(x509.NameOID.COMMON_NAME)
        if cn:
            out[cn[0].value] = cert
    return out


@dataclass
class Verification:
    ok: bool
    reasons: list[str]
    cert: x509.Certificate | None = None


def _cert_signed_by(cert: x509.Certificate, issuer: x509.Certificate) -> bool:
    try:
        cert.verify_directly_issued_by(issuer)
        return True
    except (ValueError, TypeError, InvalidSignature):
        return False


def verify(doc: TwoDDoc, tsl: dict | None = None, bundles: dict[str, dict] | None = None) -> Verification:
    tsl = tsl if tsl is not None else load_tsl()
    ca = doc.header.ca_id
    reasons: list[str] = []
    if ca not in tsl:
        return Verification(False, [f"CA {ca} absente de la TSL ANTS"])
    if bundles is None:
        bundles = {}
    if ca not in bundles:
        p = TRUST_DIR / f"{ca}.2ddoc"
        if not p.exists():
            return Verification(False, [f"bundle de certificats {ca} absent ({p})"])
        bundles[ca] = load_bundle(p)
    cert = bundles[ca].get(doc.header.cert_id)
    if cert is None:
        return Verification(False, [f"certificat {ca}/{doc.header.cert_id} introuvable"])

    if not any(_cert_signed_by(cert, anchor) for anchor in tsl[ca]["certs"]):
        reasons.append(f"le certificat {doc.header.cert_id} n'est pas signé par l'AC {ca} de la TSL")

    # A CA signs keys for many issuers (telecoms, utilities...): a tax notice
    # is only authentic if the key belongs to the DGFiP.
    if doc.header.doc_type in DOC_TYPES and DGFIP_SIREN not in cert.subject.rfc4514_string():
        reasons.append(f"le certificat {doc.header.cert_id} n'appartient pas à la DGFiP ({cert.subject.rfc4514_string()})")

    sd = doc.header.signature_date
    if sd is not None and not (cert.not_valid_before_utc.date() <= sd <= cert.not_valid_after_utc.date()):
        reasons.append("date de signature hors de la période de validité du certificat")

    pub = cert.public_key()
    if not isinstance(pub, ec.EllipticCurvePublicKey):
        return Verification(False, reasons + ["clé non ECDSA"], cert)
    size = (pub.curve.key_size + 7) // 8
    if len(doc.signature) < 2 * size:
        return Verification(False, reasons + [f"signature trop courte ({len(doc.signature)} octets)"], cert)
    r = int.from_bytes(doc.signature[:size], "big")
    s = int.from_bytes(doc.signature[size : 2 * size], "big")
    h = {32: hashes.SHA256(), 48: hashes.SHA384(), 66: hashes.SHA512()}[size]
    try:
        pub.verify(utils.encode_dss_signature(r, s), doc.signed_data, ec.ECDSA(h))
    except InvalidSignature:
        reasons.append("signature ECDSA invalide")
    return Verification(not reasons, reasons, cert)


# --------------------------------------------------------------------------
# Image decoding
# --------------------------------------------------------------------------


def decode_image(path: str | Path) -> list[bytes]:
    """Return the payloads of the DataMatrix symbols found in an image or PDF.

    2D-Doc payloads come first. Low-resolution crops need upscaling and a few
    binarizers; try a small grid of preprocessing variants and stop at the
    first that decodes.
    """
    if str(path).lower().endswith(".pdf"):
        return _decode_pdf(path)
    from PIL import Image

    return _decode_pil(Image.open(path))


def _decode_pdf(path: str | Path) -> list[bytes]:
    import pypdfium2 as pdfium
    import zxingcpp

    found: list[bytes] = []
    pdf = pdfium.PdfDocument(str(path))
    try:
        # Tax notices typeset the code with a barcode font; rasterised glyphs
        # leave seams between text lines at many zoom levels, so try several.
        for page in list(pdf)[:4]:
            for scale in (6, 5, 4, 7):
                img = page.render(scale=scale).to_pil().convert("L")
                found += [b.bytes for b in zxingcpp.read_barcodes(img) if b.valid]
                if any(p.startswith(b"DC") for p in found):
                    return sorted(set(found), key=lambda p: not p.startswith(b"DC"))
    finally:
        pdf.close()
    return sorted(found, key=lambda p: not p.startswith(b"DC"))


def _decode_pil(im) -> list[bytes]:
    import zxingcpp
    from PIL import Image, ImageOps

    im = im.convert("RGBA")
    bg = Image.new("RGBA", im.size, "white")
    bg.alpha_composite(im)
    gray = bg.convert("L")
    binarizers = (zxingcpp.Binarizer.LocalAverage, zxingcpp.Binarizer.GlobalHistogram)
    for pad in (4, 10):
        padded = ImageOps.expand(gray, pad, 255)
        for scale in (1, 2, 3, 4, 6, 8):
            for resample in (Image.BICUBIC, Image.LANCZOS, Image.NEAREST):
                img = padded.resize((padded.width * scale, padded.height * scale), resample)
                for bz in binarizers:
                    res = zxingcpp.read_barcodes(img, binarizer=bz, return_errors=True, try_denoise=True)
                    good = [b.bytes for b in res if b.valid]
                    if good:
                        return good
    return []
