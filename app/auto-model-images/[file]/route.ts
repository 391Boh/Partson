import { readFile } from "node:fs/promises";

import { PUBLIC_FILE_PATTERN, publicFilePath } from "app/lib/auto-model-images/store";

export const runtime = "nodejs";

// Car-model photos from the persistent store (AUTO_MODEL_IMAGES_DIR). Every
// file name carries the version hash, so a URL never changes content and
// can be cached for a year; a replaced photo gets a new name. In production
// nginx may serve the same directory directly (see docs/auto-model-images.md).
export async function GET(_request: Request, context: { params: Promise<{ file: string }> }) {
  const { file } = await context.params;
  if (!PUBLIC_FILE_PATTERN.test(file)) return new Response("Not found", { status: 404 });
  const body = await readFile(publicFilePath(file)).catch(() => null);
  if (!body) return new Response("Not found", { status: 404, headers: { "cache-control": "public, max-age=60" } });
  return new Response(new Uint8Array(body), {
    headers: {
      "content-type": "image/webp",
      "content-length": String(body.length),
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
}
