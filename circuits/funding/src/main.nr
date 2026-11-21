// BLACKOUT funding proof (brief §10.2, M4b).
//
// Statement: "I control notes of `asset` in the ShieldedVault tree with root `root` whose total value is at
// least `threshold`." The total, the notes, their owner and their positions stay private.
//
// The circuit cannot know which roots are real. FundingVerifier (the verifier bound to this proof type in the
// ProofRegistry) only accepts `root` while ShieldedVault.isKnownRoot(root), and FundingCondition re-checks it,
// so a proof over an invented tree never verifies onchain.
//
// Nothing is locked: the notes can be spent afterwards. To keep the statement current, the proof reveals each
// counted note's vault nullifier (0 for a padding slot). FundingVerifier rejects the proof if one is already spent
// and FundingCondition stops being met the moment one is spent (INTERNAL_AUDIT BO-06). Revealing the nullifiers
// links this proof to the later spend of the same notes; that is the price of a statement about current funds.
// Use escrow when funds must be held. `context` binds the proof to one agreement (no replay across agreements).

use blackout_lib::{assert_gte, DEPTH, note_commitment, nullifier_of, owner_of, root_from};

fn main(
    root: pub Field,
    asset: pub Field,
    threshold: pub Field,
    context: pub Field,
    nullifiers: pub [Field; 2],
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
        // Padding (zero-value) slots publish 0, so nobody can grief them by spending a matching dummy note.
        let n = if amount[i] == 0 { 0 } else { nullifier_of(secret[i], c, index[i]) };
        assert(nullifiers[i] == n, "nullifier");
        total += amount[i];
    }
    // The same leaf must not be counted twice.
    assert((index[0] != index[1]) | (amount[1] == 0), "duplicate note");
    threshold.assert_max_bit_size::<128>();
    assert_gte::<130>(total, threshold);
}

#[test]
fn test_padding_nullifier_is_zero() {
    let secret = 11;
    let owner = owner_of(secret);
    let c = note_commitment(5, 7, owner, 13);
    let path = [0; DEPTH];
    let root = root_from(c, 0, path);
    let n = nullifier_of(secret, c, 0);
    main(root, 5, 7, 1, [n, 0], [7, 0], [secret, 0], [13, 0], [0, 1], [path, path]);
}

#[test(should_fail_with = "nullifier")]
fn test_wrong_nullifier_fails() {
    let secret = 11;
    let c = note_commitment(5, 7, owner_of(secret), 13);
    let path = [0; DEPTH];
    let root = root_from(c, 0, path);
    main(root, 5, 7, 1, [1, 0], [7, 0], [secret, 0], [13, 0], [0, 1], [path, path]);
}
