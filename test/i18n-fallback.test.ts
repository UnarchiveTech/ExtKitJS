import { expect, test } from "bun:test";
import { i18n } from "../src/runtime/i18n";

test("the nearest registered locale answers", () => {
  i18n.registerMessages("de", { hi: "Hallo" });
  i18n.registerMessages("pt_BR", { hi: "Olá" });
  i18n.registerMessages("fr-CA", { hi: "Allo" });
  i18n.registerMessages("en", { hi: "Hello", only: "Only English" });
  const g = globalThis as { chrome?: unknown };
  const before = g.chrome;
  try {
    for (const [ui, expected] of [["de-DE", "Hallo"], ["DE", "Hallo"], ["pt-BR", "Olá"], ["pt_BR", "Olá"], ["fr", "Allo"], ["ja", "Hello"]] as const) {
      g.chrome = { i18n: { getUILanguage: () => ui, getMessage: () => "" } };
      expect(i18n.t("hi")).toBe(expected);
    }
    g.chrome = { i18n: { getUILanguage: () => "de-DE", getMessage: () => "" } };
    expect(i18n.t("only")).toBe("Only English");
    expect(i18n.t("missing")).toBe("missing");
  } finally {
    g.chrome = before;
  }
});
