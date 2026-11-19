import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Workspace packages ship TypeScript source (no build step).
  transpilePackages: [
    "@blackout/api",
    "@blackout/agent-policy",
    "@blackout/chains",
    "@blackout/schemas",
    "@blackout/market-data",
    "@blackout/private-rfq",
    "@blackout/proofs",
    "@blackout/shielded",
  ],
  // Tailwind v4 via its Turbopack loader (per @tailwindcss/turbopack README; no postcss config).
  turbopack: {
    rules: {
      "*.css": { loaders: ["@tailwindcss/turbopack"], as: "*.css" },
    },
  },
};

export default nextConfig;
