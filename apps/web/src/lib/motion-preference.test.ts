import { describe, expect, it } from "vitest";
import { MOTION_STORAGE_KEY, readMotionPaused, writeMotionPaused } from "./motion-preference";

const memoryStorage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
    values,
  };
};

describe("motion preference", () => {
  it("defaults to running", () => {
    expect(readMotionPaused(memoryStorage())).toBe(false);
  });
  it("remembers a pause and clears it on resume", () => {
    const storage = memoryStorage();
    writeMotionPaused(storage, true);
    expect(storage.values.get(MOTION_STORAGE_KEY)).toBe("paused");
    expect(readMotionPaused(storage)).toBe(true);
    writeMotionPaused(storage, false);
    expect(storage.values.has(MOTION_STORAGE_KEY)).toBe(false);
  });
  it("treats unreadable storage as running", () => {
    expect(readMotionPaused({ getItem: () => { throw new Error("blocked"); } })).toBe(false);
  });
});
