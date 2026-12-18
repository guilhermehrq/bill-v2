import { describe, expect, it } from "vitest";
import { getPluggyConfig, isPluggyUser } from "./config";

const UID = "11111111-1111-4111-8111-111111111111";

describe("getPluggyConfig", () => {
  it("fica desligado sem PLUGGY_CLIENT_ID", () => {
    expect(getPluggyConfig({ PLUGGY_CLIENT_SECRET: "s" }).enabled).toBe(false);
  });
  it("fica desligado sem PLUGGY_CLIENT_SECRET", () => {
    expect(getPluggyConfig({ PLUGGY_CLIENT_ID: "i" }).enabled).toBe(false);
  });
  it("liga com id e secret", () => {
    const cfg = getPluggyConfig({ PLUGGY_CLIENT_ID: "i", PLUGGY_CLIENT_SECRET: "s" });
    expect(cfg).toMatchObject({
      enabled: true,
      clientId: "i",
      clientSecret: "s",
      allowedUserId: null,
    });
  });
});

describe("isPluggyUser", () => {
  const env = { PLUGGY_CLIENT_ID: "i", PLUGGY_CLIENT_SECRET: "s", PLUGGY_ALLOWED_USER_ID: UID };
  it("é true só para o usuário permitido", () => {
    expect(isPluggyUser(UID, env)).toBe(true);
  });
  it("é false para outro uuid", () => {
    expect(isPluggyUser("22222222-2222-4222-8222-222222222222", env)).toBe(false);
  });
  it("é false sem allowedUserId", () => {
    expect(isPluggyUser(UID, { PLUGGY_CLIENT_ID: "i", PLUGGY_CLIENT_SECRET: "s" })).toBe(false);
  });
  it("é false com a integração desligada", () => {
    expect(isPluggyUser(UID, { PLUGGY_ALLOWED_USER_ID: UID })).toBe(false);
  });
});
