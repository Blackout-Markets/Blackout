import { CoordinationRelay } from "@blackout/private-rfq";
import { robinhoodMainnet, robinhoodTestnet } from "@blackout/chains";

/**
 * Dev coordination relay: one in-memory instance per server process (kept on globalThis so hot reload does not
 * wipe it). It stores ciphertext and public RFQ state only. Restarting the server clears it.
 * Settlement linking is not verified on chain yet: the T1 contracts are not deployed on 46630.
 */
const g = globalThis as typeof globalThis & { __blackoutRelay?: CoordinationRelay };

export const relay: CoordinationRelay = (g.__blackoutRelay ??= new CoordinationRelay({
  chainIds: [robinhoodTestnet.id, robinhoodMainnet.id],
}));
