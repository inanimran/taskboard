import type { FileStoreOptions } from "@taskboard/core";

const LONGEST_SIDE = 1200;
/** Beyond these a preview could take more than about 400 MB of memory. AVIF needs far more per pixel. */
const MAX_INPUT_BYTES = 50 * 1024 * 1024;
const MAX_PIXELS = 60_000_000;
const MAX_AVIF_PIXELS = 16_000_000;
const TIMEOUT_S = 20;

export type MakePreview = NonNullable<FileStoreOptions["makePreview"]>;

/**
 * Loads the image library, which a server without files never needs, and answers with what makes a
 * small WebP of an image. Nothing the original says about itself goes into it, such as where it was
 * taken, and an animation shows its first picture. Null for an image that is too large or broken.
 */
export async function loadPreviews(): Promise<MakePreview> {
  const { default: sharp } = await import("sharp");
  // Nothing stays in memory between two images, and one never takes more than one core.
  sharp.cache(false);
  sharp.concurrency(1);
  // Only what browsers show is ever opened, whatever a file pretends to be.
  sharp.block({ operation: ["VipsForeignLoad"] });
  sharp.unblock({
    operation: ["Png", "Jpeg", "Nsgif", "Webp", "Heif"].map((kind) => `VipsForeignLoad${kind}`),
  });

  // One after the other, so that many images at once cost no more memory than one.
  let last: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    const turn = last.then(run);
    last = turn.catch(() => {});
    return turn;
  };

  return async (size, open) => {
    if (size > MAX_INPUT_BYTES) return null;
    return await inTurn(async () => {
      const input = await open();
      const image = sharp(input, {
        limitInputPixels: MAX_PIXELS,
        failOn: "error",
        pages: 1,
        autoOrient: true,
      });
      try {
        const { autoOrient, format } = await image.metadata();
        if (format === "heif" && autoOrient.width * autoOrient.height > MAX_AVIF_PIXELS) return null;
        const webp = await image
          .resize({ width: LONGEST_SIDE, height: LONGEST_SIDE, fit: "inside", withoutEnlargement: true })
          .webp({ quality: 80 })
          .timeout({ seconds: TIMEOUT_S })
          .toBuffer();
        return { width: autoOrient.width, height: autoOrient.height, webp };
      } catch {
        return null;
      }
    });
  };
}
