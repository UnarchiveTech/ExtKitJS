import { type BunPlugin } from "bun";
import { loadOptional } from "./shared";

interface VueStyleBlock {
  scoped?: boolean;
  module?: boolean | string;
  content: string;
}
interface VueSfcApi {
  parse(source: string, options: { filename: string }): {
    descriptor: {
      script?: unknown;
      scriptSetup?: unknown;
      template?: { content: string } | null;
      styles?: VueStyleBlock[];
    };
  };
  compileScript(descriptor: unknown, options: { id: string; inlineTemplate: boolean }): { content: string; bindings?: Record<string, unknown> };
  rewriteDefault?(source: string, as: string, plugins: string[]): string;
  compileTemplate(options: {
    source: string;
    filename: string;
    id: string;
    scoped: boolean;
    compilerOptions?: { bindingMetadata: Record<string, unknown> } | undefined;
  }): { code: string };
  compileStyle?(options: { source: string; filename: string; id: string; scoped: boolean; modules: boolean }): {
    code?: string;
    errors?: Array<{ message?: string } | undefined>;
    modules?: Record<string, string>;
  };
}

/**
 * BunPlugin adapter for `.vue` Single File Components (requires `@vue/compiler-sfc` in project).
 */
export function vuePlugin(rootDir = process.cwd()): BunPlugin {
  const virtualCss = new Map<string, string>();
  return {
    name: "extkit-vue",
    setup(builder) {
      builder.onResolve({ filter: /\?vue-style\.css$/ }, (args) => ({
        path: args.path,
        namespace: "extkit-vue-css",
      }));

      builder.onLoad({ filter: /.*/, namespace: "extkit-vue-css" }, (args) => ({
        contents: virtualCss.get(args.path) ?? "",
        loader: "css",
      }));

      builder.onLoad({ filter: /\.vue$/ }, async (args) => {
        const sfc = await loadOptional<VueSfcApi>("@vue/compiler-sfc", rootDir, args.path);
        if (!sfc) {
          throw new Error("vuePlugin requires `@vue/compiler-sfc` to be installed.");
        }
        const source = await Bun.file(args.path).text();
        const { descriptor } = sfc.parse(source, { filename: args.path });
        const id = Bun.hash(args.path).toString(36);

        let code = "";
        let bindings: Record<string, unknown> | undefined;
        let templateInlined = false;
        if (descriptor.script || descriptor.scriptSetup) {
          const compiled = sfc.compileScript(descriptor, {
            id,
            inlineTemplate: Boolean(descriptor.scriptSetup && descriptor.template),
          });
          bindings = compiled.bindings;
          templateInlined = Boolean(descriptor.scriptSetup && descriptor.template);
          code += (typeof sfc.rewriteDefault === "function"
            ? sfc.rewriteDefault(compiled.content, "__sfc__", ["typescript"])
            : compiled.content.replace(/\bexport\s+default\b/, "const __sfc__ =")) + "\n";
        } else {
          code += "const __sfc__: any = {};\n";
        }

        if (descriptor.template && !templateInlined) {
          const tpl = sfc.compileTemplate({
            source: descriptor.template.content,
            filename: args.path,
            id,
            scoped: descriptor.styles?.some((s) => Boolean(s.scoped)) ?? false,
            compilerOptions: bindings ? { bindingMetadata: bindings } : undefined,
          });
          code += tpl.code + "\n__sfc__.render = render;\n";
        }

        if (descriptor.styles?.length) {
          const hasScoped = descriptor.styles.some((s) => Boolean(s.scoped));
          const cssModules: Record<string, Record<string, string>> = {};
          const compiledCss = descriptor.styles
            .map((s) => {
              if ((s.scoped || s.module) && typeof sfc.compileStyle === "function") {
                const res = sfc.compileStyle({
                  source: s.content,
                  filename: args.path,
                  id,
                  scoped: Boolean(s.scoped),
                  modules: Boolean(s.module),
                });
                if (res?.errors?.length) {
                  throw new Error(
                    `Vue style compile error in ${args.path}: ${res.errors.map((e) => e?.message ?? String(e)).join("; ")}`,
                  );
                }
                if (s.module && res?.modules) {
                  const modName = typeof s.module === "string" ? s.module : "$style";
                  cssModules[modName] = res.modules;
                }
                return res?.code ?? s.content;
              }
              return s.content;
            })
            .join("\n");
          if (hasScoped) {
            code += `\n__sfc__.__scopeId = ${JSON.stringify(`data-v-${id}`)};\n`;
          }
          if (Object.keys(cssModules).length > 0) {
            code += `\n__sfc__.__cssModules = ${JSON.stringify(cssModules)};\n`;
          }
          const cssId = `${args.path}?vue-style.css`;
          virtualCss.set(cssId, compiledCss);
          code += `\nimport ${JSON.stringify(cssId)};\n`;
        }

        code += "\nexport default __sfc__;\n";
        return { contents: code, loader: "ts" };
      });
    },
  };
}
