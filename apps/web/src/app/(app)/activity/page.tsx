import type { Metadata } from "next";
import { ModulePlaceholder } from "@/components/module-placeholder";

export const metadata: Metadata = { title: "Settlement Activity" };

export default function Page() {
  return (
    <ModulePlaceholder
      title="Settlement Activity"
      milestone="M1"
      summary="Indexed settlement lifecycle: created, funded, settled, refunded — with finality policy applied before anything is marked final."
    />
  );
}
