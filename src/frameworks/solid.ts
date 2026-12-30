import { type BunPlugin } from "bun";
import { loadOptional } from "./shared";

interface BabelCoreApi {
  transformAsync(source: string, options: { filename: string; presets: unknown[] }): Promise<{ code?: string | null } | null>;
}

/**
 * BunPlugin adapter for SolidJS JSX/TSX (requires `@babel/core` + `babel-preset-solid`).
 */
export function solidPlugin(rootDir = process.cwd()): BunPlugin {
  return {
    name: "extkit-solid",
    setup(builder) {
      builder.onLoad({ filter: /\.(jsx|tsx)$/ }, async (args) => {
        const babel = await loadOptional<BabelCoreApi>("@babel/core", rootDir, args.path);
        const solidPreset = await loadOptional("babel-preset-solid", rootDir, args.path);
        if (!babel || !solidPreset) {
          throw new Error("solidPlugin requires `@babel/core` and `babel-preset-solid` to be installed.");
        }
        const source = await Bun.file(args.path).text();
        const isTsx = args.path.endsWith(".tsx");
        const tsPreset = isTsx ? await loadOptional("@babel/preset-typescript", rootDir, args.path) : null;
        const presets: unknown[] = [solidPreset.default ?? solidPreset];
        if (isTsx && !tsPreset) {
          throw new Error(
            `solidPlugin needs \`@babel/preset-typescript\` to compile ${args.path} (TypeScript JSX). Install it with \`bun add -d @babel/preset-typescript\`.`,
          );
        }
        if (tsPreset) {
          presets.push([tsPreset.default ?? tsPreset, { isTSX: true, allExtensions: true }]);
        }
        const transformed = await babel.transformAsync(source, {
          filename: args.path,
          presets,
        });
        return { contents: transformed?.code ?? source, loader: "js" };
      });
    },
  };
}
