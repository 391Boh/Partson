"""Cut a car out of its background with rembg (real segmentation, not colour keying).

One file:   python segment.py <input> <output.png> [model]
Batch:      python segment.py --serve [model]
            reads "<input>\t<output>" lines on stdin, answers "ok" or "error <message>"
            per line, so a bulk import loads the model once.

Always a separate process: the shop's Node server never holds the model in memory.
Install once:  python3 -m venv .venv && .venv/bin/pip install "rembg[cpu]"
"""
import sys

from PIL import Image, ImageOps
from rembg import new_session, remove

DEFAULT_MODEL = "isnet-general-use"
# CPU only: on macOS onnxruntime otherwise tries CoreML, whose model compile
# can hang indefinitely; the server has no accelerator anyway.
PROVIDERS = ["CPUExecutionProvider"]


def cut(session, source: str, target: str) -> None:
    image = ImageOps.exif_transpose(Image.open(source)).convert("RGB")
    # The site's largest variant is 1200px: a 2000px cut-out is plenty, and
    # mask post-processing on 6000px originals costs minutes per photo.
    image.thumbnail((2000, 2000), Image.LANCZOS)
    # The model separates the car by shape, so white paint, chrome and light
    # wheels stay; post_process_mask smooths the mask edge.
    result = remove(image, session=session, post_process_mask=True)
    result.save(target, "PNG")


def serve(model: str) -> int:
    session = new_session(model, providers=PROVIDERS)
    print("ready", flush=True)
    for line in sys.stdin:
        line = line.rstrip("\n")
        if not line:
            continue
        try:
            source, target = line.split("\t", 1)
            cut(session, source, target)
            print("ok", flush=True)
        except Exception as error:  # report and keep serving
            print("error " + str(error).replace("\n", " ")[:300], flush=True)
    return 0


def main() -> int:
    if len(sys.argv) >= 2 and sys.argv[1] == "--serve":
        return serve(sys.argv[2] if len(sys.argv) > 2 else DEFAULT_MODEL)
    if len(sys.argv) < 3:
        print(__doc__, file=sys.stderr)
        return 2
    cut(new_session(sys.argv[3] if len(sys.argv) > 3 else DEFAULT_MODEL, providers=PROVIDERS), sys.argv[1], sys.argv[2])
    return 0


if __name__ == "__main__":
    sys.exit(main())
