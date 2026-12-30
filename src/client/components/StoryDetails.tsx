import { useEffect, useId, useRef, useState } from "react";
import { storyFormats } from "../../shared/story";
import type { Job } from "./StoryStudio";

/** What an opened story was made from: mood, photo, theme and the saved summary. Older stories may lack any of these; with none, nothing is shown. */
export function StoryDetails({ job }: { job: Job }) {
  const id = useId();
  const text = useRef<HTMLParagraphElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [cut, setCut] = useState(false);
  const summary = job.storyPreview?.trim();
  const theme = job.theme?.trim();
  const mood = job.mood && (storyFormats[job.format].moods as Record<string, string>)[job.mood];
  const line = [mood, job.hasPhoto && "With photo"].filter(Boolean).join(" · ");
  useEffect(() => {
    const element = text.current;
    if (!element || expanded) return;
    const measure = () => setCut(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [summary, expanded]);
  if (!line && !theme && !summary) return null;
  return <div className="studio-details">
    {line && <p>{line}</p>}
    {theme && <p>{theme}</p>}
    {summary && <p id={id} ref={text} className="studio-details-summary" data-expanded={expanded}>{summary}</p>}
    {summary && (cut || expanded) && <button type="button" className="studio-link" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(value => !value)}>{expanded ? "Show less" : "Show more"}</button>}
  </div>;
}
