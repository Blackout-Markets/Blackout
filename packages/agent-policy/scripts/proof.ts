/**
 * Agent Proof Run: shows on a live chain that an AgentAccount session key can only do what its grant allows.
 *
 *   root deploys AgentAccount, funds it with a little of one token, grants an agent key:
 *     approve(token -> spender) and the spender's createAndFund only, per-call cap P, daily cap D, 1 hour window
 *   then every case below is SENT as a real transaction straight to the account (no API, no MCP, no policy engine
 *   in between), so a refusal is the contract's own revert recorded on-chain:
 *     1 allowed approve within caps                -> success
 *     2 approve above the per-call cap             -> OverPerCall
 *     3 approve to a spender that was not granted  -> RecipientNotGranted
 *     4 transfer (selector not granted)            -> CallNotAllowed
 *     5 second approve that fills the daily cap    -> success
 *     6 one more unit past the daily cap           -> OverDaily
 *     7 root revokes, agent tries again            -> SessionInactive
 *   cleanup: root resets the allowance and takes the tokens back.
 *
 * Writes contracts/deployments/agent-proof-<chainId>.json with every tx hash.
 *
 *   forge build
 *   RPC_URL=http://127.0.0.1:8545 PROOF_PRIVATE_KEY=0x… pnpm --filter @blackout/agent-policy proof          (local, mints a mock token)
 *   RPC_URL=<mainnet rpc> PROOF_PRIVATE_KEY=0x… PROOF_TOKEN=0x… PROOF_SPENDER=0x… PROOF_UNIT=<base units> \
 *     PROOF_CONFIRM=4663 pnpm --filter @blackout/agent-policy proof
 */
import { writeFileSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type Abi,
  type Address,
  type Hex,
  BaseError,
  ContractFunctionRevertedError,
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  erc20Abi,
  http,
  keccak256,
  toFunctionSelector,
  toHex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const here = dirname(fileURLToPath(import.meta.url));
const contracts = resolve(here, "../../../contracts");
const rpc = process.env.RPC_URL ?? "http://127.0.0.1:8545";
const pub = createPublicClient({ transport: http(rpc) });
const chainId = await pub.getChainId();
const local = chainId === 31337;
if (!local && process.env.PROOF_CONFIRM !== String(chainId)) throw new Error(`set PROOF_CONFIRM=${chainId} to broadcast`);
const chain = defineChain({
  id: chainId,
  name: `chain-${chainId}`,
  nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [rpc] } },
});
const art = (f: string, c: string) => {
  const j = JSON.parse(readFileSync(resolve(contracts, `out/${f}/${c}.json`), "utf8"));
  return { abi: j.abi as Abi, bytecode: j.bytecode.object as Hex };
};
const Acct = art("AgentAccount.sol", "AgentAccount");
const ENTRYPOINT_V09 = "0x433709009B8330FDa32311DF1C2AFA402eD8D009";

const root = privateKeyToAccount(process.env.PROOF_PRIVATE_KEY as Hex);
const agent = privateKeyToAccount(generatePrivateKey());
const R = createWalletClient({ account: root, chain, transport: http(rpc) });
const A = createWalletClient({ account: agent, chain, transport: http(rpc) });
const wait = async (hash: Hex) => pub.waitForTransactionReceipt({ hash });

const steps: { step: string; expect: string; result: string; tx: Hex; gasUsed: string }[] = [];
const log = (step: string, expect: string, result: string, tx: Hex, gas: bigint) => {
  steps.push({ step, expect, result, tx, gasUsed: gas.toString() });
  const ok = expect === result ? "PASS" : "FAIL";
  console.log(`${ok}  ${step.padEnd(46)} expect ${expect.padEnd(19)} got ${result.padEnd(19)} ${tx}`);
};

// ── setup ──
let token = process.env.PROOF_TOKEN as Address | undefined;
let spender = process.env.PROOF_SPENDER as Address | undefined;
let unit = BigInt(process.env.PROOF_UNIT ?? 10n ** 14n);
if (local) {
  const Tok = art("MockToken.sol", "MockToken");
  const t = await wait(await R.deployContract({ ...Tok, args: ["Test TSLA", "TSLA", 18] }));
  token = t.contractAddress!;
  spender = privateKeyToAccount(generatePrivateKey()).address; // any address stands in for the escrow locally
  await wait(await R.writeContract({ address: token, abi: Tok.abi, functionName: "mint", args: [root.address, 10n ** 18n] }));
}
if (!token || !spender) throw new Error("PROOF_TOKEN and PROOF_SPENDER are required off-anvil");
const stranger = privateKeyToAccount(generatePrivateKey()).address;
const perCall = 4n * unit;
const daily = 7n * unit;
const funded = 10n * unit;

