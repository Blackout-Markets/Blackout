// Shared primitives for the M4b proof circuits (funding, agent authorization, eligibility).
//
// Note, owner and tree hashing are byte-for-byte the transact circuit's (circuits/transact), so a funding proof
// talks about the same notes and the same ShieldedVault roots. Transact keeps its own copy to leave its
// generated verifier untouched.

use poseidon::poseidon2::Poseidon2;

pub global DEPTH: u32 = 20;
pub global DOM_OWNER: Field = 1;
pub global DOM_NOTE: Field = 2;
// Same value and formula as circuits/transact (which keeps its own copy so its verifier is untouched).
pub global DOM_NULLIFIER: Field = 3;
pub global DOM_POLICY: Field = 4;
pub global DOM_ACTION: Field = 5;
pub global DOM_CREDENTIAL: Field = 6;
pub global DOM_KEY: Field = 7;
pub global DOM_LIMIT: Field = 8;

pub fn owner_of(spend_secret: Field) -> Field {
    Poseidon2::hash([DOM_OWNER, spend_secret], 2)
}

pub fn note_commitment(asset: Field, amount: Field, owner: Field, blinding: Field) -> Field {
    Poseidon2::hash([DOM_NOTE, asset, amount, owner, blinding], 5)
}

pub fn nullifier_of(spend_secret: Field, commitment: Field, leaf_index: Field) -> Field {
    Poseidon2::hash([DOM_NULLIFIER, spend_secret, commitment, leaf_index], 4)
}

pub fn hash_pair(left: Field, right: Field) -> Field {
    Poseidon2::hash([left, right], 2)
}

pub fn root_from<let N: u32>(node: Field, index: Field, path: [Field; N]) -> Field {
    let bits: [bool; N] = index.to_le_bits();
    let mut cur = node;
    for i in 0..N {
        cur = if !bits[i] {
            hash_pair(cur, path[i])
        } else {
            hash_pair(path[i], cur)
        };
    }
    cur
}

/// 32 big-endian bytes as two 128-bit limbs (hi, lo). Both fit the field, so the packing is injective.
pub fn limbs(b: [u8; 32]) -> (Field, Field) {
    let mut hi: Field = 0;
    let mut lo: Field = 0;
    for i in 0..16 {
        hi = hi * 256 + b[i] as Field;
        lo = lo * 256 + b[i + 16] as Field;
    }
    (hi, lo)
}

/// Public id of a secp256k1 key: Poseidon2(DOM_KEY, x_hi, x_lo, y_hi, y_lo). Issuers and principals are
/// referred to by this id so a statement carries one field instead of 64 key bytes.
pub fn key_id(x: [u8; 32], y: [u8; 32]) -> Field {
    let (xh, xl) = limbs(x);
    let (yh, yl) = limbs(y);
    Poseidon2::hash([DOM_KEY, xh, xl, yh, yl], 5)
}

/// ECDSA-secp256k1 over the 32-byte big-endian encoding of a field element (raw digest, no prefix).
pub fn signed_by(x: [u8; 32], y: [u8; 32], sig: [u8; 64], digest: Field) -> bool {
    let msg: [u8; 32] = digest.to_be_bytes();
    std::ecdsa_secp256k1::verify_signature(x, y, sig, msg)
}

/// a >= b for values already known to fit `BITS` bits (the difference must not wrap).
pub fn assert_gte<let BITS: u32>(a: Field, b: Field) {
    a.assert_max_bit_size::<BITS>();
    b.assert_max_bit_size::<BITS>();
    // If b > a, a - b wraps to ~p, far wider than BITS bits.
    (a - b).assert_max_bit_size::<BITS>();
}

#[test]
fn test_gte() {
    assert_gte::<64>(5, 5);
    assert_gte::<64>(6, 5);
}

#[test(should_fail)]
fn test_gte_fails() {
    assert_gte::<64>(4, 5);
}
