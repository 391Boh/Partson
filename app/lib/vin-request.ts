declare global {
  interface Window {
    __partsonPendingVinRequest?: boolean;
  }
}

// The hero can hydrate before the header's event listener. Keep that first
// click until the header is ready instead of silently dropping the request.
export function openVinRequest() {
  window.__partsonPendingVinRequest = true;
  window.dispatchEvent(new Event("openAccountVin"));
}

export function consumePendingVinRequest() {
  const pending = window.__partsonPendingVinRequest === true;
  window.__partsonPendingVinRequest = false;
  return pending;
}
