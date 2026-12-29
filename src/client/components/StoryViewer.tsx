import { useEffect, useState } from "react";
import { readFrames } from "./comic-strips";
import { StoryPages, type Art, type Manifest } from "./StoryPages";

export function StoryViewer({ id, getToken }: { id: string; getToken: () => Promise<string | null> }) {
  const [manifest, setManifest] = useState<Manifest>();
  const [images, setImages] = useState<(Art | undefined)[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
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
        setImages(await Promise.all(value.pages.map(async (_, page) => {
          const file = await get(`pages/${page}`).catch(() => undefined);
          if (!file?.ok || controller.signal.aborted) return;
          const url = URL.createObjectURL(await file.blob());
          urls.push(url);
          return { url, cut: value.pages[page].kind === "comic" ? await readFrames(url) : undefined };
        })));
      } catch { if (!controller.signal.aborted) setFailed(true); }
    })();
    return () => { controller.abort(); urls.forEach(url => URL.revokeObjectURL(url)); };
  }, [id, getToken]);

  if (failed) return <p className="studio-error" role="alert">The pages could not load. Download the PDF to read your story.</p>;
  if (!manifest) return <p>Loading pages…</p>;
  return <StoryPages manifest={manifest} images={images} />;
}
