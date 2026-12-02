/** Native browser easing, with an immediate path for reduced motion. */
export const preferredScrollBehavior = (): ScrollBehavior =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";

let historyTarget: string | null = null;
export const markHistoryScroll = () => { historyTarget = window.location.href; };
export const clearHistoryScroll = () => { historyTarget = null; };
export const consumeHistoryScroll = () => {
  const restoring = historyTarget === window.location.href;
  historyTarget = null;
  return restoring;
};
