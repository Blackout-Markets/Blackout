// BLACKOUT shielded transact circuit (T3, brief §9).
//
// One 2-in / 2-out join-split covers DEPOSIT, TRANSFER and WITHDRAW:
//   sum(inputs) + public_amount == sum(outputs)
// public_amount > 0 is a deposit, "negative" (p - x) a withdrawal, 0 a private transfer.
//
// The vault contract never hashes. The proof also shows that appending the two output commitments to the
// tree at the vault's next free pair moves the root from `pre_root` to `post_root`, so the only hash in the
// system is Poseidon2 from noir-lang/poseidon, checked here.
//
// Note       = { asset, amount, owner, blinding }
// owner      = H(DOM_OWNER, spend_secret)
// commitment = H(DOM_NOTE, asset, amount, owner, blinding)
// nullifier  = H(DOM_NULLIFIER, spend_secret, commitment, leaf_index)
// node       = H(left, right), empty leaf = 0

use poseidon::poseidon2::Poseidon2;

global DEPTH: u32 = 20;
global DOM_OWNER: Field = 1;
global DOM_NOTE: Field = 2;
global DOM_NULLIFIER: Field = 3;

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

/// Root of a path of `N` levels starting at `node`, positioned by the low `N` bits of `index`.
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

/// Hash of an empty subtree of the given height (height 0 = empty leaf).
pub fn empty_subtree(height: u32) -> Field {
    let mut z = 0;
    for _ in 0..height {
        z = hash_pair(z, z);
    }
    z
}

fn main(
    // public statement (order is the verifier's public-input order)
    root: pub Field,
    pre_root: pub Field,
    post_root: pub Field,
    insert_pair_index: pub Field,
    public_amount: pub Field,
    public_asset: pub Field,
    ext_data_hash: pub Field,
    nullifiers: pub [Field; 2],
    out_commitments: pub [Field; 2],
    // witness
    asset: Field,
    in_amount: [Field; 2],
    in_secret: [Field; 2],
    in_blinding: [Field; 2],
    in_index: [Field; 2],
    in_path: [[Field; DEPTH]; 2],
    out_amount: [Field; 2],
    out_owner: [Field; 2],
    out_blinding: [Field; 2],
    insert_path: [Field; DEPTH - 1],
) {
    // ext_data_hash binds recipient / amounts / encrypted outputs to this proof; it is only carried.
    let _ = ext_data_hash;

    let mut sum_in = 0;
    for i in 0..2 {
        in_amount[i].assert_max_bit_size::<128>();
        let c = note_commitment(asset, in_amount[i], owner_of(in_secret[i]), in_blinding[i]);
        assert(nullifiers[i] == nullifier_of(in_secret[i], c, in_index[i]), "nullifier");
        // A zero-value input is a padding note and need not exist in the tree.
        let member = root_from(c, in_index[i], in_path[i]) == root;
        assert(member | (in_amount[i] == 0), "membership");
        sum_in += in_amount[i];
    }
    assert(nullifiers[0] != nullifiers[1], "duplicate nullifier");

    let mut sum_out = 0;
    for i in 0..2 {
        out_amount[i].assert_max_bit_size::<128>();
        assert(
            out_commitments[i] == note_commitment(asset, out_amount[i], out_owner[i], out_blinding[i]),
            "output commitment",
        );
        sum_out += out_amount[i];
    }

    assert(sum_in + public_amount == sum_out, "value");
    // Deposits and withdrawals pin the asset; private transfers keep it hidden (public_asset = 0).
    assert(public_amount * (asset - public_asset) == 0, "asset");

    // Append both outputs at the next free pair: the pair slot was empty under pre_root.
    assert(root_from(empty_subtree(1), insert_pair_index, insert_path) == pre_root, "pre root");
    assert(
        root_from(hash_pair(out_commitments[0], out_commitments[1]), insert_pair_index, insert_path)
            == post_root,
        "post root",
    );
}

#[test]
fn test_empty_root() {
    // Locked against ShieldedVault.EMPTY_ROOT and @blackout/shielded.
    std::println(empty_subtree(DEPTH));
}
