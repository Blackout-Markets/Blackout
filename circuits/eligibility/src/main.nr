// BLACKOUT eligibility proof (brief §10.2, M4b). Provider-agnostic: any issuer key can be accepted, the
// statement only names the issuer by key id. Development uses a mock issuer (no real KYC rule is encoded).
//
// Statement: "The holder of shielded owner `subject` has a credential of type `cred_type` from issuer `issuer`
// with level >= `min_level`, valid at least until `valid_until`." The level and the expiry stay private
// (selective disclosure: only the predicate result is revealed). Revocation is out of scope for v1.
//
// credential = Poseidon2(DOM_CREDENTIAL, subject, cred_type, level, expiry, salt)   signed (ECDSA) by the issuer

use blackout_lib::{assert_gte, DOM_CREDENTIAL, key_id, owner_of, signed_by};
use poseidon::poseidon2::Poseidon2;

fn main(
    issuer: pub Field,
    subject: pub Field,
    cred_type: pub Field,
    min_level: pub Field,
    valid_until: pub Field,
    context: pub Field,
    issuer_x: [u8; 32],
    issuer_y: [u8; 32],
    sig: [u8; 64],
    subject_secret: Field,
    level: Field,
    expiry: Field,
    salt: Field,
) {
    let _ = context;
    assert(key_id(issuer_x, issuer_y) == issuer, "issuer");
    // The prover is the subject, not just someone holding a copy of the credential.
    assert(owner_of(subject_secret) == subject, "subject");
    let cred = Poseidon2::hash([DOM_CREDENTIAL, subject, cred_type, level, expiry, salt], 6);
    assert(signed_by(issuer_x, issuer_y, sig, cred), "signature");
    assert_gte::<64>(level, min_level);
    assert_gte::<64>(expiry, valid_until);
}
