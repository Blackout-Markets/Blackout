import type { Metadata } from "next";
import { ModulePlaceholder } from "@/components/module-placeholder";

export const metadata: Metadata = { title: "Proof Center" };

export default function Page() {
  return (
    <ModulePlaceholder
      title="Proof Center"
      milestone="M4"
      summary="Funding, ownership, eligibility, credential and authorization proofs. Nothing is shown as VERIFIED unless an onchain verifier succeeded."
    />
  );
}
