import { describe, expect, it } from "bun:test";
import { useTestDom } from "../../../test/dom";
import { SiteHeader } from "./SiteHeader";

const dom = useTestDom();
const balance = { available: 24, allowance: 30, reserved: 0, resetsAt: 0 };
const skeletons = (view: ReturnType<typeof dom.render>) => [...view.container.querySelectorAll(".story-skeleton")].map(node => node.className.split(" ")[1]);

describe("SiteHeader", () => {
  it("holds the credits and My creations places with hidden skeletons while auth loads, under one status", () => {
    const view = dom.render(<SiteHeader authLoading signIn={<button>Sign in</button>} />);
    expect(skeletons(view)).toEqual(["story-credit-skeleton", "story-library-skeleton"]);
    for (const node of view.container.querySelectorAll(".story-skeleton")) expect(node.getAttribute("aria-hidden")).toBe("true");
    expect(view.getAllByRole("status")).toHaveLength(1);
    expect(view.getByRole("status", { name: "Loading account" })).toBeDefined();
    expect(view.queryByRole("link", { name: "My creations" })).toBeNull();
  });

  it("keeps the credits skeleton until the balance arrives, then shows the credits and My creations", () => {
    const view = dom.render(<SiteHeader isSignedIn account={<button>Account</button>} />);
    expect(skeletons(view)).toEqual(["story-credit-skeleton"]);
    expect(view.getByRole("link", { name: "My creations" }).getAttribute("href")).toBe("/library");
    view.rerender(<SiteHeader isSignedIn balance={balance} account={<button>Account</button>} current="library" />);
    expect(skeletons(view)).toEqual([]);
    expect(view.getByText(/24 credits/)).toBeDefined();
    expect(view.getByRole("link", { name: "My creations" }).getAttribute("aria-current")).toBe("page");
    expect(view.container.querySelector(".story-credit-count")?.textContent).not.toContain("reserved");
  });

  it("keeps reserved credits in the tooltip and the screen reader text only", () => {
    const view = dom.render(<SiteHeader isSignedIn balance={{ ...balance, reserved: 1 }} account={<button>Account</button>} />);
    expect(view.getByTitle("24 of 30 credits available, 1 reserved")).toBeDefined();
    expect(view.getByText(", 1 reserved").className).toBe("sr-only");
  });

  it("shows no skeletons or library link once known signed out, and none when credits are unavailable", () => {
    const view = dom.render(<SiteHeader signIn={<button>Sign in</button>} />);
    expect(skeletons(view)).toEqual([]);
    expect(view.queryByRole("link", { name: "My creations" })).toBeNull();
    view.rerender(<SiteHeader isSignedIn balance={null} account={<button>Account</button>} />);
    expect(skeletons(view)).toEqual([]);
  });
});
