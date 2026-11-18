import type { Metadata } from "next";
import { ModulePlaceholder } from "@/components/module-placeholder";

export const metadata: Metadata = { title: "Programmable Agreements" };

export default function Page() {
  return (
    <ModulePlaceholder
      title="Programmable Agreements"
      milestone="M1"
      summary="Compose PAY / IF / AND / OR / AFTER / BEFORE / PROOF / ORACLE / SETTLEMENT blocks that resolve through the non-custodial settlement core."
    />
  );
}
