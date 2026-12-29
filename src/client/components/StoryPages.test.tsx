import { describe, expect, it } from "bun:test";
import { useTestDom } from "../../../test/dom";
import { StoryPages } from "./StoryPages";

const dom = useTestDom();
const manifest = { format: "childrensBook", title: "The Clock Station", language: "en", pages: [{ kind: "cover" as const }, { kind: "book" as const, text: "One." }, { kind: "book" as const, text: "Two." }] };
const open = () => {
  const view = dom.render(<StoryPages manifest={manifest} images={[]} />);
  return { view, book: view.getByRole("region", { name: "The Clock Station" }), next: view.getByRole("button", { name: "Next page" }), previous: view.getByRole("button", { name: "Previous page" }) };
};

describe("story pages", () => {
  it("turns forward with ArrowRight and back with ArrowLeft", () => {
    const { view, book } = open();
    dom.fireEvent.keyDown(book, { key: "ArrowRight" });
    expect(view.getByText(/2 of 3/)).toBeDefined();
    dom.fireEvent.keyDown(book, { key: "ArrowLeft" });
    expect(view.getByText(/1 of 3/)).toBeDefined();
  });

  it("moves focus to the other button when the pressed one is disabled at the first and last page", () => {
    const { next, previous } = open();
    const focused = () => dom.document.activeElement?.getAttribute("aria-label");
    next.focus();
    dom.fireEvent.click(next);
    expect(focused()).toBe("Next page");
    dom.fireEvent.click(next);
    expect(focused()).toBe("Previous page");
    dom.fireEvent.click(previous);
    expect(focused()).toBe("Previous page");
    dom.fireEvent.click(previous);
    expect(focused()).toBe("Next page");
  });
});
