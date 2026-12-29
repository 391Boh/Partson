"use client";

// Camera barcode reading. Android Chrome has a native BarcodeDetector; iPhone
// Safari does not, so the zxing-wasm ponyfill is loaded on demand, with its
// WASM served from this site (public/vendor) instead of a CDN.

type DetectedBarcode = { rawValue: string; format: string };
type Detector = { detect: (source: CanvasImageSource) => Promise<DetectedBarcode[]> };
type DetectorConstructor = {
  new (options?: { formats?: string[] }): Detector;
  getSupportedFormats?: () => Promise<string[]>;
};

const FORMATS = [
  "ean_13",
  "ean_8",
  "upc_a",
  "upc_e",
  "code_128",
  "code_39",
  "code_93",
  "itf",
  "codabar",
  "qr_code",
  "data_matrix",
];

export const ZXING_WASM_URL = "/vendor/zxing-reader-3.1.9.wasm";

let detectorPromise: Promise<Detector> | null = null;

const createDetector = async (): Promise<Detector> => {
  const Native = (globalThis as { BarcodeDetector?: DetectorConstructor }).BarcodeDetector;
  if (Native?.getSupportedFormats) {
    const supported = await Native.getSupportedFormats().catch(() => [] as string[]);
    const formats = FORMATS.filter((format) => supported.includes(format));
    if (formats.includes("ean_13") && formats.includes("code_128")) return new Native({ formats });
  }
  const ponyfill = await import("barcode-detector/ponyfill");
  ponyfill.prepareZXingModule({
    overrides: {
      locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? ZXING_WASM_URL : prefix + path),
    },
  });
  return new (ponyfill.BarcodeDetector as unknown as DetectorConstructor)({ formats: FORMATS });
};

export const getBarcodeDetector = () => {
  detectorPromise ??= createDetector().catch((error) => {
    detectorPromise = null;
    throw error;
  });
  return detectorPromise;
};

export const cameraSupported = () =>
  typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia);

export const openRearCamera = () =>
  navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: { ideal: "environment" },
      width: { ideal: 1280 },
      height: { ideal: 720 },
    },
  });

/** Torch on phones that expose it (most Android); iPhone Safari does not. */
export const setTorch = async (stream: MediaStream, on: boolean) => {
  const track = stream.getVideoTracks()[0];
  const capabilities = (track?.getCapabilities?.() ?? {}) as { torch?: boolean };
  if (!track || !capabilities.torch) return false;
  await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
  return true;
};

export const hasTorch = (stream: MediaStream) => {
  const track = stream.getVideoTracks()[0];
  return Boolean((track?.getCapabilities?.() as { torch?: boolean } | undefined)?.torch);
};
