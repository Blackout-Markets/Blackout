// BLACKOUT private price-limit proof (brief §10.3, M4c prototype).
//
// Statement: "The limit committed in `commitment` for side `side` and deal `context` is satisfied by `price`."
//   side 0 (buy):  price <= limit      side 1 (sell): price >= limit
// The limit stays private. `price` is public and is matched against an oracle round onchain
// (PriceLimitCondition), so the only thing learned about the limit is the bound the predicate implies
// (buy: limit >= price; sell: limit <= price).
//
// commitment = Poseidon2(DOM_LIMIT, side, limit, context, salt)
// Side and context are inside the commitment, so a commitment cannot be reused for another deal or flipped side.
// Prices are integers in the feed's own decimals and must fit 128 bits.

use blackout_lib::{assert_gte, DOM_LIMIT};
use poseidon::poseidon2::Poseidon2;

pub fn limit_commitment(side: Field, limit: Field, context: Field, salt: Field) -> Field {
    Poseidon2::hash([DOM_LIMIT, side, limit, context, salt], 5)
}

fn main(commitment: pub Field, side: pub Field, price: pub Field, context: pub Field, limit: Field, salt: Field) {
    assert(side * (side - 1) == 0, "side");
    assert(limit_commitment(side, limit, context, salt) == commitment, "commitment");
    if side == 0 {
        assert_gte::<128>(limit, price);
    } else {
        assert_gte::<128>(price, limit);
    }
}

#[test]
fn test_buy_at_or_below_limit() {
    let c = limit_commitment(0, 100, 7, 9);
    main(c, 0, 100, 7, 100, 9);
    main(c, 0, 99, 7, 100, 9);
}

#[test]
fn test_sell_at_or_above_limit() {
    let c = limit_commitment(1, 100, 7, 9);
    main(c, 1, 101, 7, 100, 9);
}

#[test(should_fail)]
fn test_buy_above_limit_fails() {
    let c = limit_commitment(0, 100, 7, 9);
    main(c, 0, 101, 7, 100, 9);
}

#[test(should_fail)]
fn test_side_flip_fails() {
    let c = limit_commitment(0, 100, 7, 9);
    main(c, 1, 101, 7, 100, 9);
}

#[test(should_fail)]
fn test_other_context_fails() {
    let c = limit_commitment(0, 100, 7, 9);
    main(c, 0, 99, 8, 100, 9);
}
