import { afterEach, beforeAll, describe, expect, it } from "bun:test";
import { IDBFactory } from "fake-indexeddb";
import { useTestDom } from "../../../test/dom";
import { clearFlowDraft, readFlowDraft, saveFlowDraft, saveSignInDraft, takeSignInDraft } from "./signInDraft";

useTestDom();
beforeAll(() => { Object.defineProperty(window, "indexedDB", { configurable: true, value: new IDBFactory() }); });
afterEach(() => window.sessionStorage.clear());

describe("sign-in draft store", () => {
  it("keeps the step, choices and photo of each flow separately through repeated redirects", async () => {
    const photo = new File(["reference"], "story.webp", { type: "image/webp", lastModified: 123 });
    await saveFlowDraft("story", { step: "photo", values: { format: "comicBook", mood: "newsprint-pop", theme: "The bakery in the moon", story: "A story draft" }, photo });
    await saveFlowDraft("portrait", { step: "photo", values: { style: "crayon" }, photo: new File([new Uint8Array([1, 2, 3])], "me.jpg", { type: "image/jpeg" }) });
    for (let redirect = 0; redirect < 2; redirect++) {
      const recovered = await readFlowDraft("story");
      expect(recovered).toMatchObject({ step: "photo", values: { format: "comicBook", theme: "The bakery in the moon", story: "A story draft" } });
      expect(recovered?.photo?.name).toBe("story.webp");
      expect(recovered?.photo?.lastModified).toBe(123);
      expect(await recovered?.photo?.text()).toBe("reference");
    }
    await clearFlowDraft("story");
    expect(await readFlowDraft("story")).toBeNull();
    const portrait = await readFlowDraft("portrait");
    expect(portrait).toMatchObject({ step: "photo", values: { style: "crayon" } });
    expect([...new Uint8Array(await portrait!.photo!.arrayBuffer())]).toEqual([1, 2, 3]);
  });

  it("does not restore an expired draft and drops unsupported photos", async () => {
    const originalNow = Date.now;
    try {
      Date.now = () => 1_000_000_000;
      await saveFlowDraft("portrait", { step: "photo", values: { style: "crayon" }, photo: new File(["x"], "notes.txt", { type: "text/plain" }) });
      expect((await readFlowDraft("portrait"))?.photo).toBeNull();
      Date.now = () => 1_000_000_000 + 30 * 60 * 1000;
      expect(await readFlowDraft("portrait")).toBeNull();
    } finally { Date.now = originalNow; }
  });

  it("keeps independent drafts for different tabs", async () => {
    await saveFlowDraft("portrait", { step: "photo", values: { style: "crayon" }, photo: null });
    const first = window.sessionStorage.getItem("sign-in-draft:portrait")!;
    window.sessionStorage.removeItem("sign-in-draft:portrait");
    await saveFlowDraft("portrait", { step: "photo", values: { style: "doodle-you" }, photo: null });
    expect((await readFlowDraft("portrait"))?.values.style).toBe("doodle-you");
    window.sessionStorage.setItem("sign-in-draft:portrait", first);
    expect((await readFlowDraft("portrait"))?.values.style).toBe("crayon");
  });

  it("serves the gated quiz landing from the same store, consumed once", async () => {
    await saveSignInDraft({ mood: "mystery", subject: "woman", chosenSlug: "dream-fragment", photo: null });
    expect(await takeSignInDraft()).toMatchObject({ mood: "mystery", subject: "woman", chosenSlug: "dream-fragment" });
    expect(await takeSignInDraft()).toBeNull();
    expect(await readFlowDraft("portrait")).toBeNull();
  });
});
