import { expect, test } from "bun:test";
import { grantHostPermissions } from "../src/testing/host-permissions";

test("MV3: optional host permissions and host patterns in permissions move to host_permissions; the rest stays", () => {
  const input = {
    manifest_version: 3,
    permissions: ["storage", "<all_urls>"],
    optional_permissions: ["tabs", "https://*.example.com/*"],
    host_permissions: ["https://a.test/*"],
    optional_host_permissions: ["http://127.0.0.1/*", "https://a.test/*"],
  };
  const { manifest, moved } = grantHostPermissions(input);
  expect(manifest.permissions).toEqual(["storage"]);
  expect(manifest.optional_permissions).toEqual(["tabs"]);
  expect(manifest.optional_host_permissions).toBeUndefined();
  expect(manifest.host_permissions).toEqual(["https://a.test/*", "http://127.0.0.1/*", "<all_urls>", "https://*.example.com/*"].filter((p, i, a) => a.indexOf(p) === i).sort((x, y) => (["https://a.test/*", "http://127.0.0.1/*", "https://*.example.com/*", "<all_urls>"].indexOf(x) - ["https://a.test/*", "http://127.0.0.1/*", "https://*.example.com/*", "<all_urls>"].indexOf(y))));
  expect(moved.sort()).toEqual(["<all_urls>", "http://127.0.0.1/*", "https://*.example.com/*", "https://a.test/*"].sort());
  expect(input.permissions).toEqual(["storage", "<all_urls>"]); // the input is not changed
});

test("MV2: optional host patterns join permissions; a manifest without any is unchanged", () => {
  const { manifest } = grantHostPermissions({ manifest_version: 2, permissions: ["storage"], optional_permissions: ["tabs", "<all_urls>"] });
  expect(manifest.permissions).toEqual(["storage", "<all_urls>"]);
  expect(manifest.optional_permissions).toEqual(["tabs"]);
  const plain = grantHostPermissions({ manifest_version: 3, permissions: ["storage"] });
  expect(plain.moved).toEqual([]);
  expect(plain.manifest.host_permissions).toEqual([]);
});
