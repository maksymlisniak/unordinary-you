import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { useTestDom } from "../../../test/dom";
import { clearStorySignInDraft, readStorySignInDraft, saveSignInDraft, saveStorySignInDraft, takeSignInDraft } from "./signInDraft";

useTestDom();
beforeAll(() => { Object.defineProperty(window, "indexedDB", { configurable: true, value: new IDBFactory() }); });
afterEach(() => window.sessionStorage.clear());

describe("sign-in draft", () => {
  it("restores the chosen step and photo once after a redirect", async () => {
    const photo = new File([new Uint8Array([1, 2, 3])], "portrait.jpg", { type: "image/jpeg", lastModified: 123 });
    await saveSignInDraft({ mood: "mystery", subject: "woman", chosenSlug: "dream-fragment", photo });
    const draft = await takeSignInDraft();
    expect(draft).toMatchObject({ mood: "mystery", subject: "woman", chosenSlug: "dream-fragment" });
    expect(draft?.photo?.name).toBe("portrait.jpg");
    expect(draft?.photo?.type).toBe("image/jpeg");
    expect([...new Uint8Array(await draft!.photo!.arrayBuffer())]).toEqual([1, 2, 3]);
    expect(await takeSignInDraft()).toBeNull();
  });

  it("preserves the story and its upload through repeated sign-in redirects without touching the portrait draft", async () => {
    const photo = new File(["reference"], "story.webp", { type: "image/webp" });
    await saveSignInDraft({ mood: "calm", subject: "man", chosenSlug: "quiet-light", photo: null });
    await saveStorySignInDraft({
      format: "comicBook", mood: "newsprint-pop", theme: "The bakery in the moon", story: "A story draft", photo,
    });
    for (let redirect = 0; redirect < 2; redirect++) {
      const recovered = await readStorySignInDraft();
      expect(recovered).toMatchObject({ format: "comicBook", theme: "The bakery in the moon", story: "A story draft" });
      expect(recovered?.photo?.name).toBe("story.webp");
      expect(await recovered?.photo?.text()).toBe("reference");
    }
    await clearStorySignInDraft();
    expect(await readStorySignInDraft()).toBeNull();
    expect((await takeSignInDraft())?.chosenSlug).toBe("quiet-light");
  });

  it("does not restore an expired draft", async () => {
    const originalNow = Date.now;
    try {
      Date.now = () => 1_000_000_000;
      await saveSignInDraft({ mood: "calm", subject: "man", chosenSlug: "quiet-light", photo: null });
      Date.now = () => 1_000_000_000 + 30 * 60 * 1000;
      expect(await takeSignInDraft()).toBeNull();
    } finally { Date.now = originalNow; }
  });

  it("keeps independent drafts for different tabs", async () => {
    await saveSignInDraft({ mood: "calm", subject: "man", chosenSlug: "quiet-light", photo: null });
    const first = window.sessionStorage.getItem("portrait-sign-in-draft")!;
    window.sessionStorage.removeItem("portrait-sign-in-draft");
    await saveSignInDraft({ mood: "energy", subject: "woman", chosenSlug: "motion-poetry", photo: null });
    expect((await takeSignInDraft())?.chosenSlug).toBe("motion-poetry");
    window.sessionStorage.setItem("portrait-sign-in-draft", first);
    expect((await takeSignInDraft())?.chosenSlug).toBe("quiet-light");
  });
});
