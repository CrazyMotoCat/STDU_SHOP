export function reviewUiAcceptance(
  options: {
    api: string;
    cookies: Array<[string, string]>;
    runId: string;
    rowId: string;
    identity?: string;
    identityJourney?: {
      evidenceId: string;
      operation?: 'UPDATE' | 'CREATE';
      approverCookies: Array<[string, string]>;
      executorCookies: Array<[string, string]>;
    };
    sourceJourney?: {
      supplierId: string;
      saved: (
        sourceId: string,
        version: number,
        state: 'ENABLED' | 'DISABLED',
        maxRows: number,
      ) => Promise<void>;
      finish: (sourceId: string, requestedRunId: string) => Promise<string[]>;
    };
  } & (
    | { offerId: string; brandId?: never; clear?: boolean }
    | { brandId: string; offerId?: never; clear?: never }
  ),
): Promise<void>;
