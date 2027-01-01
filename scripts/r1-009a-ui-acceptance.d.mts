type SourceReview = {
  sourceJourney: {
    supplierId: string;
    saved: (
      sourceId: string,
      version: number,
      state: 'ENABLED' | 'DISABLED',
      maxRows: number,
    ) => Promise<void>;
    finish: (sourceId: string, requestedRunId: string) => Promise<string[]>;
    accepted: (rowId: string) => Promise<void>;
    applied: (rowId: string, siblingId: string) => Promise<void>;
  };
  runId?: never;
  rowId?: never;
  offerId: string;
  brandId?: never;
  clear?: never;
  identity?: never;
  identityJourney?: never;
};

type StagedReview = {
  sourceJourney?: never;
  runId: string;
  rowId: string;
  identity?: string;
  identityJourney?: {
    evidenceId: string;
    operation?: 'UPDATE' | 'CREATE';
    approverCookies: Array<[string, string]>;
    executorCookies: Array<[string, string]>;
  };
} & (
  | { offerId: string; brandId?: never; clear?: boolean }
  | { brandId: string; offerId?: never; clear?: never }
);

export function reviewUiAcceptance(
  options: {
    api: string;
    cookies: Array<[string, string]>;
  } & (SourceReview | StagedReview),
): Promise<void>;
