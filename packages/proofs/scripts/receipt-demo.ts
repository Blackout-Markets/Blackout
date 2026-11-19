/**
 * T4 receipt demo against a local chain: proof registered -> agreement gated by it -> finalize -> receipt -> verify.
 *
 *   anvil &
 *   (cd contracts && LOCAL_TEST_TOKEN=yes forge script script/DeployShielded.s.sol --rpc-url $RPC --broadcast ...)
 *   (cd contracts && ASSETS=<testToken> forge script script/DeployT1.s.sol --rpc-url $RPC --broadcast ...)
 *   RPC_URL=http://127.0.0.1:8545 DEMO_PRIVATE_KEY=0x… pnpm --filter @blackout/proofs demo
 *
 * The proof is the real UltraHonk proof of fixture tx 0 (contracts/test/fixtures/shielded.json). Its public inputs
 * are rebuilt offline: the registry checks the proof, not vault state. Local chain only.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  decodeFunctionData,
  encodeAbiParameters,
  http,
  keccak256,
  parseAbi,
  parseAbiItem,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import {
  AGREEMENT_ENGINE_ABI,
  buildReceipt,
  PROOF_REGISTRY_ABI,
  proofConditionParams,
  proofTypeId,
  publicSignalsHash,
  verifyReceipt,
} from "../src";

const LOCAL = 31337;
const FIELD = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
const EMPTY_ROOT = "0x1c8c3ca0b3a3d75850fcd4dc7bf1e3445cd0cfff3ca510630fd90b47e8a24755" as Hex;

const here = dirname(fileURLToPath(import.meta.url));
const rpc = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const pk = process.env.DEMO_PRIVATE_KEY as Hex | undefined;
if (!pk) throw new Error("set DEMO_PRIVATE_KEY (test key only)");
const pub = createPublicClient({ transport: http(rpc) });
const chainId = await pub.getChainId();
if (chainId !== LOCAL) throw new Error("receipt demo is local-only (fixture proof is bound to chain 31337)");
const account = privateKeyToAccount(pk);
const chain = {
  id: chainId,
  name: "anvil",
  nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [rpc] } },
};
const wallet = createWalletClient({ account, chain, transport: http(rpc) });
const dep = (f: string) => JSON.parse(readFileSync(resolve(here, "../../../contracts/deployments", f), "utf8"));
const t1 = dep(`chain-${chainId}.json`);
const t3 = dep(`shielded-chain-${chainId}.json`);
const contracts = {
  escrow: t1.BilateralEscrow as Address,
  engine: t1.AgreementEngine as Address,
  proofRegistry: t3.ProofRegistry as Address,
  proofCondition: t3.ProofCondition as Address,
  fromBlock: BigInt(Math.min(t1.deployBlock ?? 0, t3.deployBlock ?? 0)),
};
const token = t3.testToken as Address;

async function send(address: Address, abi: readonly unknown[], functionName: string, args: unknown[]) {
  const hash = await wallet.writeContract({ address, abi: abi as never, functionName: functionName as never, args: args as never, chain, account });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${functionName} reverted`);
  return hash;
}

// 1 public inputs of fixture tx 0, rebuilt exactly as ShieldedVault.transact builds them
const fx = JSON.parse(readFileSync(resolve(here, "../../../contracts/test/fixtures/shielded.json"), "utf8"));
const vaultAbi = parseAbi([
  "struct Proof { bytes proof; bytes32 root; bytes32 postRoot; bytes32[2] nullifiers; bytes32[2] commitments; }",
  "struct ExtData { address recipient; int256 extAmount; address token; bytes encryptedOutput1; bytes encryptedOutput2; }",
  "function transact(Proof p, ExtData e)",
]);
const { args } = decodeFunctionData({ abi: vaultAbi, data: fx.txs[0].calldata as Hex });
const [p, e] = args as unknown as [
  { proof: Hex; root: Hex; postRoot: Hex; nullifiers: readonly [Hex, Hex]; commitments: readonly [Hex, Hex] },
  { recipient: Address; extAmount: bigint; token: Address; encryptedOutput1: Hex; encryptedOutput2: Hex },
];
const extDataHash = BigInt(
  keccak256(
    encodeAbiParameters(
      [
        { type: "uint256" },
        { type: "address" },
        {
          type: "tuple",
          components: [
            { name: "recipient", type: "address" },
            { name: "extAmount", type: "int256" },
            { name: "token", type: "address" },
            { name: "encryptedOutput1", type: "bytes" },
            { name: "encryptedOutput2", type: "bytes" },
          ],
        },
      ],
      [BigInt(fx.chainId), fx.vault, e],
    ),
  ),
) % FIELD;
const b32 = (x: bigint) => ("0x" + x.toString(16).padStart(64, "0")) as Hex;
const pi: Hex[] = [
  p.root,
  EMPTY_ROOT,
  p.postRoot,
  b32(0n),
  b32(e.extAmount),
  b32(BigInt(e.token)),
  b32(extDataHash),
  ...p.nullifiers,
  ...p.commitments,
];
const typeId = proofTypeId("SHIELDED_TRANSACT");
const psh = publicSignalsHash(pi);
console.log(`chain ${chainId}\nregistry ${contracts.proofRegistry}\nengine   ${contracts.engine}\n`);

// 2 allowlist the proof condition (deployer owns the local factory) and fund the payer
const factoryAbi = parseAbi(["function setCondition(address,bool)", "function isCondition(address) view returns (bool)"]);
if (!(await pub.readContract({ address: t1.SettlementFactory, abi: factoryAbi, functionName: "isCondition", args: [contracts.proofCondition] }))) {
  await send(t1.SettlementFactory, factoryAbi, "setCondition", [contracts.proofCondition, true]);
}
const erc = parseAbi(["function mint(address,uint256)", "function approve(address,uint256) returns (bool)"]);
await send(token, erc, "mint", [account.address, 500_000_000n]);
await send(token, erc, "approve", [contracts.engine, 500_000_000n]);

// 3 agreement gated by the proof
const payee = "0x000000000000000000000000000000000000c0de" as Address;
const agreement = {
  payer: account.address,
  payee,
  asset: token,
  amount: 500_000_000n,
  deadline: BigInt(Math.floor(Date.now() / 1000) + 86_400),
  salt: keccak256(`0x${Date.now().toString(16).padStart(16, "0")}`),
  conditions: [{ module: contracts.proofCondition, params: proofConditionParams(typeId, psh) }],
};
const createHash = await send(contracts.engine, AGREEMENT_ENGINE_ABI, "create", [agreement]);
const created = await pub.getTransactionReceipt({ hash: createHash });
const statusLog = await pub.getLogs({
  event: parseAbiItem("event StatusChanged(bytes32 indexed settlementId, uint8 from, uint8 to)"),
  blockHash: created.blockHash,
});
const settlementId = statusLog[0]!.args.settlementId as Hex;
console.log(`agreement ${settlementId}`);

try {
  await pub.simulateContract({ address: contracts.engine, abi: AGREEMENT_ENGINE_ABI, functionName: "finalize", args: [settlementId, agreement], account });
  throw new Error("finalize should be refused before the proof exists");
} catch (err) {
  if (err instanceof Error && err.message.startsWith("finalize should")) throw err;
  console.log("finalize    refused: proof not registered ✓");
}

// 4 submit the real proof, then settle
await send(contracts.proofRegistry, PROOF_REGISTRY_ABI, "submit", [typeId, p.proof, pi, p.commitments[0], 0n]);
console.log("proof       verified by HonkVerifier, recorded ✓");
await send(contracts.engine, AGREEMENT_ENGINE_ABI, "finalize", [settlementId, agreement]);
console.log("finalize    settled ✓\n");

// 5 receipt, rebuilt from chain data only, then verified; a tampered claim must fail
const receipt = await buildReceipt(pub, contracts, settlementId);
console.log(JSON.stringify(receipt, null, 2));
const v = await verifyReceipt(pub, contracts, receipt);
if (!v.ok) throw new Error(`verifyReceipt failed: ${v.mismatches.join(", ")}`);
const forged = await verifyReceipt(pub, contracts, { ...receipt, verifiedProofs: [], conditionCount: 0 });
if (forged.ok) throw new Error("tampered receipt passed");
console.log(`\nverifyReceipt  ok ✓   tampered claim rejected on: ${forged.mismatches.join(", ")} ✓`);