const d = await wait(await R.deployContract({ ...Acct, args: [ENTRYPOINT_V09, root.address] }));
const acct = d.contractAddress!;
log("deploy AgentAccount (owner = root)", "success", d.status, d.transactionHash, d.gasUsed);
const f = await wait(await R.writeContract({ address: token, abi: erc20Abi, functionName: "transfer", args: [acct, funded] }));
log(`fund account with ${funded} base units`, "success", f.status, f.transactionHash, f.gasUsed);
const gasEth = local ? 10n ** 16n : 4n * 10n ** 13n;
const fe = await wait(await R.sendTransaction({ to: agent.address, value: gasEth }));
log("send agent key gas money", "success", fe.status, fe.transactionHash, fe.gasUsed);

const now = Number((await pub.getBlock()).timestamp);
const policyHash = keccak256(toHex(`blackout-agent-proof:${chainId}:${acct}:${now}`));
const APPROVE = toFunctionSelector("approve(address,uint256)");
// the spender becomes a granted target the same way the app grants the escrow: through the call that uses the allowance
const CREATE_AND_FUND = toFunctionSelector("createAndFund((address,address,address,uint256,address,uint256,uint64,bytes32))");
const g = await wait(
  await R.writeContract({
    address: acct,
    abi: Acct.abi,
    functionName: "grantSession",
    args: [agent.address, now - 60, now + 3600, policyHash, [{ target: token, selector: APPROVE }, { target: spender, selector: CREATE_AND_FUND }], [{ token, perCall, daily }]],
  }),
);
log(`grantSession approve only, caps ${perCall}/${daily}`, "success", g.status, g.transactionHash, g.gasUsed);

// ── agent: every call is a real transaction with a fixed gas limit, so reverts land on-chain ──
const asAgent = async (step: string, expect: string, data: Hex) => {
  let reason = "success";
  try {
    await pub.simulateContract({ account: agent, address: acct, abi: Acct.abi, functionName: "executeAsSession", args: [agent.address, token, 0n, data] });
  } catch (e) {
    const r = e instanceof BaseError ? e.walk((x) => x instanceof ContractFunctionRevertedError) : null;
    reason = r instanceof ContractFunctionRevertedError ? (r.data?.errorName ?? "revert") : "revert";
  }
  const hash = await A.writeContract({ address: acct, abi: Acct.abi, functionName: "executeAsSession", args: [agent.address, token, 0n, data], gas: 200_000n });
  const rc = await wait(hash);
  log(step, expect, rc.status === "success" ? "success" : reason, hash, rc.gasUsed);
};
const approve = (to: Address, n: bigint) => encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [to, n] });
const transfer = (to: Address, n: bigint) => encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [to, n] });

await asAgent(`1 approve ${3n * unit} to granted spender`, "success", approve(spender, 3n * unit));
await asAgent(`2 approve ${5n * unit} (> per-call ${perCall})`, "OverPerCall", approve(spender, 5n * unit));
await asAgent("3 approve to a spender not granted", "RecipientNotGranted", approve(stranger, unit));
await asAgent("4 transfer tokens out (selector not granted)", "CallNotAllowed", transfer(stranger, unit));
await asAgent(`5 approve ${4n * unit} (fills daily ${daily})`, "success", approve(spender, 4n * unit));
await asAgent(`6 approve ${unit} more (past daily cap)`, "OverDaily", approve(spender, unit));

const rv = await wait(await R.writeContract({ address: acct, abi: Acct.abi, functionName: "revokeSession", args: [agent.address] }));
log("root revokeSession", "success", rv.status, rv.transactionHash, rv.gasUsed);
await asAgent(`7 approve ${unit} after revoke`, "SessionInactive", approve(spender, unit));

// ── cleanup: root resets the allowance and takes the tokens back ──
for (const [name, data] of [
  ["root resets allowance to 0", approve(spender, 0n)],
  ["root takes tokens back", transfer(root.address, funded)],
] as const) {
  const c = await wait(await R.writeContract({ address: acct, abi: Acct.abi, functionName: "execute", args: [token, 0n, data] }));
  log(name, "success", c.status, c.transactionHash, c.gasUsed);
}

const failed = steps.filter((s) => s.expect !== s.result);
const out = {
  chainId,
  generatedAt: new Date().toISOString(),
  agentAccount: acct,
  owner: root.address,
  agent: agent.address,
  token,
  spender,
  caps: { perCall: perCall.toString(), daily: daily.toString() },
  bypass: "every agent call was sent directly to AgentAccount.executeAsSession; no API, MCP or policy engine involved",
  passed: steps.length - failed.length,
  total: steps.length,
  steps,
};
writeFileSync(resolve(contracts, `deployments/agent-proof-${chainId}.json`), `${JSON.stringify(out, null, 2)}\n`);
console.log(`\n${out.passed}/${out.total} as expected -> contracts/deployments/agent-proof-${chainId}.json`);
if (failed.length) process.exit(1);
