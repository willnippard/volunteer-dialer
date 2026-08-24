import type { TutorialPreviewHighlight } from "@/components/tutorial-preview";

interface TutorialItem {
  term: string;
  description: string;
  // Full-width even within a `columns` step -- for items that don't map
  // to one specific side (e.g. explaining the contact card as a whole
  // before the two side-by-side button instructions below it).
  span?: boolean;
}

export interface TutorialStep {
  title: string;
  highlight: TutorialPreviewHighlight;
  items: TutorialItem[];
  // Side-by-side instead of stacked, mirroring the preview's own left/right
  // split -- used where an item really does map to one specific side of
  // the screen above it (non-spanning items only; spanning ones still take
  // the full row).
  columns?: boolean;
}

// 1-indexed to match the /tutorial/[step] URL segment directly.
export const TUTORIAL_STEPS: TutorialStep[] = [
  {
    title: "Here's what your first screen looks like",
    highlight: "start",
    columns: true,
    items: [
      {
        term: "Signal",
        description: "On the left — it stays right here the whole time you're on the desk, showing whether you're ready, connecting, or on an active call.",
      },
      {
        term: "Next Contact",
        description: "On the right — tap this to load your first contact and get going.",
      },
    ],
  },
  {
    title: "Call, or Skip",
    highlight: "review",
    columns: true,
    items: [
      {
        term: "Contact information",
        description: "Their member status and location are shown here, so you know a bit about who you're calling.",
        span: true,
      },
      {
        term: "Call script",
        description: "Tap to expand it and read from it while you talk.",
        span: true,
      },
      { term: "Call", description: "Starts dialing once you're ready." },
      {
        term: "Skip — return to pool",
        description: "If this isn't a good contact to call right now, puts them back in the pool for someone else — nothing is lost.",
      },
    ],
  },
  {
    title: "While you're on the call",
    highlight: "controls",
    items: [
      {
        term: "Mute / Unmute",
        description: "Turns your mic off. You can still hear them, they can't hear you.",
      },
      {
        term: "Leave voicemail",
        description: "Plays our message automatically if you hit their voicemail, so you're free to move on right away.",
      },
      { term: "Hang up", description: "Ends the call." },
    ],
  },
  {
    title: "Wrap up, then go again",
    highlight: "feedback",
    items: [
      {
        term: "Outcome",
        description: "Record what happened: reached, left voicemail, no answer, wrong number, or do not call.",
      },
      { term: "Notes", description: "Jot down anything worth remembering about the conversation." },
      {
        term: "Submit and continue",
        description: "Saves it, and takes you straight back to Next Contact — ready to do it again.",
      },
    ],
  },
];
