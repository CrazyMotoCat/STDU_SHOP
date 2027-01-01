import type { Page } from 'playwright';
export function withM23Browsers(
  api: string,
  cookies: [string, string][],
  visit: (guest: Page, staff: Page) => Promise<void>,
): Promise<void>;

export function withThreeRowExtractor(
  directory: string,
  stage: (url: string, sourceHash: string) => Promise<void>,
): Promise<void>;

export function m23CleanDirectEnv(
  extra?: Record<string, string>,
): Record<string, string>;
