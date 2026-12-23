import sharp from "sharp";

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 675;

// A valid WebP can still be unreadable, for example red lettering on a
// matching red plate. Check the rendered thumbnail against its corner.
export async function verifyLogoCard(input, name) {
  const image = sharp(input);
  const { width, height, format } = await image.metadata();
  if (width !== CARD_WIDTH || height !== CARD_HEIGHT || format !== "webp") {
    throw new Error(`${name}: invalid logo card format or size`);
  }
  const pixels = await image.resize(160, 90).removeAlpha().toColourspace("srgb").raw().toBuffer();
  let visible = 0;
  for (let i = 0; i < pixels.length; i += 3) {
    const distance = Math.abs(pixels[i] - pixels[0]) +
      Math.abs(pixels[i + 1] - pixels[1]) + Math.abs(pixels[i + 2] - pixels[2]);
    if (distance > 64) visible++;
  }
  if (visible < 160 * 90 * 0.005) throw new Error(`${name}: blank or low-contrast logo card`);
}
