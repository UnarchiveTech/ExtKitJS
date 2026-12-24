// `extkitjs/modules/auto-icons`: make the extension's icons from one image at build time.
import { existsSync } from "node:fs";
import { extname, isAbsolute, resolve } from "node:path";
import { addHook, emitFile, isDevelopment } from "../modules";
import type { ExtkitModule } from "../types";

export interface AutoIconsOptions {
  /** Turn the module off without removing it. Default `true`. */
  enabled?: boolean;
  /** The source image (PNG, JPG, WebP, ...; not SVG), relative to the project. Default `assets/icon.png`. */
  baseIconPath?: string;
  /** Icon sizes in pixels. Default `[16, 32, 48, 96, 128]`. */
  sizes?: number[];
  /** Make `extkit dev` icons gray so a development build is easy to tell from the real one. Default `true`. */
  grayscaleOnDevelopment?: boolean;
}

type ImageInstance = {
  resize(width: number, height: number): ImageInstance;
  modulate(options: { saturation?: number; brightness?: number }): ImageInstance;
  png(): ImageInstance;
  bytes(): Promise<Uint8Array>;
};
type ImageCtor = new (data: Uint8Array) => ImageInstance;

const RASTER = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif", ".tiff", ".tif", ".bmp", ".heic"]);
const DEFAULT_SIZES = [16, 32, 48, 96, 128];
const cache = new Map<string, Uint8Array>();

/** The validated, sorted, de-duplicated size list. */
export function normalizeIconSizes(sizes: number[] | undefined): number[] {
  const list = sizes ?? DEFAULT_SIZES;
  if (!Array.isArray(list) || list.length === 0) throw new Error("`sizes` needs at least one icon size.");
  for (const s of list) {
    if (!Number.isInteger(s) || s < 1 || s > 1024) {
      throw new Error(`Icon size ${JSON.stringify(s)} is not a whole number from 1 to 1024.`);
    }
  }
  return [...new Set(list)].sort((a, b) => a - b);
}

/**
 * Generates `icons/<size>.png` for each size and points the manifest's `icons` (and the toolbar button's
 * `default_icon`) at them. Icons you set yourself in `manifest` are left alone.
 */
export function autoIcons(options: AutoIconsOptions = {}): ExtkitModule {
  return {
    name: "extkitjs/modules/auto-icons",
    setup(config) {
      if (options.enabled === false) return;
      const sizes = normalizeIconSizes(options.sizes);
      const base = options.baseIconPath ?? "assets/icon.png";
      const basePath = isAbsolute(base) ? base : resolve(config.rootDir, base);
      if (!existsSync(basePath)) {
        throw new Error(`Base icon not found: ${basePath}. Put your icon there or set \`baseIconPath\`.`);
      }
      if (!RASTER.has(extname(basePath).toLowerCase())) {
        throw new Error(
          `Base icon ${base} is ${extname(basePath) || "an unknown type"}; use a PNG, JPG, WebP or similar (SVG cannot be rasterized).`,
        );
      }
      const Image = (Bun as unknown as { Image?: ImageCtor }).Image;
      if (!Image) throw new Error("Bun.Image is unavailable in this runtime, so icons cannot be generated. Use Bun 1.5 or newer.");
      const gray = (options.grayscaleOnDevelopment ?? true) && isDevelopment(config);
      const userSetIcons = config.manifest.icons !== undefined;
      const map: Record<string, string> = Object.fromEntries(sizes.map((s) => [String(s), `icons/${s}.png`]));

      for (const size of sizes) {
        emitFile(config, `icons/${size}.png`, async () => {
          const source = await Bun.file(basePath).bytes();
          const key = `${Bun.hash(source)}:${size}:${gray}`;
          let png = cache.get(key);
          if (!png) {
            let img = new Image(source).resize(size, size);
            if (gray) img = img.modulate({ saturation: 0 });
            png = await img.png().bytes();
            cache.set(key, png);
          }
          return png;
        });
      }

      if (!userSetIcons) {
        addHook(config, "build:manifestGenerated", (manifest) => {
          manifest.icons = { ...map };
          for (const key of ["action", "browser_action", "page_action"] as const) {
            const entry = manifest[key];
            const userEntry = config.manifest[key] as { default_icon?: unknown } | undefined;
            if (entry && typeof entry === "object" && userEntry?.default_icon === undefined) {
              (entry as Record<string, unknown>).default_icon = { ...map };
            }
          }
        });
      }
    },
  };
}

export default autoIcons;
