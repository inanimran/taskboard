import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { loadPreviews, type MakePreview } from "./previews";

const bytes = (text: string) => new Uint8Array(Buffer.from(text, "latin1"));
let makePreview: MakePreview;
beforeAll(async () => {
  makePreview = await loadPreviews();
});

describe("previews", () => {
  const picture = (width: number, height: number) =>
    sharp({ create: { width, height, channels: 3, background: "#48a" } });
  const preview = (data: Uint8Array) => makePreview(data.byteLength, async () => data);

  it("makes a small picture the right way up, without what the camera wrote", async () => {
    const photo = await picture(2400, 1000)
      .withExif({ IFD0: { Copyright: "somebody", Orientation: "6" } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    expect((await sharp(photo).metadata()).exif).toBeDefined();
    const made = await preview(photo);
    expect(made).toMatchObject({ width: 1000, height: 2400 });
    const { format, width, height, exif, orientation } = await sharp(made?.webp).metadata();
    expect({ format, width, height, exif, orientation }).toEqual({
      format: "webp",
      width: 500,
      height: 1200,
      exif: undefined,
      orientation: undefined,
    });
  });

  it("reads every kind that is shown, and does not enlarge", async () => {
    for (const type of ["png", "jpeg", "gif", "webp", "avif"] as const) {
      const made = await preview(await picture(40, 30).toFormat(type).toBuffer());
      expect(made, type).toMatchObject({ width: 40, height: 30 });
      expect((await sharp(made?.webp).metadata()).width, type).toBe(40);
    }
  });

  it("shows the first picture of an animation", async () => {
    const frames = await sharp(
      Buffer.concat([Buffer.alloc(20 * 20 * 3, 10), Buffer.alloc(20 * 20 * 3, 200)]),
      { raw: { width: 20, height: 40, channels: 3, pageHeight: 20 } },
    )
      .gif()
      .toBuffer();
    expect((await sharp(frames).metadata()).pages).toBe(2);
    expect(await preview(frames)).toMatchObject({ width: 20, height: 20 });
  });

  it("gives up on what is broken, too large or something else", async () => {
    const png = await picture(300, 300).png().toBuffer();
    expect(await preview(png.subarray(0, png.length / 2))).toBeNull();
    expect(await preview(bytes("\x89PNG\r\n\x1a\nno picture"))).toBeNull();
    expect(await preview(bytes('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>'))).toBeNull();
    // It says it is far larger than it is, which costs nobody any memory.
    const bomb = Buffer.from(png);
    bomb.writeUInt32BE(60_000, 16);
    bomb.writeUInt32BE(60_000, 20);
    expect(await preview(bomb)).toBeNull();
    expect(await preview(await picture(5000, 4000).avif({ effort: 0 }).toBuffer())).toBeNull();
    const opened: string[] = [];
    await makePreview(51 * 1024 * 1024, async () => {
      opened.push("huge");
      return png;
    });
    expect(opened).toEqual([]);
  });

  it("goes on after a file that could not be read", async () => {
    const png = await picture(10, 10).png().toBuffer();
    const failing = makePreview(1, async () => {
      throw new Error("gone");
    });
    const next = preview(png);
    await expect(failing).rejects.toThrow("gone");
    expect(await next).toMatchObject({ width: 10 });
  });
});
