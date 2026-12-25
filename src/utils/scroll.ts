/**
 * Instantly scrolls the main document viewport back to the top (y = 0),
 * overriding CSS `scroll-behavior: smooth` and handling mobile WebView quirks.
 */
export function scrollPageToTop(withRaf = false): void {
  if (typeof window === 'undefined') return;

  const doScroll = () => {
    try {
      window.scrollTo({top: 0, left: 0, behavior: 'instant' as ScrollBehavior});
    } catch {
      window.scrollTo(0, 0);
    }
    document.documentElement.scrollTop = 0;
    document.body.scrollTop = 0;
  };

  doScroll();
  if (withRaf && typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(doScroll);
  }
}
