import type { TutorialPreviewHighlight } from "@/phonebank/components/tutorial-preview";

export interface TutorialStepMeta {
  highlight: TutorialPreviewHighlight;
  // Side-by-side instead of stacked, mirroring the preview's own left/right
  // split -- used where an item really does map to one specific side of
  // the screen above it (non-spanning items only; spanning ones still take
  // the full row).
  columns?: boolean;
  // Parallel to this step's dictionary items array -- true marks an item as
  // full-width even within a `columns` step, for items that don't map to
  // one specific side (e.g. explaining the contact card as a whole before
  // the two side-by-side button instructions below it).
  itemSpans?: boolean[];
  // Shows dictionary.tutorial.fieldsVaryNote under the item list. Only the
  // wrap-up step needs it: its fields are the ones a campaign can change,
  // so a volunteer trained on one campaign's form doesn't assume another's
  // looks identical.
  showsFieldsVaryNote?: boolean;
}

// 1-indexed to match the /tutorial/[step] URL segment directly. The step
// text itself (title/term/description) lives in the dictionary
// (dictionary.tutorial.steps) -- this only carries layout metadata that
// isn't translatable.
export const TUTORIAL_STEPS: TutorialStepMeta[] = [
  { highlight: "start", columns: true },
  { highlight: "review", columns: true, itemSpans: [true, true, false, false] },
  { highlight: "controls" },
  { highlight: "feedback", showsFieldsVaryNote: true },
];
