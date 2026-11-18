import type { Metadata } from "next";
import { ModulePlaceholder } from "@/components/module-placeholder";

export const metadata: Metadata = { title: "Private RFQ · Block Trade" };

export default function Page() {
  return (
    <ModulePlaceholder
      title="Private RFQ · Block Trade"
      milestone="M2"
      summary="Shielded intent composer, private RFQ and negotiation workspace. Ships first as Private Coordination (encrypted quotes, public settlement state)."
    />
  );
}
