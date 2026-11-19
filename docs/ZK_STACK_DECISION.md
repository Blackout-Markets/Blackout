# ZK stack decision (T3)

Status: chosen for testnet. Revisit at the security review (see "Open items").

## Decision

Noir 1.0.0 circuits, proved with Barretenberg UltraHonk (bb 6.0.0, `@aztec-foundation/bb.js` 6.0.0), verified on-chain
by the Solidity verifier that `bb write_solidity_verifier -t evm` generates. Poseidon2 from `noir-lang/poseidon` v0.4.0
is the only hash for notes, nullifiers and the commitment tree.

Why:

- No circuit-specific trusted setup. UltraHonk uses a universal KZG reference string (Aztec Ignition), so changing the
  circuit does not need a new ceremony. Groth16 would need one per circuit version.
- EVM verifier is generated, not written by us, and fits under EIP-170 (19,268 bytes runtime).
- Small circuit: 15,551 gates for the full 2-in / 2-out transact, so proving is fast on a laptop and runs in a browser.
- One toolchain for circuit, prover and verifier, kept in lockstep by `bbup` (nargo 1.0.0 resolves to bb 6.0.0).
- The vault contract performs no hashing. The proof shows the root transition, so Poseidon2 is never reimplemented
  in Solidity or TypeScript (the SDK calls the same Barretenberg implementation; vectors in tests).

## Benchmarks

Measured 2026-11-19 on Apple M1 Pro (8 cores), Chrome, `apps/web` dev server. Circuit: `circuits/transact`.

| Metric | Value | Source |
| --- | --- | --- |
| Circuit size | 15,551 gates (2^14 rows) | `bb gates` |
| Proof size | 8,000 bytes (8,932 bytes calldata incl. args) | `contracts/test/fixtures/shielded.json` |
| Public inputs | 11 | circuit `main` |
| Prove, Node, native bb backend | 190 to 320 ms | `pnpm --filter @blackout/shielded fixtures` |
| Prove, browser, WASM, 1 thread, worker | 700 to 840 ms | `/vault` page |
| Verify, browser | ~170 ms | `/vault` page |
| Prover load, browser | 0.6 to 3 s (WASM compile + 4 MB SRS, first load slower) | `/vault` page |
| `verify()` gas, standard verifier | 2,180,938 | `forge test --gas-report` |
| `verify()` gas, `--optimized` verifier | 664,148 | same tests, swapped verifier |
| `transact` gas, end to end on anvil | 3.59M to 3.64M | `pnpm --filter @blackout/shielded demo` |
| Verifier runtime size | 19,268 bytes (standard), 16,762 bytes (optimized) | `forge build --sizes` |
| Trusted setup | universal KZG SRS, no per-circuit ceremony | |

Note: in Node, `Barretenberg.new()` uses the native bb binary when it is installed, so the Node figures are native,
not WASM.

Not measured yet: a real phone. DevTools CPU throttling does not slow down Web Workers, so it cannot stand in for one.
Multi-threaded browser proving: bb.js spawns nested thread workers that Turbopack does not bootstrap, so the page uses
the single-threaded in-process WASM backend inside one app worker.

## Alternatives considered

Numbers for these were not measured in this repo; the comparison is on properties.

| | Noir + UltraHonk (chosen) | Circom + Groth16 | Halo 2 |
| --- | --- | --- | --- |
| Trusted setup | universal SRS | per circuit, new ceremony per change | none with IPA; KZG variant for cheap EVM verification needs a universal SRS |
| EVM verification | generated Solidity, ~2.2M gas (0.66M optimized) | smallest proofs and cheapest verification of the three | needs a separate verifier generator; heavier tooling |
| Developer tooling | one language, nargo + bb, Solidity verifier built in | mature (Tornado lineage), but circuits in a lower-level DSL | Rust-only circuits, steeper curve |
| Browser proving | bb.js WASM | snarkjs WASM | possible, less packaged |
| Audit surface | Noir compiler, bb prover/verifier, generated verifier | circom compiler, snarkjs, ceremony | halo2 crates and verifier generator |

Halo 2 was not chosen: the Zcash lineage is attractive, but EVM verification and tooling are materially worse for
this project (brief §9.4 forbids choosing it for branding).

## Open items for the security review

1. Standard vs `--optimized` verifier: optimized is 3.3x cheaper and passes the same 19 tests, but is newer
   hand-tuned assembly. Pick after review.
2. Pin and record exact versions (nargo 1.0.0, bb 6.0.0, poseidon v0.4.0) in the audit scope. Any upgrade means
   regenerating `TransactVerifier.sol` and the fixtures.
3. Insertion is proved against the current root, so two users proving at the same time race: the second must
   re-prove. Acceptable for testnet; a sequencer or batched insertion removes it later.
4. Multi-threaded browser proving once the nested-worker bundling issue is solved.
