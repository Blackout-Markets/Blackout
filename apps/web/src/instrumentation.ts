export async function register() {
  // the hosted keeper holds a key and a timer: Node server runtime only, never edge or the build
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const { startKeeper } = await import("@/lib/server/keeper");
  await startKeeper();
}
