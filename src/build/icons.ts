import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";

const ICON_SIZES = [16, 32, 48, 64, 128] as const;
const DISCOVERABLE_ICON_SIZES = [16, 32, 48, 96, 128, 256, 512] as const;
const SOURCE_CANDIDATES = [
  "assets/icon.png",
  "assets/icon.jpg",
  "assets/icon.webp",
  "public/icon.png",
  "icon.png",
] as const;

type BunImageInstance = {
  resize(width: number, height: number): BunImageInstance;
  png(): BunImageInstance;
  bytes(): Promise<Uint8Array>;
};

type BunImageCtor = new (data: Uint8Array) => BunImageInstance;

const iconRasterCache = new Map<string, Map<number, Uint8Array>>();

/**
 * Generates 16/32/48/64/128px PNG icons from a single source image using
 * `Bun.Image`. The 64px entry matches what Plasmo emits, so the same project
 * produces the same icon set under either builder.
 * Returns a manifest-ready `icons` map (`{ "16": "icons/16.png", ... }`) or `undefined`.
 */
export async function generateIcons(
  srcDir: string,
  outDir: string,
  options: { warnOnMissing?: boolean; /** Where `public/` is; defaults to `<srcDir>/public`. */ publicDir?: string } = {},
): Promise<Record<string, string> | undefined> {
  let sourceBytes: Uint8Array | undefined;
  for (const rel of SOURCE_CANDIDATES) {
    const file = Bun.file(join(srcDir, rel));
    if (await file.exists()) {
      sourceBytes = await file.bytes();
      break;
    }
  }
  if (!sourceBytes) {
    const discovered: Record<string, string> = {};
    for (const size of DISCOVERABLE_ICON_SIZES) {
      const candidates = [
        `icon/${size}.png`,
        `icons/${size}.png`,
        `icon-${size}.png`,
      ];
      for (const rel of candidates) {
        if (existsSync(join(options.publicDir ?? join(srcDir, "public"), rel))) {
          discovered[String(size)] = rel;
          break;
        }
      }
    }
    if (Object.keys(discovered).length > 0) return discovered;
    if (options.warnOnMissing) {
      const hasSvg = ["assets/icon.svg", "public/icon.svg", "icon.svg"].some((r) =>
        existsSync(join(srcDir, r)),
      );
      console.warn(
        hasSvg
          ? "[extkit] Found icon.svg, but Bun.Image only rasterizes PNG/JPG/WebP/GIF/AVIF/TIFF/BMP/HEIC; export a PNG/WebP source icon or pre-generate public/icons/{16,32,48,128}.png."
          : "[extkit] No extension icon found (checked assets/icon.png, public/icon.png, icon.png, public/icons/*).",
      );
    }
    return undefined;
  }

  const ImageCtor = (Bun as unknown as { Image?: BunImageCtor }).Image;
  if (!ImageCtor) {
    console.warn("[extkit] Bun.Image is unavailable in this runtime; skipping automatic icon generation.");
    return undefined;
  }

  const iconsDir = join(outDir, "icons");
  await mkdir(iconsDir, { recursive: true });

  const sourceHash = String(Bun.hash(sourceBytes));
  let cachedSizes = iconRasterCache.get(sourceHash);
  if (!cachedSizes) {
    cachedSizes = new Map<number, Uint8Array>();
    iconRasterCache.set(sourceHash, cachedSizes);
  }

  const iconsMap: Record<string, string> = {};
  await Promise.all(
    ICON_SIZES.map(async (size) => {
      let pngBytes = cachedSizes!.get(size);
      if (!pngBytes) {
        pngBytes = await new ImageCtor(sourceBytes!).resize(size, size).png().bytes();
        cachedSizes!.set(size, pngBytes);
      }
      const relPath = `icons/${size}.png`;
      await Bun.write(join(outDir, relPath), pngBytes);
      iconsMap[String(size)] = relPath;
    }),
  );

  return iconsMap;
}
