import { describe, expect, it } from "bun:test";
import { relativeTime } from "./relativeTime";

describe("relative time", () => {
  const now = new Date(2026, 11, 12, 15, 30).getTime();
  const minutes = (count: number) => now - count * 60_000;
  it("labels recent moments, minutes, hours, yesterday and older dates", () => {
    expect(relativeTime(now - 20_000, now)).toBe("now");
    expect(relativeTime(minutes(1), now)).toBe("1 minute ago");
    expect(relativeTime(minutes(59), now)).toBe("59 minutes ago");
    expect(relativeTime(minutes(60), now)).toBe("1 hour ago");
    expect(relativeTime(new Date(2026, 11, 12, 0, 5).getTime(), now)).toBe("15 hours ago");
    expect(relativeTime(new Date(2026, 11, 11, 23, 50).getTime(), now)).toBe("yesterday");
    expect(relativeTime(new Date(2026, 11, 11, 1).getTime(), now)).toBe("yesterday");
    expect(relativeTime(new Date(2026, 11, 10, 23).getTime(), now)).toBe("Dec 10");
    expect(relativeTime(new Date(2025, 11, 3).getTime(), now)).toBe("Dec 3, 2025");
    expect(relativeTime(now + 5_000, now)).toBe("now");
  });
});
