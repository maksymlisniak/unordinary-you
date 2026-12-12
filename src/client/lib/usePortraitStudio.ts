import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";


import {
  toPublicStyle,
  type PublicStyle,
} from "./styles";

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

export type GenerationState =
  | { status: "idle" }
  | { status: "queued"; styleSlug: string; styleName: string; jobId: string };

/** `syncUrl: false` lets a page that owns its URL (the portrait flow) keep `?style=` itself. */
export function usePortraitStudio(initialStyles?: ReadonlyArray<PublicStyle>, { syncUrl = true } = {}) {
  const [styles, setStyles] = useState<PublicStyle[]>(() =>
    initialStyles ? [...initialStyles] : [],
  );
  const [isLoadingStyles, setIsLoadingStyles] = useState(!initialStyles);
  const [stylesError, setStylesError] = useState(false);
  const [selectedSlug, setSelectedSlug] = useState<string>(() => {
    if (typeof window !== "undefined") {
      const fromUrl = new URLSearchParams(window.location.search).get("style");
      if (fromUrl) return fromUrl;
    }
    return initialStyles?.[0]?.slug ?? "";
  });

  const sampleSrc = "/images/optimized/woman.webp";
  const [photoSrc, setPhotoSrc] = useState<string>(sampleSrc);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoLabel, setPhotoLabel] = useState<string>("Sample reference");
  const [isCustomPhoto, setIsCustomPhoto] = useState<boolean>(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [generation, setGeneration] = useState<GenerationState>({
    status: "idle",
  });
  const objectUrlRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (initialStyles) return;
    const controller = new AbortController();

    async function loadStyles() {
      try {
        const response = await fetch("/api/styles", {
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("styles_unavailable");
        const data = (await response.json()) as {
          items?: Array<Record<string, unknown>>;
        };
        if (!Array.isArray(data.items)) throw new Error("invalid_styles_response");
        const sanitized = data.items.map(toPublicStyle);
        setStyles(sanitized);
        setSelectedSlug((prev) =>
          sanitized.some((item) => item.slug === prev)
            ? prev
            : (sanitized[0]?.slug ?? ""),
        );
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        setStylesError(true);
      } finally {
        if (!controller.signal.aborted) setIsLoadingStyles(false);
      }
    }

    void loadStyles();
    return () => controller.abort();
  }, [initialStyles]);

  useEffect(() => {
    return () => {
      if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    };
  }, []);

  const selectedStyle =
    styles.find((style) => style.slug === selectedSlug) ?? styles[0] ?? null;

  function selectStyle(slug: string) {
    setSelectedSlug(slug);
    setGeneration({ status: "idle" });
    if (syncUrl && typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("style", slug);
      window.history.replaceState({}, "", url.toString());
    }
  }

  function handleFileChange(file: File | null) {
    if (!file) return;
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      setUploadError("Please choose a PNG, JPG, or WebP portrait image.");
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setUploadError("Image must be 15 MB or smaller.");
      return;
    }
    if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
    const nextUrl = URL.createObjectURL(file);
    objectUrlRef.current = nextUrl;
    setPhotoFile(file);
    setPhotoSrc(nextUrl);
    setPhotoLabel(file.name);
    setIsCustomPhoto(true);
    setUploadError(null);
    setGeneration({ status: "idle" });
  }

  function resetPhoto() {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    setPhotoFile(null);
    setPhotoSrc(sampleSrc);
    setPhotoLabel("Sample reference");
    setIsCustomPhoto(false);
    setUploadError(null);
    setGeneration({ status: "idle" });
  }

  function startGeneration() {
    if (!selectedStyle) return;
    setGeneration({
      status: "queued",
      styleSlug: selectedStyle.slug,
      styleName: selectedStyle.name,
      jobId: crypto.randomUUID().slice(0, 8).toUpperCase(),
    });
  }

  function openFilePicker() {
    fileInputRef.current?.click();
  }

  function handleInputChange(event: ChangeEvent<HTMLInputElement>) {
    handleFileChange(event.target.files?.[0] ?? null);
    event.target.value = "";
  }

  function handleDragOver(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setIsDragging(true);
  }

  function handleDragLeave() {
    setIsDragging(false);
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setIsDragging(false);
    handleFileChange(event.dataTransfer.files?.[0] ?? null);
  }

  function clearGeneration() {
    setGeneration({ status: "idle" });
  }

  return {
    styles,
    isLoadingStyles,
    stylesError,
    selectedStyle,
    selectStyle,
    photoSrc,
    photoFile,
    photoLabel,
    isCustomPhoto,
    uploadError,
    isDragging,
    fileInputRef,
    openFilePicker,
    handleInputChange,
    handleDragOver,
    handleDragLeave,
    handleDrop,
    handleFileChange,
    resetPhoto,
    generation,
    startGeneration,
    clearGeneration,
  };
}
