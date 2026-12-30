import { expect, test } from "bun:test";
import { chromiumKeychainArgs } from "../src/browsers/browser";

test("the test browser never asks for the system keychain", () => {
  expect(chromiumKeychainArgs("darwin")).toEqual(["--use-mock-keychain"]);
  expect(chromiumKeychainArgs("linux")).toEqual(["--password-store=basic"]);
  expect(chromiumKeychainArgs("win32")).toEqual([]);
});
