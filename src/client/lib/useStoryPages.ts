import { useEffect, useState } from "react";
import { readFrames } from "../components/comic-strips";
import type { Art, Manifest } from "../components/StoryPages";

export type OpenedPages = { manifest?: Manifest; images: (Art | undefined)[]; failed: boolean };

/** The pages of the user's own finished story, once its id is given: what they say first, then their pictures, all at once. `images` is empty until then; one that failed is missing from it. */
export function useStoryPages(id: string | undefined, getToken: () => Promise<string | null>): OpenedPages {
  const [manifest, setManifest] = useState<Manifest>();
  const [images, setImages] = useState<(Art | undefined)[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!id) return;
    const controller = new AbortController();
    const urls: string[] = [];
    setManifest(undefined); setImages([]); setFailed(false);
    void (async () => {
      try {
        const token = await getToken();
        if (!token) throw new Error("Please sign in again.");
        const get = (path: string) => fetch(`/api/stories/${id}/${path}`, { signal: controller.signal, headers: { Authorization: `Bearer ${token}` } });
        const response = await get("pages");
        if (!response.ok) throw new Error("Pages unavailable");
        const value = await response.json() as Manifest;
        if (controller.signal.aborted) return;
        setManifest(value);
        const loaded = await Promise.all(value.pages.map(async (_, page) => {
          const file = await get(`pages/${page}`).catch(() => undefined);
          if (!file?.ok || controller.signal.aborted) return;
          const url = URL.createObjectURL(await file.blob());
          urls.push(url);
          return { url, cut: value.pages[page].kind === "comic" ? await readFrames(url) : undefined };
        }));
        if (!controller.signal.aborted) setImages(loaded);
      } catch { if (!controller.signal.aborted) setFailed(true); }
    })();
    return () => { controller.abort(); urls.forEach(url => URL.revokeObjectURL(url)); };
  }, [id, getToken]);

  return { manifest, images, failed };
}
