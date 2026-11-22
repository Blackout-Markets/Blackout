import { describe, expect, it } from "vitest";
import { classifyRecord } from "../src/verify";

const live = { issuedAt: 100n, expiresAt: 0n, revoked: false };

describe("classifyRecord (mirrors ProofRegistry.isValid)", () => {
  it("valid when recorded, live, unexpired and type active", () => {
    expect(classifyRecord(live, true, 200n)).toBe("VALID");
    expect(classifyRecord({ ...live, expiresAt: 201n }, true, 200n)).toBe("VALID");
  });
  it("rejects each T4 failure", () => {
    expect(classifyRecord({ ...live, issuedAt: 0n }, true, 200n)).toBe("NOT_RECORDED");
    expect(classifyRecord({ ...live, revoked: true }, true, 200n)).toBe("REVOKED");
    expect(classifyRecord({ ...live, expiresAt: 200n }, true, 200n)).toBe("EXPIRED"); // expiry is exclusive
    expect(classifyRecord(live, false, 200n)).toBe("TYPE_INACTIVE");
  });
});
