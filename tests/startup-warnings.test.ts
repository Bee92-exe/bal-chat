import { describe, expect, it } from "vitest";
import { loadConfig, startupWarnings } from "../src/config.js";

describe("startup warnings", () => {
  it("stays quiet for the safe defaults", () => {
    expect(startupWarnings(loadConfig({}))).toEqual([]);
  });

  it("warns about a short admin token but not a long one", () => {
    const short = startupWarnings(loadConfig({ ADMIN_TOKEN: "too-short" }));
    expect(short.map((warning) => warning.code)).toEqual(["weak_admin_token"]);

    const long = startupWarnings(loadConfig({ ADMIN_TOKEN: "a".repeat(24) }));
    expect(long).toEqual([]);
  });

  it("warns about a public bind and public TRUST_PROXY", () => {
    const publicBind = startupWarnings(loadConfig({ HOST: "0.0.0.0" }));
    expect(publicBind.map((warning) => warning.code)).toEqual(["public_bind"]);

    const proxy = startupWarnings(loadConfig({ HOST: "0.0.0.0", TRUST_PROXY: "true" }));
    expect(proxy.map((warning) => warning.code)).toEqual(["public_bind", "trust_proxy"]);

    const localProxy = startupWarnings(loadConfig({ HOST: "127.0.0.1", TRUST_PROXY: "true" }));
    expect(localProxy).toEqual([]);
  });

  it("does not put the admin token in warning text", () => {
    const warnings = startupWarnings(loadConfig({ ADMIN_TOKEN: "secret-short" }));
    expect(JSON.stringify(warnings)).not.toContain("secret-short");
  });
});
