import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import pkg from "../package.json";
import { prepareProject } from "./prepare";

export type InitTemplate =
  | "vanilla-ts"
  | "react-ts"
  | "vue-ts"
  | "svelte-ts"
  | "solid-ts"
  | "webmcp"
  | "workflow";

export interface InitProjectOptions {
  force?: boolean;
  nativeHost?: boolean;
  target?: string;
}

export async function initProject(
  targetDir = process.cwd(),
  template: InitTemplate = "vanilla-ts",
  options: InitProjectOptions = {},
): Promise<{ rootDir: string; template: InitTemplate }> {
  const rootDir = resolve(targetDir);
  if (
    !options.force &&
    (existsSync(join(rootDir, "package.json")) || existsSync(join(rootDir, "extkit.config.ts")))
  ) {
    throw new Error(
      `Refusing to overwrite existing project files in ${rootDir}. Pass --force to overwrite.`,
    );
  }
  const name = basename(rootDir) || "my-extkit-extension";
  await mkdir(join(rootDir, "entrypoints", "popup"), { recursive: true });
  await mkdir(join(rootDir, "locales"), { recursive: true });

  const extraDeps: Record<string, string> =
    template === "react-ts"
      ? { react: "^19.0.0", "react-dom": "^19.0.0" }
      : template === "vue-ts"
        ? { vue: "^3.5.0", "@vue/compiler-sfc": "^3.5.0" }
        : template === "svelte-ts"
          ? { svelte: "^5.0.0" }
          : template === "solid-ts"
            ? { "solid-js": "^1.9.0", "@babel/core": "^7.26.0", "babel-preset-solid": "^1.9.0" }
            : {};

  await Bun.write(
    join(rootDir, "package.json"),
    JSON.stringify(
      {
        name,
        version: "0.1.0",
        private: true,
        type: "module",
        scripts: {
          dev: "extkit dev --open",
          build: "extkit build",
          pack: "extkit pack",
          test: "extkit test",
          ...(template === "workflow" ? { validate: "extkit build && extkit audit" } : {}),
          postinstall: "extkit prepare",
        },
        ...(Object.keys(extraDeps).length > 0 ? { dependencies: extraDeps } : {}),
        devDependencies: {
          extkit: `^${pkg.version}`,
        },
      },
      null,
      2,
    ) + "\n",
  );

  const fwPluginName =
    template === "vue-ts"
      ? "vuePlugin"
      : template === "svelte-ts"
        ? "sveltePlugin"
        : template === "solid-ts"
          ? "solidPlugin"
          : undefined;

  await Bun.write(
    join(rootDir, "extkit.config.ts"),
    `import { defineConfig } from "extkitjs";
${fwPluginName ? `import { ${fwPluginName} } from "extkitjs/frameworks";\n` : ""}
export default defineConfig({
  browser: "chrome",
  manifestVersion: 3,
  ${template === "react-ts" ? "reactCompiler: true,\n  " : ""}${fwPluginName ? `plugins: [${fwPluginName}()],\n  ` : ""}manifest: {
    name: ${JSON.stringify(name)},
    permissions: ${JSON.stringify(options.nativeHost ? ["storage", "nativeMessaging"] : ["storage"])},
  },
});
`,
  );

  await Bun.write(
    join(rootDir, "locales", "en.json"),
    JSON.stringify({ appName: name, hello: "Hello from extkit!" }, null, 2) + "\n",
  );

  await Bun.write(
    join(rootDir, "entrypoints", "background.ts"),
    template === "workflow"
      ? `import { defineBackground, i18n } from "#imports";
import { registerRpcService } from "extkitjs";

export interface WorkflowService {
  ping(payload: { from: string }): Promise<{ ok: boolean; app: string; from: string }>;
}

export default defineBackground(() => {
  registerRpcService<WorkflowService>({
    async ping({ from }) {
      return { ok: true, app: i18n.t("appName"), from };
    },
  });
});
`
      : `import { defineBackground, i18n } from "#imports";

export default defineBackground(() => {
  console.log(i18n.t("appName"), "ready");
});
`,
  );

  if (template === "react-ts") {
    await Bun.write(
      join(rootDir, "entrypoints", "popup", "index.html"),
      `<!doctype html><html><body><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>\n`,
    );
    await Bun.write(
      join(rootDir, "entrypoints", "popup", "main.tsx"),
      `import { createRoot } from "react-dom/client";
import { i18n } from "#imports";

createRoot(document.getElementById("root")!).render(<h1>{i18n.t("hello")}</h1>);
`,
    );
  } else if (template === "vue-ts") {
    await Bun.write(
      join(rootDir, "entrypoints", "popup", "index.html"),
      `<!doctype html><html><body><div id="app"></div><script type="module" src="./main.ts"></script></body></html>\n`,
    );
    await Bun.write(
      join(rootDir, "entrypoints", "popup", "App.vue"),
      `<script setup lang="ts">\nimport { i18n } from "#imports";\nconst msg = i18n.t("hello");\n</script>\n<template><h1>{{ msg }}</h1></template>\n`,
    );
    await Bun.write(
      join(rootDir, "entrypoints", "popup", "main.ts"),
      `import { createApp } from "vue";\nimport App from "./App.vue";\ncreateApp(App).mount("#app");\n`,
    );
  } else if (template === "svelte-ts") {
    await Bun.write(
      join(rootDir, "entrypoints", "popup", "index.html"),
      `<!doctype html><html><body><div id="app"></div><script type="module" src="./main.ts"></script></body></html>\n`,
    );
    await Bun.write(
      join(rootDir, "entrypoints", "popup", "App.svelte"),
      `<script lang="ts">\n  import { i18n } from "#imports";\n  const msg = i18n.t("hello");\n</script>\n<h1>{msg}</h1>\n`,
    );
    await Bun.write(
      join(rootDir, "entrypoints", "popup", "main.ts"),
      `import { mount } from "svelte";\nimport App from "./App.svelte";\nmount(App, { target: document.getElementById("app")! });\n`,
    );
  } else if (template === "solid-ts") {
    await Bun.write(
      join(rootDir, "entrypoints", "popup", "index.html"),
      `<!doctype html><html><body><div id="root"></div><script type="module" src="./main.tsx"></script></body></html>\n`,
    );
    await Bun.write(
      join(rootDir, "entrypoints", "popup", "main.tsx"),
      `import { render } from "solid-js/web";\nimport { i18n } from "#imports";\nrender(() => <h1>{i18n.t("hello")}</h1>, document.getElementById("root")!);\n`,
    );
  } else if (template === "workflow") {
    await Bun.write(
      join(rootDir, "entrypoints", "popup", "index.html"),
      `<!doctype html><html><body><h1 id="title"></h1><pre id="rpc-status">pending</pre><script type="module" src="./main.ts"></script></body></html>\n`,
    );
    await Bun.write(
      join(rootDir, "entrypoints", "popup", "main.ts"),
      `import { i18n } from "#imports";
import { createRpcClient } from "extkitjs";
import type { WorkflowService } from "../background";

const client = createRpcClient<WorkflowService>();
document.getElementById("title")!.textContent = i18n.t("hello");
void client.ping({ from: "popup" }).then((res) => {
  document.getElementById("rpc-status")!.textContent = JSON.stringify(res);
});
`,
    );
  } else {
    await Bun.write(
      join(rootDir, "entrypoints", "popup", "index.html"),
      `<!doctype html><html><body><h1 id="title"></h1><script type="module" src="./main.ts"></script></body></html>\n`,
    );
    await Bun.write(
      join(rootDir, "entrypoints", "popup", "main.ts"),
      `import { i18n } from "#imports";
document.getElementById("title")!.textContent = i18n.t("hello");
`,
    );
  }

  if (template === "webmcp") {
    await Bun.write(
      join(rootDir, "entrypoints", "content.ts"),
      `import { defineAgentTool, defineContentScript } from "#imports";

export default defineContentScript({
  matches: ["https://example.com/*"],
  main() {
    void defineAgentTool({
      name: "get_title",
      description: "Returns the current page title",
      inputSchema: { type: "object", properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => document.title,
    });
  },
});
`,
    );
  } else if (template === "workflow") {
    await Bun.write(
      join(rootDir, "entrypoints", "content.ts"),
      `import { defineContentScript } from "#imports";

export default defineContentScript({
  matches: ["http://127.0.0.1/*", "http://localhost/*"],
  main() {
    document.documentElement.dataset.extkitWorkflow = "active";
  },
});
`,
    );
  }

  await Bun.write(
    join(rootDir, "tsconfig.json"),
    JSON.stringify(
      {
        extends: "./.extkit/tsconfig.json",
        files: ["./.extkit/types/imports.d.ts"],
        include: ["./**/*"],
      },
      null,
      2,
    ) + "\n",
  );
  await Bun.write(join(rootDir, ".gitignore"), "node_modules/\ndist/\n.extkit/\n");

  if (options.nativeHost) {
    const hostName = `com.extkit.${name.toLowerCase().replace(/[^a-z0-9_]/g, "_")}`;
    const hostDir = join(rootDir, "native-host");
    await mkdir(hostDir, { recursive: true });
    await Bun.write(
      join(hostDir, "host.ts"),
      `#!/usr/bin/env bun
// Native messaging stdio host (4-byte little-endian length prefix + JSON)
function sendMessage(msg: unknown) {
  const json = Buffer.from(JSON.stringify(msg), "utf8");
  const header = Buffer.alloc(4);
  header.writeUInt32LE(json.length, 0);
  process.stdout.write(Buffer.concat([header, json]));
}

let buf = Buffer.alloc(0);
for await (const chunk of Bun.stdin.stream()) {
  buf = Buffer.concat([buf, chunk]);
  while (buf.length >= 4) {
    const len = buf.readUInt32LE(0);
    if (buf.length < 4 + len) break;
    const payload = JSON.parse(buf.subarray(4, 4 + len).toString("utf8"));
    buf = buf.subarray(4 + len);
    sendMessage({ ok: true, echo: payload });
  }
}
`,
    );
    await Bun.write(
      join(hostDir, `${hostName}.chrome.json`),
      JSON.stringify(
        {
          name: hostName,
          description: `${name} native messaging host`,
          path: join(hostDir, "host.ts"),
          type: "stdio",
          allowed_origins: ["chrome-extension://REPLACE_WITH_EXTENSION_ID/"],
        },
        null,
        2,
      ) + "\n",
    );
    await Bun.write(
      join(hostDir, `${hostName}.firefox.json`),
      JSON.stringify(
        {
          name: hostName,
          description: `${name} native messaging host`,
          path: join(hostDir, "host.ts"),
          type: "stdio",
          allowed_extensions: [`${name}@example.com`],
        },
        null,
        2,
      ) + "\n",
    );
    if (options.target === "huawei-desktop") {
      const hmosDir = join(hostDir, "harmonyos");
      await mkdir(hmosDir, { recursive: true });
      await Bun.write(
        join(hmosDir, "WebNativeMessagingExtensionAbility.ets"),
        `import { WebNativeMessagingExtensionAbility, Want } from '@kit.ArkWeb';

export default class ExtKitNativeHostAbility extends WebNativeMessagingExtensionAbility {
  onConnectNative(want: Want): void {
    // Handle ohos.arkweb.messageReadPipe / ohos.arkweb.messageWritePipe from want.parameters
    console.info('[ExtKit HarmonyOS] onConnectNative', JSON.stringify(want.parameters));
  }

  onDisconnectNative(): void {
    console.info('[ExtKit HarmonyOS] onDisconnectNative');
  }

  onDestroy(): void {
    console.info('[ExtKit HarmonyOS] onDestroy');
  }
}
`,
      );
      await Bun.write(
        join(hmosDir, "module.json5"),
        JSON.stringify(
          {
            module: {
              extensionAbilities: [
                {
                  name: "ExtKitNativeHostAbility",
                  srcEntry: "./ets/WebNativeMessagingExtensionAbility.ets",
                  type: "webNativeMessaging",
                  exported: true,
                  metadata: [
                    {
                      name: "ohos.extension.webNativeMessaging",
                      resource: "$profile:shared_config",
                    },
                  ],
                },
              ],
            },
          },
          null,
          2,
        ) + "\n",
      );
      await Bun.write(
        join(hmosDir, "shared_config.json"),
        JSON.stringify(
          {
            name: hostName,
            description: `${name} HarmonyOS WebNativeMessaging host`,
            dataShareUri: "datashareproxy://com.example.extkit.host/browserNativeMessagingHosts",
            allowed_origins: ["chrome-extension://REPLACE_WITH_EXTENSION_ID/"],
          },
          null,
          2,
        ) + "\n",
      );
    }
  }

  try {
    await prepareProject(rootDir);
  } catch {
    const extkitDir = join(rootDir, ".extkit");
    await mkdir(extkitDir, { recursive: true });
    await Bun.write(
      join(extkitDir, "tsconfig.json"),
      JSON.stringify(
        {
          compilerOptions: {
            target: "ESNext",
            module: "ESNext",
            moduleResolution: "Bundler",
            strict: true,
            skipLibCheck: true,
            paths: {
              "#imports": ["./types/imports.d.ts"],
            },
          },
        },
        null,
        2,
      ) + "\n",
    );
  }

  return { rootDir, template };
}
