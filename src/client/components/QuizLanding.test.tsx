import { describe, expect, it } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { saveSignInDraft, takeSignInDraft } from "../lib/signInDraft";
import { useTestDom } from "../../../test/dom";
import { portraitQuiz } from "../../server/styles/quiz";
import { PUBLIC_STYLE_CATALOG } from "../../server/db/style-catalog";
import { examplesForStyle } from "../../server/styles/examples";
import QuizLanding from "./QuizLanding";

const dom = useTestDom();
const styles = PUBLIC_STYLE_CATALOG.map((style, index) => ({ ...style, id: index + 1, examples: examplesForStyle(style.slug) }));

describe("portrait quiz", () => {
  it("introduces the service as a profile picture creator for social accounts", async () => {
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => Response.json(String(input).endsWith("portrait-quiz") ? portraitQuiz : { items: styles })) as unknown as typeof fetch;
    try {
      const view = dom.render(<QuizLanding />);
      expect(view.getByRole("heading", { level: 1, name: /a profile picture that feels like you/i })).toBeDefined();
      expect(view.getByText(/profile picture for your social accounts/i)).toBeDefined();
      await view.findByRole("button", { name: /quiet/i });
    } finally { globalThis.fetch = original; }
  });
  for (const mood of portraitQuiz.moods) {
    for (const choice of portraitQuiz.directions[mood.id]) {
      it(`recommends ${choice.slug} after ${mood.id} and ${choice.name}`, async () => {
        const original = globalThis.fetch;
        globalThis.fetch = (async (input: string | URL | Request) => Response.json(String(input).endsWith("portrait-quiz") ? portraitQuiz : { items: styles })) as unknown as typeof fetch;
        try {
          const view = dom.render(<QuizLanding />);
          dom.fireEvent.click(await view.findByRole("button", { name: new RegExp(mood.name, "i") }));
          dom.fireEvent.click(view.getByRole("button", { name: new RegExp(choice.name, "i") }));
          expect(view.getByRole("heading", { name: styles.find((style) => style.slug === choice.slug)!.name })).toBeDefined();
          expect(view.getByText("Before → After")).toBeDefined();
          expect(view.getByLabelText("Upload reference portrait")).toBeDefined();
        } finally { globalThis.fetch = original; }
      });
    }
  }
  for (const [randomValue, subject] of [[0.1, "woman"], [0.9, "man"]] as const) {
    it(`uses the same ${subject} examples for all choices and the result`, async () => {
      const originalFetch = globalThis.fetch;
      const originalRandom = Math.random;
      globalThis.fetch = (async (input: string | URL | Request) => Response.json(String(input).endsWith("portrait-quiz") ? portraitQuiz : { items: styles })) as unknown as typeof fetch;
      try {
        const view = dom.render(<QuizLanding />);
        const first = await view.findByRole("button", { name: /Quiet/i });
        Math.random = () => randomValue;
        dom.fireEvent.click(first);
        Math.random = originalRandom;
        for (const choice of portraitQuiz.directions.calm) {
          const button = view.getByRole("button", { name: new RegExp(choice.name, "i") });
          expect(button.querySelector("img")?.getAttribute("src")).toBe(`/images/optimized/${subject}-${choice.slug}.webp`);
        }
        dom.fireEvent.click(view.getByRole("button", { name: /Soft daylight/i }));
        expect(view.container.querySelector("[data-before-example]")?.getAttribute("src")).toBe(`/images/optimized/${subject}.webp`);
        expect(view.getByAltText("Quiet Light example").getAttribute("src")).toBe(`/images/optimized/${subject}-quiet-light.webp`);
      } finally { Math.random = originalRandom; globalThis.fetch = originalFetch; }
    });
  }

  it("restores the selected style, example subject and uploaded photo after sign-in", async () => {
    const originalFetch = globalThis.fetch;
    const originalIndexedDB = Object.getOwnPropertyDescriptor(window, "indexedDB");
    Object.defineProperty(window, "indexedDB", { configurable: true, value: new IDBFactory() });
    window.sessionStorage.clear();
    globalThis.fetch = (async (input: string | URL | Request) => Response.json(String(input).endsWith("portrait-quiz") ? portraitQuiz : { items: styles })) as unknown as typeof fetch;
    try {
      await saveSignInDraft({ mood: "mystery", subject: "woman", chosenSlug: "dream-fragment", photo: new File([new Uint8Array([1, 2, 3])], "my-photo.jpg", { type: "image/jpeg" }) });
      const view = dom.render(<QuizLanding />);
      await view.findByRole("heading", { name: "Dream Fragment" });
      expect(view.container.querySelector("[data-before-example]")?.getAttribute("src")).toBe("/images/optimized/woman.webp");
      expect(view.getByAltText("Your uploaded reference portrait")).toBeDefined();
      expect(view.getByText("my-photo.jpg")).toBeDefined();
      expect((await takeSignInDraft())?.photo?.name).toBe("my-photo.jpg");
    } finally {
      globalThis.fetch = originalFetch; window.sessionStorage.clear();
      if (originalIndexedDB) Object.defineProperty(window, "indexedDB", originalIndexedDB);
      else Reflect.deleteProperty(window, "indexedDB");
    }
  });

  it("keeps the selected photo and style through consecutive sign-in redirects", async () => {
    const originalFetch = globalThis.fetch;
    const originalIndexedDB = Object.getOwnPropertyDescriptor(window, "indexedDB");
    Object.defineProperty(window, "indexedDB", { configurable: true, value: new IDBFactory() });
    window.sessionStorage.clear();
    globalThis.fetch = (async (input: string | URL | Request) => Response.json(String(input).endsWith("portrait-quiz") ? portraitQuiz : { items: styles })) as unknown as typeof fetch;
    try {
      await saveSignInDraft({ mood: "mystery", subject: "woman", chosenSlug: "dream-fragment", photo: new File([new Uint8Array([1, 2, 3])], "my-photo.jpg", { type: "image/jpeg" }) });
      const first = dom.render(<QuizLanding />);
      await first.findByRole("heading", { name: "Dream Fragment" });
      first.unmount();
      const second = dom.render(<QuizLanding />);
      await second.findByRole("heading", { name: "Dream Fragment" }, { timeout: 500 });
      expect(second.getByAltText("Your uploaded reference portrait")).toBeDefined();
      expect(second.getByText("my-photo.jpg")).toBeDefined();
    } finally {
      globalThis.fetch = originalFetch; window.sessionStorage.clear();
      if (originalIndexedDB) Object.defineProperty(window, "indexedDB", originalIndexedDB);
      else Reflect.deleteProperty(window, "indexedDB");
    }
  });

  it("starts fresh when returning home even if a sign-in draft exists", async () => {
    const originalFetch = globalThis.fetch;
    const originalIndexedDB = Object.getOwnPropertyDescriptor(window, "indexedDB");
    Object.defineProperty(window, "indexedDB", { configurable: true, value: new IDBFactory() });
    window.sessionStorage.clear();
    globalThis.fetch = (async (input: string | URL | Request) => Response.json(String(input).endsWith("portrait-quiz") ? portraitQuiz : { items: styles })) as unknown as typeof fetch;
    try {
      await saveSignInDraft({ mood: "mystery", subject: "woman", chosenSlug: "dream-fragment", photo: null });
      window.history.replaceState(null, "", "/?start=over");
      const view = dom.render(<QuizLanding />);
      await view.findByRole("button", { name: /quiet/i });
      expect(view.queryByRole("heading", { name: "Dream Fragment" })).toBeNull();
      expect(await takeSignInDraft()).toBeNull();
    } finally {
      window.history.replaceState(null, "", "/");
      globalThis.fetch = originalFetch; window.sessionStorage.clear();
      if (originalIndexedDB) Object.defineProperty(window, "indexedDB", originalIndexedDB);
      else Reflect.deleteProperty(window, "indexedDB");
    }
  });

  it("transitions from the original to the selected example in one frame after both load", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => Response.json(String(input).endsWith("portrait-quiz") ? portraitQuiz : { items: styles })) as unknown as typeof fetch;
    try {
      const view = dom.render(<QuizLanding />);
      dom.fireEvent.click(await view.findByRole("button", { name: /Quiet/i }));
      dom.fireEvent.click(view.getByRole("button", { name: /Soft daylight/i }));
      const before = view.container.querySelector("[data-before-example]")!;
      const after = view.getByAltText("Quiet Light example");
      expect(before.parentElement).toBe(after.parentElement);
      dom.fireEvent.load(before);
      expect(before.classList.contains("style-example-transition")).toBe(false);
      dom.fireEvent.load(after);
      expect(before.classList.contains("style-example-transition")).toBe(true);
    } finally { globalThis.fetch = originalFetch; }
  });

  it("scrolls to the top when navigating between steps", async () => {
    const originalFetch = globalThis.fetch;
    const originalScroll = window.scrollTo;
    const calls: ScrollToOptions[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => Response.json(String(input).endsWith("portrait-quiz") ? portraitQuiz : { items: styles })) as unknown as typeof fetch;
    window.scrollTo = ((options: ScrollToOptions) => { calls.push(options); }) as typeof window.scrollTo;
    try {
      const view = dom.render(<QuizLanding />);
      dom.fireEvent.click(await view.findByRole("button", { name: /Quiet/i }));
      dom.fireEvent.click(view.getByRole("button", { name: /Soft daylight/i }));
      dom.fireEvent.popState(window, { state: { portraitQuiz: { mood: "calm", chosenSlug: null, subject: "woman" } } });
      await view.findByRole("heading", { name: /what kind of image/i });
      expect(calls).toHaveLength(3);
      expect(calls.every((call) => call.top === 0)).toBe(true);
    } finally { globalThis.fetch = originalFetch; window.scrollTo = originalScroll; }
  });

  it("restores quiz steps on browser back and forward", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => Response.json(String(input).endsWith("portrait-quiz") ? portraitQuiz : { items: styles })) as unknown as typeof fetch;
    try {
      const view = dom.render(<QuizLanding />);
      dom.fireEvent.click(await view.findByRole("button", { name: /quiet/i }));
      const moodState = window.history.state;
      dom.fireEvent.click(view.getByRole("button", { name: /soft daylight/i }));
      const styleState = window.history.state;
      dom.fireEvent.popState(window, { state: moodState });
      expect(view.getByRole("heading", { name: /what kind of image/i })).toBeDefined();
      dom.fireEvent.popState(window, { state: styleState });
      expect(view.getByRole("heading", { name: "Quiet Light" })).toBeDefined();
      dom.fireEvent.popState(window, { state: { portraitQuiz: { mood: null, chosenSlug: null, subject: null } } });
      expect(view.getByRole("heading", { name: /what mood/i })).toBeDefined();
    } finally { globalThis.fetch = originalFetch; }
  });

});
