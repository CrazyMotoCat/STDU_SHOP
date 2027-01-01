export type StaffNavigationSession = {
  permissions: readonly string[];
  passwordChangeRequired: boolean;
};

type Section = {
  id: string;
  label: string;
  href: string;
  any: readonly string[];
  all?: readonly string[];
};

export const staffSections: readonly Section[] = [
  {
    id: 'references',
    label: 'Справочники каталога',
    href: '/staff/catalog/references',
    any: ['catalog.references.read'],
  },
  {
    id: 'products',
    label: 'Товары',
    href: '/staff/catalog/products',
    any: ['catalog.products.read'],
  },
  {
    id: 'imports',
    label: 'Импорт каталога',
    href: '/staff/catalog/imports',
    any: ['catalog.products.read'],
  },
  {
    id: 'documents',
    label: 'Документы товаров',
    href: '/staff/catalog/documents',
    any: ['catalog.products.read'],
    all: ['catalog.products.documents.v2.read'],
  },
  {
    id: 'content',
    label: 'Редактор страниц',
    href: '/staff/content/pages',
    any: ['content.pages.read'],
  },
  {
    id: 'inquiries',
    label: 'Заявки',
    href: '/staff/inquiries',
    any: ['inquiries.read_all', 'inquiries.read_assigned'],
  },
  {
    id: 'suppliers',
    label: 'Поставщики',
    href: '/staff/suppliers',
    any: ['suppliers.read'],
  },
  {
    id: 'offers',
    label: 'Предложения поставщиков',
    href: '/staff/suppliers/offers',
    any: ['suppliers.offers.read'],
    all: ['suppliers.read'],
  },
  {
    id: 'ingestion',
    label: 'Обработка источников',
    href: '/staff/suppliers/ingestion',
    any: ['ingestion.read'],
  },
  {
    id: 'matches',
    label: 'Сопоставления',
    href: '/staff/suppliers/matches',
    any: ['suppliers.matches.decide'],
    all: [
      'suppliers.read',
      'suppliers.offers.read',
      'catalog.products.read',
      'catalog.references.read',
    ],
  },
];

export function availableStaffSections(
  session: StaffNavigationSession | null | undefined,
) {
  if (
    !session ||
    session.passwordChangeRequired !== false ||
    !Array.isArray(session.permissions) ||
    !session.permissions.every((p) => typeof p === 'string')
  )
    return [];
  const permissions = new Set(session.permissions);
  return staffSections.filter(
    (section) =>
      section.any.some((p) => permissions.has(p)) &&
      (section.all ?? []).every((p) => permissions.has(p)),
  );
}

// This is navigation only. Every endpoint still performs its own server-side
// authorization; a stale or forged browser response grants no permission.
export function parseStaffNavigationSession(
  value: unknown,
): StaffNavigationSession | null {
  if (!value || typeof value !== 'object') return null;
  const s = value as Record<string, unknown>;
  if (
    typeof s.passwordChangeRequired !== 'boolean' ||
    !Array.isArray(s.permissions) ||
    !s.permissions.every((p) => typeof p === 'string')
  )
    return null;
  return {
    permissions: s.permissions,
    passwordChangeRequired: s.passwordChangeRequired,
  };
}
