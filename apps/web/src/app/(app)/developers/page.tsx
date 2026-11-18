import type { Metadata } from "next";
import { ModulePlaceholder } from "@/components/module-placeholder";

export const metadata: Metadata = { title: "Developers" };

export default function Page() {
  return (
    <ModulePlaceholder
      title="Developers"
      milestone="M5"
      summary="MCP server, REST API (/api/v1), TypeScript SDK and signed webhooks — the same primitives the web app uses."
    />
  );
}
