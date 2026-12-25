import { expect, test } from "bun:test";
import { manifestSourceWithEnv } from "../src/compat/plasmo";

test("$NAME in a Plasmo manifest string is read from process.env when the config runs", async () => {
  const src = manifestSourceWithEnv({ name: "App", oauth2: { client_id: "$PLASMO_PUBLIC_CLIENT", note: "a `tick` and ${x}" }, key: "$KEY_A-$KEY_B" });
  expect(src).toContain("client_id\": process.env.PLASMO_PUBLIC_CLIENT");
  expect(src).toContain('${process.env.KEY_A ?? ""}-${process.env.KEY_B ?? ""}');
  expect(src).toContain('"name": "App"');
  process.env.PLASMO_PUBLIC_CLIENT = "client-123";
  process.env.KEY_A = "a";
  process.env.KEY_B = "b";
  try {
    const value = new Function(`return (${src});`)() as { oauth2: { client_id: string }; key: string };
    expect(value.oauth2.client_id).toBe("client-123");
    expect(value.key).toBe("a-b");
  } finally {
    delete process.env.PLASMO_PUBLIC_CLIENT;
    delete process.env.KEY_A;
    delete process.env.KEY_B;
  }
});
