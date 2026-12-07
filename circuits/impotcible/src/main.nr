// impotcible: prove, without revealing it, that a French tax notice 2D-Doc
// signed by the DGFiP states an amount >= threshold for a given year.
//
// Private inputs: the raw signed 2D-Doc message and its ECDSA signature.
// Public inputs:  the signer's public key (checked by the verifier against the
//                 ANTS trust list), a hash of the user's statement, which
//                 amount field is checked, the threshold, an optional
//                 domain for the pseudonymous identifier, and the creation
//                 time chosen by the prover (its clock: not a trusted time,
//                 but bound to the proof so holders cannot change it).
// Public outputs: year of the income, signature date, pseudonymous ID.

use poseidon::poseidon2::Poseidon2;
use bignum::BigNum;
use bigcurve::curves::secp256r1::{Secp256r1_Fq, Secp256r1_Fr};
use noir_ecdsa::ecdsa::verify_secp256r1_ecdsa;

// ECDSA P-256 in Noir code (emulated field arithmetic): ProveKit does not
// lower the EcdsaSecp256r1 black box.
fn verify_p256(px: [u8; 32], py: [u8; 32], signature: [u8; 64], digest: [u8; 32]) -> bool {
    let mut r = [0; 32];
    let mut s = [0; 32];
    for i in 0..32 {
        r[i] = signature[i];
        s[i] = signature[32 + i];
    }
    verify_secp256r1_ecdsa(
        Secp256r1_Fq::from_be_bytes(px),
        Secp256r1_Fq::from_be_bytes(py),
        digest,
        (Secp256r1_Fr::from_be_bytes(r), Secp256r1_Fr::from_be_bytes(s)),
    )
}

global MAX_LEN: u32 = 400; // covers every field at its maximum length
global HEADER_LEN: u32 = 26; // 2D-Doc v04 header
global GS: u8 = 0x1D;

// Perimeter 01, tags "40".."4Z", indexed by the tag's second character
// (0-9 -> 0..9, A-Z -> 10..35). FIXED_LEN > 0: fixed-length field (no GS).
// FIXED_LEN == 0: variable-length field of at most MAX_VAR_LEN bytes, ended by
// GS, by the end of the message, or by reaching its maximum length.
global FIXED_LEN: [u32; 36] = [
    13, 0, 0, 0, 13, 4, 0, 13, 0, 13, // 40..49
    8, 8, 8, 0, 0, 15, 0, 0, 0, 0, // 4A..4J
    0, 0, 0, 0, 0, 5, 0, 0, 4, 0, // 4K..4T
    0, 0, 0, 0, 0, 0, // 4U..4Z
];
global MAX_VAR_LEN: [u32; 36] = [
    0, 12, 38, 5, 0, 0, 38, 0, 38, 0, // 40..49
    0, 0, 0, 12, 12, 0, 38, 77, 12, 12, // 4A..4J
    38, 38, 3, 38, 38, 0, 32, 30, 0, 30, // 4K..4T
    38, 10, 10, 10, 155, 10, // 4U..4Z
];

// Tag indices (second character) of the fields read by the circuit.
global TAG_YEAR: u32 = 5; // 45 Année des revenus
global TAG_FISCAL_ID: u32 = 7; // 47 Numéro fiscal du déclarant 1

// States of the field parser.
global EXPECT_TAG1: u8 = 0;
global EXPECT_TAG2: u8 = 1;
global IN_FIXED: u8 = 2;
global IN_VAR: u8 = 3;

fn char_index(c: u8) -> u32 {
    let is_digit = (c >= 48) & (c <= 57);
    let is_upper = (c >= 65) & (c <= 90);
    assert(is_digit | is_upper, "invalid tag character");
    if is_digit {
        (c - 48) as u32
    } else {
        (c - 55) as u32
    }
}

fn hex_value(c: u8) -> u32 {
    let is_digit = (c >= 48) & (c <= 57);
    let is_upper = (c >= 65) & (c <= 70);
    assert(is_digit | is_upper, "invalid hex digit");
    if is_digit {
        (c - 48) as u32
    } else {
        (c - 55) as u32
    }
}

fn digit(c: u8) -> u8 {
    assert((c >= 48) & (c <= 57), "expected a digit");
    c - 48
}

struct Extracted {
    amount: u64,
    year: u32,
    fiscal_id: Field,
}

