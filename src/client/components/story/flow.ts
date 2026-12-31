import type { FormEvent, MouseEvent, ReactNode } from "react";
import type { StoryFormat } from "../../../shared/story";
import type { Balance } from "../../lib/useCredits";
import type { OpenedPages } from "../../lib/useStoryPages";
import type { StoryJob } from "../CreationCard";

export const steps = ["Theme", "Mood", "Story", "Photo", "Result"] as const;

/** Where the result step stands. */
export type ResultState = "loading" | "signedOut" | "missing" | "active" | "ready" | "failed";

/** The story flow's state and actions. StoryStudio owns them; the studios only show them. */
export type StoryFlow = {
  format: StoryFormat;
  /** 1 theme, 2 mood, 3 story, 4 photo, 5 result. */
  step: number;
  /** False until the visitor has moved inside the flow, so opening a link doesn't take the focus. */
  moved: () => boolean;
  mood: string;
  theme: string;
  story: string;
  count: number;
  storyValid: boolean;
  themeValid: boolean;
  photo: File | null;
  photoUrl: string;
  photoError: string;
  busy: boolean;
  message: string;
  isSignedIn?: boolean;
  balance?: Balance | null;
  cost: number;
  anotherActive: boolean;
  resultState: ResultState;
  authLoading: boolean;
  result?: StoryJob;
  preview?: { url: string; video: boolean };
  /** The finished story's pages, for the formats that have them. */
  pages?: OpenedPages;
  getToken: () => Promise<string | null>;
  go: (step: number) => void;
  setTheme: (theme: string) => void;
  setMood: (mood: string) => void;
  setStory: (story: string) => void;
  selectPhoto: (photo: File | undefined) => void;
  removePhoto: () => void;
  create: (event: FormEvent) => void;
  startOver: (event: MouseEvent<HTMLAnchorElement>) => void;
  account?: ReactNode;
  signIn: (label: "Sign in" | "Sign in to create") => ReactNode;
};

/** What a step needs: the flow, its own step number (a step that is being left still shows its own) and the photo dialog. */
export type StepProps = { flow: StoryFlow; step: number; stacked: boolean; choosePhoto: () => void };
