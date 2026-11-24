import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { explorerAddressUrl, robinhoodMainnet } from "@blackout/chains";

/**
 * Deployed contract list for the landing page. Addresses come straight from the forge deploy output in
 * contracts/deployments (read at build/render time); a file that is missing renders nothing, nothing is hard-coded.
 */
const DIR = resolve(process.cwd(), "../../contracts/deployments");
const META = new Set([
  "assets",
  "chainId",
  "deployBlock",
  "owner",
  "testToken",
  "guardian",
  "minDelay",
]);
const isAddr = (v: unknown): v is string =>
  typeof v === "string" &&
  /^0x[0-9a-fA-F]{40}$/.test(v) &&
  !/^0x0{40}$/.test(v);

async function group(file: string) {
  try {
    const j = JSON.parse(await readFile(resolve(DIR, file), "utf8")) as Record<
      string,
      unknown
    >;
    const rows = Object.entries(j)
      .filter(([k, v]) => !META.has(k) && isAddr(v))
      .map(([name, address]) => ({ name, address: address as string }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return {
      rows,
      block: typeof j.deployBlock === "number" ? j.deployBlock : undefined,
    };
  } catch {
    return undefined;
  }
}

export async function DeployedContracts() {
  const id = robinhoodMainnet.id;
  const groups = (
    await Promise.all([
      group(`chain-${id}.json`).then((g) => g && { title: "Settlement", ...g }),
      group(`shielded-chain-${id}.json`).then(
        (g) => g && { title: "Shielded + proofs", ...g },
      ),
      group(`governance-chain-${id}.json`).then(
        (g) => g && { title: "Governance", ...g },
      ),
    ])
  ).filter(
    (g): g is NonNullable<typeof g> => g !== undefined && g.rows.length > 0,
  );
  if (!groups.length) return null;

  return (
    <section
      className="grid gap-10 border-t border-line py-24 lg:grid-cols-[220px_1fr]"
      id="contracts"
    >
      <p className="label pt-2">Contracts</p>
      <div>
        <h2 className="display max-w-[20ch] text-[clamp(2.4rem,4.4vw,4rem)]">
          Live on mainnet {id}.
        </h2>
        <p className="mt-6 max-w-[40rem] text-[15px] leading-relaxed text-fg-2">
          Every address below links to its source on the Robinhood Chain
          explorer. Unaudited (internally reviewed): owned by a 48 h timelock
          behind a Safe 2-of-3, shielded deposits capped at 10 tokens per asset.
          Testnet 46630 addresses are on the Developers page.
        </p>
        <div className="mt-12 grid gap-10 xl:grid-cols-2">
          {groups.map((g) => (
            <div key={g.title}>
              <p className="label flex justify-between border-b border-line-strong pb-3">
                <span>{g.title}</span>
                {g.block !== undefined && (
                  <span>block {g.block.toLocaleString("en-US")}</span>
                )}
              </p>
              <ul>
                {g.rows.map((r) => (
                  <li
                    key={r.address}
                    className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1 border-b border-line py-3"
                  >
                    <span className="text-[14px] text-fg">{r.name}</span>
                    <a
                      href={explorerAddressUrl(id, r.address)}
                      target="_blank"
                      rel="noreferrer"
                      className="break-all font-mono text-[12px] text-fg-2 hover:text-fg"
                    >
                      {r.address}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
