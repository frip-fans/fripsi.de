/**
 * Stamps land once as they scroll into view: up to three in a row, 80ms apart; the rest just show.
 * Stamps already on screen when the page opens are left alone, so nothing flashes on load.
 */
const MAX_IN_A_ROW = 3;
const STEP_MS = 80;

let observer: IntersectionObserver | undefined;

export function setupStampMotion(): void {
  observer?.disconnect();
  observer = undefined;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || !("IntersectionObserver" in window)) return;
  const stamps = [...document.querySelectorAll<HTMLElement>(".stamp")];
  if (!stamps.length) return;
  let initial = true;
  observer = new IntersectionObserver((entries) => {
    const entering = entries.filter((entry) => entry.isIntersecting).map((entry) => entry.target as HTMLElement);
    entering.forEach((stamp) => observer?.unobserve(stamp));
    if (initial) { initial = false; return; }
    if (document.documentElement.dataset.motion === "paused") return;
    entering.slice(0, MAX_IN_A_ROW).forEach((stamp, index) => {
      stamp.style.setProperty("--stamp-delay", `${index * STEP_MS}ms`);
      stamp.classList.remove("is-landing");
      void stamp.offsetWidth;
      stamp.classList.add("is-landing");
    });
  }, { threshold: .6 });
  stamps.forEach((stamp) => observer!.observe(stamp));
}
