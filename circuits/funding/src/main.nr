// BLACKOUT funding proof (brief §10.2, M4b).
//
// Statement: "I control notes of `asset` in the ShieldedVault tree with root `root` whose total value is at
// least `threshold`." The total, the notes, their owner and their positions stay private.
//
// The circuit cannot know which roots are real. FundingVerifier (the verifier bound to this proof type in the
// ProofRegistry) only accepts `root` while ShieldedVault.isKnownRoot(root), and FundingCondition re-checks it,
// so a proof over an invented tree never verifies onchain.
//
// It is a point-in-time statement: nothing is locked or nullified, and the notes can be spent afterwards. Use
// escrow when funds must be held. `context` binds the proof to one agreement (no replay across agreements).

use blackout_lib::{assert_gte, DEPTH, note_commitment, owner_of, root_from};

fn main(
    root: pub Field,
    asset: pub Field,
    threshold: pub Field,
    context: pub Field,
    amount: [Field; 2],
    secret: [Field; 2],
    blinding: [Field; 2],
    index: [Field; 2],
    path: [[Field; DEPTH]; 2],
) {
    let _ = context;
    let mut total = 0;
    for i in 0..2 {
        amount[i].assert_max_bit_size::<128>();
        let c = note_commitment(asset, amount[i], owner_of(secret[i]), blinding[i]);
        // A zero-value slot is padding and need not exist.
        let member = root_from(c, index[i], path[i]) == root;
        assert(member | (amount[i] == 0), "membership");
        total += amount[i];
    }
    // The same leaf must not be counted twice.
    assert((index[0] != index[1]) | (amount[1] == 0), "duplicate note");
    threshold.assert_max_bit_size::<128>();
    assert_gte::<130>(total, threshold);
}
