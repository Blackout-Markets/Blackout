import type { Metadata } from "next";
import { ModulePlaceholder } from "@/components/module-placeholder";

export const metadata: Metadata = { title: "Agent Control Center" };

export default function Page() {
  return (
    <ModulePlaceholder
      title="Agent Control Center"
      milestone="M5"
      summary="Policy-bound agent sessions on ERC-4337 smart accounts: scoped markets, per-trade and daily limits, expiry, withdraw disabled by default."
    />
  );
}