// Walks the message once, byte by byte, so that every field boundary is
// derived from the format itself: a prover cannot point at a "41..." substring
// that sits inside another field's value.
fn parse_fields(msg: [u8; MAX_LEN], msg_len: u32, amount_tag: u32) -> Extracted {
    let mut state = EXPECT_TAG1;
    let mut tag: u32 = 0;
    let mut remaining: u32 = 0;

    let mut amount: u64 = 0;
    let mut amount_seen: u32 = 0;
    let mut year: u32 = 0;
    let mut year_seen: u32 = 0;
    let mut fiscal_id: Field = 0;
    let mut fiscal_seen: u32 = 0;

    for i in HEADER_LEN..MAX_LEN {
        if i < msg_len {
            let c = msg[i];
            if state == EXPECT_TAG1 {
                assert(c == 52, "only fiscal fields (4x) are accepted"); // '4'
                state = EXPECT_TAG2;
            } else if state == EXPECT_TAG2 {
                tag = char_index(c);
                let fixed = FIXED_LEN[tag];
                let maxv = MAX_VAR_LEN[tag];
                assert((fixed != 0) | (maxv != 0), "unknown field tag");
                if tag == amount_tag {
                    amount_seen += 1;
                }
                if tag == TAG_YEAR {
                    year_seen += 1;
                }
                if tag == TAG_FISCAL_ID {
                    fiscal_seen += 1;
                }
                if fixed != 0 {
                    state = IN_FIXED;
                    remaining = fixed;
                } else {
                    state = IN_VAR;
                    remaining = maxv;
                }
            } else {
                let mut is_value_byte = true;
                if state == IN_VAR {
                    if c == GS {
                        is_value_byte = false;
                        state = EXPECT_TAG1;
                    }
                }
                if is_value_byte {
                    if tag == amount_tag {
                        amount = amount * 10 + digit(c) as u64;
                    }
                    if tag == TAG_YEAR {
                        year = year * 10 + digit(c) as u32;
                    }
                    if tag == TAG_FISCAL_ID {
                        fiscal_id = fiscal_id * 10 + digit(c) as Field;
                    }
                    remaining -= 1;
                    if remaining == 0 {
                        state = EXPECT_TAG1;
                    }
                }
            }
        }
    }
    // The message may only end between fields or inside a variable field.
    assert((state == EXPECT_TAG1) | (state == IN_VAR), "truncated field");
    assert(amount_seen == 1, "amount field must appear exactly once");
    assert(year_seen == 1, "year field must appear exactly once");
    assert(fiscal_seen == 1, "fiscal number must appear exactly once");
    Extracted { amount, year, fiscal_id }
}

fn main(
    // private
    msg: [u8; MAX_LEN],
    msg_len: u32,
    signature: [u8; 64],
    // public
    pubkey_x: pub [u8; 32],
    pubkey_y: pub [u8; 32],
    statement_hash: pub Field,
    amount_tag: pub u8,
    threshold: pub u64,
    domain_hash: pub Field,
    created_at: pub u64, // Unix seconds, from the prover's clock
    created_zone: pub Field, // hash of the prover's "UTC offset + time zone name"
) -> pub (u32, u32, Field) {
    assert(msg_len <= MAX_LEN, "message too long");
    assert(msg_len > HEADER_LEN, "message too short");

    // 1. The DGFiP signed this exact message.
    let digest = sha256::sha256_var(msg, msg_len);
    assert(
        verify_p256(pubkey_x, pubkey_y, signature, digest),
        "invalid 2D-Doc signature",
    );

    // 2. It is a v04 income tax notice: document type 04 (notices up to 2024)
    //    or 28 ("Avis IR V2", from 2025), perimeter 01.
    assert((msg[0] == 68) & (msg[1] == 67) & (msg[2] == 48) & (msg[3] == 52), "not a 2D-Doc v04"); // "DC04"
    let type_04 = (msg[20] == 48) & (msg[21] == 52);
    let type_28 = (msg[20] == 50) & (msg[21] == 56);
    assert(type_04 | type_28, "not an income tax notice (type 04 or 28)");
    assert((msg[22] == 48) & (msg[23] == 49), "unexpected perimeter");
    let signature_date = (hex_value(msg[16]) << 12)
        | (hex_value(msg[17]) << 8)
        | (hex_value(msg[18]) << 4)
        | hex_value(msg[19]);

    // 3. Read the requested amount, the year and the taxpayer number.
    let tag = char_index(amount_tag);
    assert(FIXED_LEN[tag] == 0, "amount field must be a variable numeric field");
    let data = parse_fields(msg, msg_len, tag);
    assert(data.amount >= threshold, "amount below threshold");

    // 4. The statement and the creation time are bound through the public
    //    inputs; these keep the compiler from flagging them as unused.
    assert(statement_hash == statement_hash);
    assert(created_at == created_at);
    assert(created_zone == created_zone);

    // 5. Pseudonymous identifier: one per taxpayer and domain, or 0.
    let nullifier = if domain_hash == 0 {
        0
    } else {
        Poseidon2::hash([data.fiscal_id, domain_hash], 2)
    };

    (data.year, signature_date, nullifier)
}
