import type { BunPlugin } from "bun";
import { resolveRuntimeModule } from "../util/runtime-resolve";

/**
 * BunPlugin that rewrites `*.rpc.ts` imports in non-background contexts (popup/content)
 * into lightweight `createRpcClient(...)` stubs using `Bun.Transpiler.scan()`.
 */
export function createRpcPlugin(context: "background" | "client" | "main-world"): BunPlugin {
  return {
    name: "extkit-rpc",
    setup(builder) {
      if (context === "background") return;

      const transpiler = new Bun.Transpiler({ loader: "ts" });
      const clientEntry = resolveRuntimeModule("client");
      const factoryName = context === "main-world" ? "createMainWorldRpcClient" : "createRpcClient";
      builder.onLoad({ filter: /\.rpc\.[cm]?[tj]sx?$/ }, async (args) => {
        const source = await Bun.file(args.path).text();
        const { exports } = transpiler.scan(source);
        const fileBase = (args.path.replaceAll("\\", "/").split("/").pop() ?? "rpc").replace(
          /\.rpc\.[cm]?[tj]sx?$/,
          "",
        );
        const stripped = source
          .replace(/\/\*[\s\S]*?\*\//g, "")
          .replace(/\/\/.*$/gm, "");
        const regMatch = stripped.match(/registerRpcService\(\s*["'`]([^"'`]+)["'`]/);
        const serviceName = regMatch?.[1] ?? fileBase;

        const hasDefaultService = /export\s+default\s+registerRpcService\b/.test(stripped);
        const serviceConstMatch = stripped.match(
          /export\s+const\s+([A-Za-z_$][\w$]*)\s*=\s*registerRpcService\b/,
        );
        const serviceConstName = serviceConstMatch?.[1];
        const methodNames = exports.filter((e) => e !== "default" && e !== serviceConstName);

        const lines = [
          `import { ${factoryName} } from ${JSON.stringify(clientEntry)};`,
          `const __client = ${factoryName}(${JSON.stringify(serviceName)});`,
          ...(hasDefaultService ? [`export default __client;`] : []),
          ...(serviceConstName ? [`export const ${serviceConstName} = __client;`] : []),
          ...methodNames.map(
            (name) => `export const ${name} = (...args) => __client[${JSON.stringify(name)}](...args);`,
          ),
        ];

        return {
          contents: lines.join("\n"),
          loader: "ts",
        };
      });
    },
  };
}
