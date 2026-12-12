/** The footer's "pause motion" switch: stored per device, applied as html[data-motion="paused"]. */
export const MOTION_STORAGE_KEY = "frip_fan_motion";

export function readMotionPaused(storage: Pick<Storage, "getItem">): boolean {
  try {
    return storage.getItem(MOTION_STORAGE_KEY) === "paused";
  } catch {
    return false;
  }
}

export function writeMotionPaused(storage: Pick<Storage, "setItem" | "removeItem">, paused: boolean): void {
  try {
    if (paused) storage.setItem(MOTION_STORAGE_KEY, "paused");
    else storage.removeItem(MOTION_STORAGE_KEY);
  } catch {
    /* Storage unavailable: the choice holds for this page only. */
  }
}

export function setupMotionToggle(): void {
  const root = document.documentElement;
  const apply = (paused: boolean) => {
    if (paused) root.dataset.motion = "paused";
    else delete root.dataset.motion;
    document.querySelectorAll<HTMLButtonElement>("[data-motion-toggle]").forEach((button) => {
      button.setAttribute("aria-pressed", String(paused));
      const label = button.querySelector("span");
      if (label) label.textContent = (paused ? button.dataset.resumeLabel : button.dataset.pauseLabel) ?? "";
    });
  };
  apply(readMotionPaused(localStorage));
  document.querySelectorAll<HTMLButtonElement>("[data-motion-toggle]").forEach((button) => {
    if (button.dataset.bound === "true") return;
    button.dataset.bound = "true";
    button.addEventListener("click", () => {
      const paused = root.dataset.motion !== "paused";
      writeMotionPaused(localStorage, paused);
      apply(paused);
    });
  });
}
