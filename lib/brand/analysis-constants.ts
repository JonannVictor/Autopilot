// Shared by the analysis flow (server) and its UI (client): no server imports here.

export const ANALYSIS_NOTES_MAX = 2000;

/** Progress shown to the user, in order. */
export const ANALYSIS_STAGES = ['preparing', 'researching', 'extracting', 'building', 'finalizing'] as const;
export type AnalysisStage = (typeof ANALYSIS_STAGES)[number];
