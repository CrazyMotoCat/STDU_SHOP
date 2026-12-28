import { isIP } from 'node:net';

export const NO_INDEX_ROBOTS = {
  index: false,
  follow: false,
  googleBot: { index: false, follow: false, noimageindex: true },
};

type PublicSeoEnvironment = Readonly<Record<string, string | undefined>>;

export function getPublicSeoConfig(env: PublicSeoEnvironment = process.env) {
  let origin: string | undefined;
  try {
    const url = new URL(env.PUBLIC_WEB_ORIGIN ?? '');
    const hostname = url.hostname.toLowerCase();
    const localHostname = [
      'localhost',
      'local',
      'internal',
      'lan',
      'home',
    ].some((suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`));
    if (
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      url.pathname === '/' &&
      !url.search &&
      !url.hash &&
      hostname.includes('.') &&
      !localHostname &&
      !isIP(hostname) &&
      !hostname.startsWith('[')
    ) {
      origin = url.origin;
    }
  } catch {
    // Missing or invalid configuration must never produce fallback URLs.
  }
  return {
    origin,
    indexingEnabled:
      env.APP_ENV === 'production' &&
      env.PUBLIC_SITE_INDEXING_ENABLED === 'true' &&
      origin !== undefined,
  };
}

export function getPublicPageRobots() {
  return getPublicSeoConfig().indexingEnabled
    ? { index: true, follow: true, googleBot: { index: true, follow: true } }
    : NO_INDEX_ROBOTS;
}

// Path is a canonical, internal route constructed by its owning page.
export function getPublicPageMetadata(path: string, noindex = false) {
  const { origin } = getPublicSeoConfig();
  return {
    robots: noindex ? NO_INDEX_ROBOTS : getPublicPageRobots(),
    ...(origin
      ? { alternates: { canonical: new URL(path, origin).href } }
      : {}),
  };
}

export function isCatalogListingVariant(
  query: Record<string, string | string[] | undefined>,
) {
  // The ancestor chain is navigation context for an otherwise identical
  // category. Other query parameters can change the set/order of products.
  return Object.entries(query).some(
    ([key, value]) => key !== 'ancestor' && value !== undefined,
  );
}

export function getBreadcrumbJsonLd(
  items: ReadonlyArray<{ name: string; path: string }>,
) {
  const { origin, indexingEnabled } = getPublicSeoConfig();
  if (!indexingEnabled || !origin) return null;
  return JSON.stringify({
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map(({ name, path }, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name,
      item: new URL(path, origin).href,
    })),
  }).replace(/</g, '\\u003c');
}
