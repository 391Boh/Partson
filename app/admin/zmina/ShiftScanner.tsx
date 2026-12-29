// Client module: imported by ShiftPanel.tsx ("use client").
import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CameraOff, Flashlight, Loader2 } from "lucide-react";

import { cameraSupported, getBarcodeDetector, hasTorch, openRearCamera, setTorch } from "./barcode-scanner";

const SCAN_REPEAT_MS = 2500;
const WEDGE_MAX_GAP_MS = 45;
const WEDGE_MIN_LENGTH = 4;

/** USB / Bluetooth barcode scanners type the code as fast keystrokes ending in
 *  Enter. A burst like that anywhere on the page counts as a scan, except in
 *  fields marked data-no-scan (comments, reasons). */
export function useHardwareScanner(onScan: (value: string) => void, enabled = true) {
  const onScanRef = useRef(onScan);
  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  useEffect(() => {
    if (!enabled) return;
    let buffer = "";
    let last = 0;
    let gaps: number[] = [];
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("[data-no-scan]")) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const now = performance.now();
      if (event.key === "Enter") {
        const fast = gaps.length >= WEDGE_MIN_LENGTH - 1 && gaps.every((gap) => gap < WEDGE_MAX_GAP_MS);
        if (buffer.length >= WEDGE_MIN_LENGTH && fast && now - last < 200) {
          event.preventDefault();
          event.stopPropagation();
          if (target instanceof HTMLInputElement) target.value = "";
          onScanRef.current(buffer);
        }
        buffer = "";
        gaps = [];
        return;
      }
      if (event.key.length !== 1) return;
      if (now - last > 300) {
        buffer = "";
        gaps = [];
      } else if (buffer) {
        gaps.push(now - last);
      }
      buffer += event.key;
      last = now;
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [enabled]);
}

export function ShiftScanner({ onScan, hint }: { onScan: (value: string) => void; hint: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const lastRef = useRef<{ value: string; at: number }>({ value: "", at: 0 });
  const onScanRef = useRef(onScan);
  const [active, setActive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState("");
  const [torch, setTorchState] = useState<boolean | null>(null);
  const [flash, setFlash] = useState(0);

  useEffect(() => {
    onScanRef.current = onScan;
  }, [onScan]);

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setActive(false);
    setTorchState(null);
  }, []);

  const start = useCallback(async () => {
    setError("");
    if (!cameraSupported()) {
      setError("Камера недоступна в цьому браузері. Скористайтеся сканером або введіть код.");
      return;
    }
    setStarting(true);
    try {
      const [stream] = await Promise.all([openRearCamera(), getBarcodeDetector()]);
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        await video.play().catch(() => undefined);
      }
      setTorchState(hasTorch(stream) ? false : null);
      setActive(true);
    } catch (cause) {
      stop();
      const name = cause instanceof DOMException ? cause.name : "";
      setError(
        name === "NotAllowedError"
          ? "Доступ до камери заборонено. Дозвольте камеру для partson.shop у налаштуваннях браузера."
          : name === "NotFoundError"
            ? "Камеру не знайдено. Скористайтеся сканером або введіть код."
            : "Не вдалося запустити камеру. Скористайтеся сканером або введіть код."
      );
    } finally {
      setStarting(false);
    }
  }, [stop]);

  // ~6 frames a second is plenty for a held-still label and keeps the phone
  // cool. Stops with the camera and while the tab is hidden.
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    let timer = 0;
    const tick = async () => {
      if (stopped) return;
      const video = videoRef.current;
      if (video && video.readyState >= 2 && !document.hidden) {
        try {
          const detector = await getBarcodeDetector();
          const codes = await detector.detect(video);
          const value = codes.find((code) => code.rawValue.trim())?.rawValue.trim();
          const now = Date.now();
          if (value && (value !== lastRef.current.value || now - lastRef.current.at > SCAN_REPEAT_MS)) {
            lastRef.current = { value, at: now };
            setFlash((count) => count + 1);
            onScanRef.current(value);
          }
        } catch {
          /* a frame that failed to decode */
        }
      }
      timer = window.setTimeout(tick, 160);
    };
    void tick();
    const onHidden = () => {
      if (document.hidden) stop();
    };
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [active, stop]);

  useEffect(() => stop, [stop]);

  const toggleTorch = async () => {
    if (!streamRef.current || torch === null) return;
    const next = !torch;
    if (await setTorch(streamRef.current, next).catch(() => false)) setTorchState(next);
  };

  return (
    <section aria-label="Сканер штрихкодів" className="shift-scanner" data-active={active ? "true" : undefined}>
      <video ref={videoRef} className="shift-video" hidden={!active} muted playsInline aria-label="Зображення з камери" />
      {active ? <span key={flash} className="shift-reticle" data-hit={flash > 0 ? "true" : undefined} aria-hidden /> : null}
      {!active ? (
        <div className="shift-scanner-idle">
          <button type="button" className="shift-button shift-button-primary" onClick={() => void start()} disabled={starting}>
            {starting ? <Loader2 className="h-5 w-5 animate-spin" aria-hidden /> : <Camera className="h-5 w-5" aria-hidden />}
            Сканувати камерою
          </button>
          {error ? <p className="text-sm text-amber-200">{error}</p> : <p className="shift-muted">{hint}</p>}
        </div>
      ) : (
        <div className="shift-scanner-bar">
          {torch !== null ? (
            <button type="button" className="shift-icon-button" onClick={() => void toggleTorch()} aria-pressed={torch} aria-label="Ліхтарик">
              <Flashlight className="h-4 w-4" aria-hidden />
            </button>
          ) : null}
          <button type="button" className="shift-icon-button" onClick={stop} aria-label="Вимкнути камеру">
            <CameraOff className="h-4 w-4" aria-hidden />
          </button>
        </div>
      )}
    </section>
  );
}
