// BLACKOUT agent authorization proof (brief §10.2, M4b).
//
// Statement: "Agent `agent` may perform the action committed in `action_hash`, under a policy signed by the
// principal key with id `principal`." The policy itself (asset, spend limit, expiry) stays private; only the
// fact that this action fits inside it is revealed.
//
// policy        = Poseidon2(DOM_POLICY, agent, asset, max_amount, expiry, salt)   signed (ECDSA) by the principal
// action_hash   = Poseidon2(DOM_ACTION, asset, amount, deadline, context)          computed by the verifier side
//
// The principal signs once, offline, with a secp256k1 key it controls; the agent keeps the signed policy and
// proves each action against it without exposing the limits.

use blackout_lib::{
    assert_gte, DOM_ACTION, DOM_POLICY, key_id, signed_by,
};
use poseidon::poseidon2::Poseidon2;

fn main(
    principal: pub Field,
    agent: pub Field,
    action_hash: pub Field,
    principal_x: [u8; 32],
    principal_y: [u8; 32],
    policy_sig: [u8; 64],
    policy_asset: Field,
    max_amount: Field,
    expiry: Field,
    salt: Field,
    amount: Field,
    deadline: Field,
    context: Field,
) {
    assert(key_id(principal_x, principal_y) == principal, "principal");
    let policy = Poseidon2::hash([DOM_POLICY, agent, policy_asset, max_amount, expiry, salt], 6);
    assert(signed_by(principal_x, principal_y, policy_sig, policy), "policy signature");
    assert(
        Poseidon2::hash([DOM_ACTION, policy_asset, amount, deadline, context], 5) == action_hash,
        "action",
    );
    assert_gte::<128>(max_amount, amount);
    assert_gte::<64>(expiry, deadline);
}
