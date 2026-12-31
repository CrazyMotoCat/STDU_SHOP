'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import styles from './workspace.module.css';
import { OfferComparison, type ComparisonPage } from './offer-comparison';
import { InquiryOfferComparison } from './inquiry-offer-comparison';
import { InquiryFileMode } from './inquiry-file-mode';
import {
  catalogMatchLabel,
  OfferPriceDates,
  priceFreshnessLabel,
} from './offer-price-facts';
import {
  clearSupplierCreateAttempt,
  prepareSupplierCreateAttempt,
  replaceSupplierCreateAttempt,
  runSupplierCreateSingleFlight,
} from './supplier-create-idempotency';

type RecordValue = Record<string, unknown>;
type View = 'directory' | 'detail' | 'offers' | 'matches';
type Supplier = RecordValue & {
  id: string;
  legalName: string;
  state: 'ACTIVE' | 'ARCHIVED';
  version: number;
};
type Offer = RecordValue & {
  id: string;
  supplierId: string;
  supplierName: string;
  state: string;
  version: number;
  currentMatchProposalId: string | null;
  currentRevision: RecordValue;
};
type Proposal = RecordValue & {
  id: string;
  offerId: string;
  productId: string;
  state: 'PENDING' | 'APPROVED' | 'REJECTED';
  version: number;
  currentForOffer: boolean;
};
type Candidate = RecordValue & {
  productId: string;
  productVersion: number;
  manufacturerName: string;
  originalPartNumber: string;
  identityEvidenceKind: string;
};
type Reference = { id: string; name: string; state: string };
type SectionKey =
  | 'permissions'
  | 'suppliers'
  | 'profile'
  | 'revisions'
  | 'offers'
  | 'brands'
  | 'proposals'
  | 'audit'
  | 'candidates';
type SectionStatus = {
  scope: string;
  phase: 'loading' | 'ready' | 'error';
  error?: string;
};
type SectionResults = Partial<Record<SectionKey, boolean>>;
type PageKey =
  'suppliers' | 'revisions' | 'offers' | 'brands' | 'proposals' | 'audit';
type PageState = {
  scope: string;
  path: string;
  nextCursor: string | null;
  seen: string[];
  loadingMore: boolean;
  error?: string;
};
type ReadPage<T> = { rows: T[]; nextCursor: string | null };

// A cursor is the server's opaque continuation. Validate its published wire
// bounds, but never decode it, infer a position from rows, or alter its bytes.
function readPage<T>(value: unknown, maxCursor = 512): ReadPage<T> {
  const rows = list<T>(value);
  if (!rows.every((row) => isUuid(object(row).id)))
    throw new Error('Список содержит неподтверждённый идентификатор.');
  const next = object(object(value).meta).nextCursor;
  if (
    next !== null &&
    (typeof next !== 'string' ||
      next.length > maxCursor ||
      !/^[A-Za-z0-9_-]+$/.test(next))
  )
    throw new Error('Сервер не подтвердил продолжение списка.');
  return { rows, nextCursor: next };
}
function appendPage<T>(previous: T[], next: T[]) {
  // Avoid duplicate visible IDs if a concurrent edit moves a row between
  // cursor pages. The explicit refresh remains the way to reconcile order.
  const entries = new Map(previous.map((row) => [object(row).id, row]));
  for (const row of next) entries.set(object(row).id, row);
  return [...entries.values()];
}

function SectionMessage({ state }: { state?: SectionStatus }) {
  if (!state || state.phase === 'loading')
    return (
      <p className={styles.muted} role="status">
        Загрузка…
      </p>
    );
  if (state.phase === 'error')
    return (
      <p className={styles.error} role="alert">
        {state.error}
      </p>
    );
  return null;
}

class SupplierApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = 'SupplierApiError';
  }
}

const apiBase = process.env.NEXT_PUBLIC_API_BASE_URL ?? 'http://127.0.0.1:3001';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && uuid.test(value);
}

function confirmedOfferCreate(value: unknown) {
  const receipt = object(value);
  const created = object(receipt.data);
  const meta = object(receipt.meta);
  // A new offer always commits revision 1 and an immutable version-1 receipt.
  // Never infer success from a generic 2xx or a partial response.
  return (
    isUuid(created.id) &&
    created.version === 1 &&
    isUuid(created.revisionId) &&
    isUuid(meta.requestId)
  );
}

function isDefinitiveOfferRejection(error: unknown) {
  return (
    error instanceof SupplierApiError &&
    [400, 401, 403, 404, 409, 422].includes(error.status) &&
    Boolean(error.code) &&
    error.code !== 'IDEMPOTENCY_KEY_REUSED'
  );
}

function apiUrl(path: string) {
  if (apiBase.startsWith('/'))
    return new URL(
      `${apiBase.replace(/\/$/, '')}${path}`,
      window.location.origin,
    );
  return new URL(path, apiBase);
}

function object(value: unknown): RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as RecordValue;
}

function data<T>(value: unknown): T {
  return object(value).data as T;
}

function list<T>(value: unknown): T[] {
  const rows = data<unknown>(value);
  if (!Array.isArray(rows)) throw new Error('Список не подтверждён сервером.');
  return rows as T[];
}

function nullable(value: FormDataEntryValue | null) {
  const normalized = String(value ?? '').trim();
  return normalized || null;
}

function newIdempotencyKey() {
  return `staff-${crypto.randomUUID()}`;
}

export default function SupplierWorkspace({
  view,
  supplierId,
}: {
  view: View;
  supplierId?: string;
}) {
  const router = useRouter();
  const csrfRef = useRef('');
  const sessionEpoch = useRef(0);
  const [authenticated, setAuthenticated] = useState(false);
  const [identity, setIdentity] = useState<RecordValue | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [supplierRows, setSuppliers] = useState<Supplier[]>([]);
  const [profileRow, setSupplier] = useState<Supplier | null>(null);
  const [revisionRows, setRevisions] = useState<RecordValue[]>([]);
  const [offerRows, setOffers] = useState<Offer[]>([]);
  const [offersMode, setOffersMode] = useState<
    'registry' | 'comparison' | 'inquiry'
  >('registry');
  const comparisonMode = offersMode !== 'registry';
  const [brandRows, setBrands] = useState<Reference[]>([]);
  const [proposalRows, setProposals] = useState<Proposal[]>([]);
  const [candidateRows, setCandidates] = useState<Candidate[]>([]);
  const [permissionCodes, setPermissionCodes] = useState<string[]>([]);
  const [sections, setSections] = useState<
    Partial<Record<SectionKey, SectionStatus>>
  >({});
  const [pages, setPages] = useState<Partial<Record<PageKey, PageState>>>({});
  const pageLocks = useRef(new Map<PageKey, object>());
  const [proposalQueue, setProposalQueue] = useState(true);
  const proposalQueueRef = useRef(true);
  const proposalGeneration = useRef(0);
  const workspaceSequence = useRef(0);
  const loadedScope = useRef('');
  const [candidateRefresh, setCandidateRefresh] = useState(0);
  const candidateSequence = useRef(0);
  const [selectedOfferId, setSelectedOfferId] = useState('');
  const [offerLookup, setOfferLookup] = useState<{
    scope: string;
    id: string;
    phase: 'loading' | 'ready' | 'error';
    offer?: Offer;
    error?: string;
  } | null>(null);
  const offerLookupSequence = useRef(0);
  const [formSupplierId, setFormSupplierId] = useState('');
  const [formBrandId, setFormBrandId] = useState('');
  const [auditData, setAuditRows] = useState<RecordValue[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const supplierCreateSubmissionRef = useRef<Promise<void> | null>(null);
  const offerCreateSubmissionRef = useRef<Promise<void> | null>(null);
  const workspaceScope = view + ':' + (supplierId ?? '');
  const candidateScope = workspaceScope + ':' + selectedOfferId;
  const sectionState = (key: SectionKey) => {
    const current = sections[key];
    return current?.scope ===
      (key === 'candidates' ? candidateScope : workspaceScope)
      ? current
      : undefined;
  };
  const ready = (key: SectionKey) => sectionState(key)?.phase === 'ready';
  const visible = (key: SectionKey) => {
    const status = sectionState(key)?.phase;
    return status === 'ready' || status === 'loading';
  };
  // A refresh may preserve the same-session rows and unsaved form while it
  // is pending. A denied section or different route never exposes these rows.
  const suppliers = visible('suppliers') ? supplierRows : [];
  const supplier =
    visible('profile') && profileRow?.id === supplierId ? profileRow : null;
  const revisions = visible('revisions') ? revisionRows : [];
  const offers = visible('offers') ? offerRows : [];
  const brands = visible('brands') ? brandRows : [];
  const proposals = visible('proposals') ? proposalRows : [];
  const listedOffer = ready('offers')
    ? offerRows.find((offer) => offer.id === selectedOfferId)
    : undefined;
  const lookupState =
    offerLookup?.scope === workspaceScope && offerLookup.id === selectedOfferId
      ? offerLookup
      : null;
  const offersPhase = sectionState('offers')?.phase;
  const currentOffer =
    listedOffer ??
    (offersPhase !== 'loading' &&
    offersPhase !== undefined &&
    lookupState?.phase === 'ready'
      ? lookupState.offer
      : undefined) ??
    null;
  const selectedOfferAvailable = Boolean(
    currentOffer && currentOffer.state === 'ACTIVE',
  );
  const formSupplierKnown = suppliers.some((row) => row.id === formSupplierId);
  const formBrandKnown =
    !formBrandId || brands.some((row) => row.id === formBrandId);
  // A disabled select is absent from FormData even when the previous approved
  // option is still visible during refresh. Never silently turn it into null.
  const formBrandConfirmed =
    !formBrandId || (ready('brands') && formBrandKnown);
  const candidates = ready('candidates') ? candidateRows : [];
  const auditRows = visible('audit') ? auditData : [];
  const mayShowForm = (...codes: string[]) =>
    visible('permissions') &&
    codes.every((code) => permissionCodes.includes(code));
  const can = (...codes: string[]) =>
    ready('permissions') && mayShowForm(...codes);
  const canViewInquiryOffers =
    can('suppliers.offers.read', 'suppliers.read') &&
    (can('inquiries.read_all') || can('inquiries.read_assigned'));
  const canDecide = can(
    'suppliers.matches.decide',
    'suppliers.offers.read',
    'suppliers.read',
    'catalog.products.read',
    'catalog.references.read',
  );

  useEffect(() => {
    return () => {
      sessionEpoch.current += 1;
      csrfRef.current = '';
    };
  }, []);

  const request = useCallback(
    async (path: string, init: RequestInit = {}, expectedStatus?: number) => {
      const requestEpoch = sessionEpoch.current;
      const headers = new Headers(init.headers);
      headers.set('Accept', 'application/json');
      if (init.body !== undefined)
        headers.set('Content-Type', 'application/json');
      if (
        csrfRef.current &&
        !headers.has('X-CSRF-Token') &&
        init.method &&
        !['GET', 'HEAD'].includes(init.method.toUpperCase())
      )
        headers.set('X-CSRF-Token', csrfRef.current);
      if (
        init.method &&
        !['GET', 'HEAD'].includes(init.method.toUpperCase()) &&
        !headers.has('Idempotency-Key') &&
        path.startsWith('/v1/staff/supplier')
      )
        headers.set('Idempotency-Key', newIdempotencyKey());
      const response = await fetch(apiUrl(path), {
        ...init,
        headers,
        credentials: 'include',
        cache: 'no-store',
      });
      if (requestEpoch !== sessionEpoch.current)
        throw new Error('Запрос отменён после смены сессии.');
      const body = (await response.json().catch(() => ({}))) as RecordValue;
      if (requestEpoch !== sessionEpoch.current)
        throw new Error('Запрос отменён после смены сессии.');
      if (!response.ok)
        throw new SupplierApiError(
          typeof body.message === 'string'
            ? `${String(body.code ?? response.status)}: ${body.message}`
            : `HTTP ${response.status}`,
          response.status,
          typeof body.code === 'string' ? body.code : undefined,
        );
      if (expectedStatus !== undefined && response.status !== expectedStatus)
        throw new Error('Ответ не подтвердил результат операции.');
      return body;
    },
    [],
  );

  const refreshCsrf = useCallback(async () => {
    const requestEpoch = sessionEpoch.current;
    const response = await request('/v1/staff/auth/csrf');
    if (requestEpoch !== sessionEpoch.current)
      throw new Error('Запрос отменён после смены сессии.');
    const token = data<{ token?: string }>(response)?.token;
    if (!token) throw new Error('Не удалось получить токен формы.');
    csrfRef.current = token;
    return token;
  }, [request]);

  const clearUserData = useCallback(() => {
    sessionEpoch.current += 1;
    csrfRef.current = '';
    setAuthenticated(false);
    setIdentity(null);
    setSuppliers([]);
    setSupplier(null);
    setRevisions([]);
    setOffers([]);
    setOffersMode('registry');
    setBrands([]);
    setProposals([]);
    setCandidates([]);
    setSelectedOfferId('');
    setOfferLookup(null);
    offerLookupSequence.current += 1;
    setFormSupplierId('');
    setFormBrandId('');
    setAuditRows([]);
    setSections({});
    setPages({});
    pageLocks.current.clear();
    proposalGeneration.current += 1;
    proposalQueueRef.current = true;
    setProposalQueue(true);
    setPermissionCodes([]);
    workspaceSequence.current += 1;
    candidateSequence.current += 1;
    loadedScope.current = '';
    setBusy(false);
    setError('');
    setNotice('');
  }, []);

  const verifyReadBinding = useCallback(
    async (epoch: number, knownToken: string) => {
      const token = data<{ token?: string }>(
        await request('/v1/staff/auth/csrf'),
      )?.token;
      if (epoch !== sessionEpoch.current) throw new Error('Сеанс изменился.');
      // Read requests have server-side permissions but no CSRF headers. Do not
      // display a response under the wrong local identity after a cross-tab login.
      // The deterministic staff token verifies continuity without installing it.
      if (
        !knownToken ||
        token !== knownToken ||
        csrfRef.current !== knownToken
      ) {
        clearUserData();
        setError('Сеанс изменился. Войдите заново.');
        throw new Error('Сеанс изменился.');
      }
    },
    [clearUserData, request],
  );

  // Comparison uses the same server read and session binding as the registry.
  // Its filter/cursor state is separate so switching views never resets the
  // existing unsaved offer form or changes the registry's continuation.
  const readScopedSource = useCallback(
    async (path: string): Promise<unknown> => {
      const epoch = sessionEpoch.current;
      const knownToken = csrfRef.current;
      try {
        await verifyReadBinding(epoch, knownToken);
        const page = path.startsWith('/v1/staff/specifications/inquiries/')
          ? await request(path, { redirect: 'error' }, 200)
          : await request(path);
        await verifyReadBinding(epoch, knownToken);
        return page;
      } catch (caught) {
        if (
          epoch === sessionEpoch.current &&
          caught instanceof SupplierApiError &&
          caught.status === 401
        ) {
          clearUserData();
          setError('Сеанс завершён. Войдите заново.');
        }
        throw caught;
      }
    },
    [clearUserData, request, verifyReadBinding],
  );

  const readComparisonPage = useCallback(
    async (path: string): Promise<ComparisonPage> =>
      readPage<Offer>(await readScopedSource(path)),
    [readScopedSource],
  );
  const loadWorkspace = useCallback(async (): Promise<SectionResults> => {
    const epoch = sessionEpoch.current;
    const knownToken = csrfRef.current;
    const generation = ++workspaceSequence.current;
    const isCurrentSession = () =>
      epoch === sessionEpoch.current &&
      generation === workspaceSequence.current;
    const results: SectionResults = {};
    const proposalsRun = ++proposalGeneration.current;
    offerLookupSequence.current += 1;
    candidateSequence.current += 1;
    setOfferLookup(null);
    setCandidates([]);
    pageLocks.current.clear();
    setPages({});
    const scope = view + ':' + (supplierId ?? '');
    if (loadedScope.current !== scope) {
      loadedScope.current = scope;
      setSections({});
      setPages({});
      pageLocks.current.clear();
      proposalQueueRef.current = true;
      setProposalQueue(true);
      setPermissionCodes([]);
      setSuppliers([]);
      setSupplier(null);
      setRevisions([]);
      setOffers([]);
      setBrands([]);
      setProposals([]);
      setCandidates([]);
      setSelectedOfferId('');
      setOfferLookup(null);
      offerLookupSequence.current += 1;
      setFormSupplierId('');
      setFormBrandId('');
      setAuditRows([]);
    }
    const mark = (
      key: SectionKey,
      phase: SectionStatus['phase'],
      error?: string,
    ) =>
      setSections((current) => ({
        ...current,
        [key]: { scope, phase, error },
      }));
    const load = async <T,>(
      key: SectionKey,
      path: string,
      decode: (value: unknown) => T,
      receive: (value: T) => void,
      invalidate: () => void,
    ) => {
      const stillCurrent = () =>
        isCurrentSession() &&
        (key !== 'proposals' || proposalsRun === proposalGeneration.current);
      if (!stillCurrent()) return;
      mark(key, 'loading');
      try {
        const response = decode(await request(path));
        if (!stillCurrent()) return;
        await verifyReadBinding(epoch, knownToken);
        if (!stillCurrent()) return;
        receive(response);
        mark(key, 'ready');
        results[key] = true;
      } catch (caught) {
        if (!stillCurrent()) return;
        if (caught instanceof SupplierApiError && caught.status === 401) {
          clearUserData();
          setError('Сеанс завершён. Войдите заново.');
          return;
        }
        // A denied neighbor is not evidence that an authorized section is
        // empty. Hide the denied data and report just that section's failure.
        invalidate();
        mark(
          key,
          'error',
          caught instanceof Error ? caught.message : 'Раздел не загружен.',
        );
        results[key] = false;
      }
    };
    const loadPaged = <T,>(
      key: PageKey,
      path: string,
      receive: (rows: T[]) => void,
      invalidate: () => void,
    ) =>
      load(
        key,
        path,
        (response) => readPage<T>(response, key === 'brands' ? 256 : 512),
        (page) => {
          receive(page.rows);
          setPages((current) => ({
            ...current,
            [key]: {
              scope,
              path,
              nextCursor: page.nextCursor,
              seen: [],
              loadingMore: false,
            },
          }));
        },
        () => {
          invalidate();
          setPages((current) => ({ ...current, [key]: undefined }));
        },
      );
    setError('');
    // The local page is not evidence of the current cookie identity. A changed
    // actor must not receive rows under the previous user's heading or state.
    try {
      await verifyReadBinding(epoch, knownToken);
      if (!isCurrentSession()) return results;
      const current = data<RecordValue>(await request('/v1/staff/auth/me'));
      if (!isCurrentSession()) return results;
      if (!isUuid(identity?.id) || current?.id !== identity.id) {
        clearUserData();
        setError('Сеанс изменился. Войдите заново.');
        return results;
      }
    } catch (caught) {
      if (!isCurrentSession()) return results;
      clearUserData();
      setError(
        caught instanceof Error
          ? caught.message
          : 'Не удалось проверить сеанс.',
      );
      return results;
    }
    const jobs: Promise<void>[] = [
      load(
        'permissions',
        '/v1/staff/auth/me/permissions',
        (value) => {
          const info = object(data<unknown>(value));
          if (
            !Array.isArray(info.permissions) ||
            !info.permissions.every((value) => typeof value === 'string') ||
            typeof info.passwordChangeRequired !== 'boolean'
          )
            throw new Error('Полномочия не подтверждены.');
          return info.passwordChangeRequired
            ? []
            : (info.permissions as string[]);
        },
        setPermissionCodes,
        () => setPermissionCodes([]),
      ),
    ];
    if (view === 'directory') {
      jobs.push(
        loadPaged<Supplier>(
          'suppliers',
          '/v1/staff/suppliers?state=ACTIVE&limit=50',
          setSuppliers,
          () => setSuppliers([]),
        ),
      );
    }
    if (view === 'detail' && supplierId) {
      const path = '/v1/staff/suppliers/' + supplierId;
      jobs.push(
        load(
          'profile',
          path,
          (value) => {
            const profile = data<Supplier>(value);
            if (
              !profile ||
              profile.id !== supplierId ||
              typeof profile.legalName !== 'string'
            )
              throw new Error('Профиль не подтверждён сервером.');
            return profile;
          },
          setSupplier,
          () => setSupplier(null),
        ),
        loadPaged<RecordValue>(
          'revisions',
          path + '/revisions?limit=50',
          setRevisions,
          () => setRevisions([]),
        ),
        loadPaged<Offer>('offers', path + '/offers?limit=50', setOffers, () =>
          setOffers([]),
        ),
        loadPaged<RecordValue>(
          'audit',
          path + '/audit?limit=50',
          setAuditRows,
          () => setAuditRows([]),
        ),
      );
    }
    if (view === 'offers') {
      jobs.push(
        loadPaged<Supplier>(
          'suppliers',
          '/v1/staff/suppliers?state=ACTIVE&limit=100',
          setSuppliers,
          () => setSuppliers([]),
        ),
        loadPaged<Offer>(
          'offers',
          '/v1/staff/supplier-offers?limit=50',
          setOffers,
          () => setOffers([]),
        ),
        loadPaged<Reference>(
          'brands',
          '/v1/staff/catalog/brands?limit=100',
          (rows) => setBrands(rows.filter((item) => item.state === 'ACTIVE')),
          () => setBrands([]),
        ),
      );
    }
    if (view === 'matches') {
      jobs.push(
        loadPaged<Offer>(
          'offers',
          '/v1/staff/supplier-offers?state=ACTIVE&limit=100',
          (nextOffers) => {
            setOffers(nextOffers);
            setSelectedOfferId((current) => {
              if (current) return current;
              const queryOffer = new URLSearchParams(
                window.location.search,
              ).get('offerId');
              return queryOffer ?? nextOffers[0]?.id ?? '';
            });
          },
          () => {
            setOffers([]);
            setSelectedOfferId(
              (previous) =>
                previous ||
                new URLSearchParams(window.location.search).get('offerId') ||
                '',
            );
          },
        ),
        loadPaged<Proposal>(
          'proposals',
          '/v1/staff/supplier-match-proposals?limit=100' +
            (proposalQueueRef.current ? '&state=PENDING' : ''),
          setProposals,
          () => setProposals([]),
        ),
      );
    }
    await Promise.all(jobs);
    if (isCurrentSession() && view === 'matches' && results.offers) {
      setCandidateRefresh((n) => n + 1);
    }
    return results;
  }, [
    clearUserData,
    identity?.id,
    request,
    supplierId,
    verifyReadBinding,
    view,
  ]);

  function invalidatePaged(key: PageKey) {
    switch (key) {
      case 'suppliers':
        setSuppliers([]);
        break;
      case 'revisions':
        setRevisions([]);
        break;
      case 'offers':
        setOffers([]);
        setOfferLookup(null);
        offerLookupSequence.current += 1;
        break;
      case 'brands':
        setBrands([]);
        break;
      case 'proposals':
        setProposals([]);
        break;
      case 'audit':
        setAuditRows([]);
        break;
    }
  }

  async function loadMore(key: PageKey) {
    const page = pages[key];
    if (
      busy ||
      !ready(key) ||
      !page?.nextCursor ||
      page.scope !== workspaceScope ||
      pageLocks.current.has(key)
    )
      return;
    const lock = {};
    pageLocks.current.set(key, lock);
    const epoch = sessionEpoch.current;
    const knownToken = csrfRef.current;
    const generation = workspaceSequence.current;
    const proposalRun = proposalGeneration.current;
    const current = () =>
      epoch === sessionEpoch.current &&
      generation === workspaceSequence.current &&
      (key !== 'proposals' || proposalRun === proposalGeneration.current) &&
      pageLocks.current.get(key) === lock;
    const cursor = page.nextCursor;
    setPages((p) => ({
      ...p,
      [key]: { ...page, loadingMore: true, error: undefined },
    }));
    try {
      await verifyReadBinding(epoch, knownToken);
      if (!current()) return;
      const response = await request(
        page.path +
          (page.path.includes('?') ? '&' : '?') +
          'cursor=' +
          encodeURIComponent(cursor),
      );
      if (!current()) return;
      await verifyReadBinding(epoch, knownToken);
      if (!current()) return;
      const next = readPage<unknown>(response, key === 'brands' ? 256 : 512);
      if (
        next.nextCursor &&
        (next.nextCursor === cursor || page.seen.includes(next.nextCursor))
      ) {
        setPages((p) => ({
          ...p,
          [key]: {
            ...page,
            nextCursor: null,
            loadingMore: false,
            error: 'Сервер повторил курсор. Обновите список.',
          },
        }));
        return;
      }
      switch (key) {
        case 'suppliers':
          setSuppliers((rows) => appendPage(rows, next.rows as Supplier[]));
          break;
        case 'revisions':
          setRevisions((rows) => appendPage(rows, next.rows as RecordValue[]));
          break;
        case 'offers':
          setOffers((rows) => appendPage(rows, next.rows as Offer[]));
          break;
        case 'brands':
          setBrands((rows) =>
            appendPage(
              rows,
              (next.rows as Reference[]).filter(
                (row) => row.state === 'ACTIVE',
              ),
            ),
          );
          break;
        case 'proposals':
          setProposals((rows) => appendPage(rows, next.rows as Proposal[]));
          break;
        case 'audit':
          setAuditRows((rows) => appendPage(rows, next.rows as RecordValue[]));
          break;
      }
      setPages((p) => ({
        ...p,
        [key]: {
          ...page,
          nextCursor: next.nextCursor,
          seen: [...page.seen, cursor],
          loadingMore: false,
        },
      }));
    } catch (caught) {
      if (!current()) return;
      if (caught instanceof SupplierApiError && caught.status === 401) {
        clearUserData();
        setError('Сеанс завершён. Войдите заново.');
        return;
      }
      const message =
        caught instanceof Error
          ? caught.message
          : 'Не удалось загрузить продолжение.';
      if (caught instanceof SupplierApiError && caught.status === 403) {
        // The entire collection is now denied; never leave prior rows visible.
        invalidatePaged(key);
        setPages((p) => ({ ...p, [key]: undefined }));
        setSections((p) => ({
          ...p,
          [key]: { scope: workspaceScope, phase: 'error', error: message },
        }));
      } else {
        setPages((p) => ({
          ...p,
          [key]: { ...page, loadingMore: false, error: message },
        }));
      }
    } finally {
      if (pageLocks.current.get(key) === lock) pageLocks.current.delete(key);
    }
  }

  async function changeProposalQueue(queue: boolean) {
    if (busy || queue === proposalQueueRef.current) return;
    proposalQueueRef.current = queue;
    setProposalQueue(queue);
    const epoch = sessionEpoch.current,
      knownToken = csrfRef.current;
    const generation = workspaceSequence.current,
      requestId = ++proposalGeneration.current;
    pageLocks.current.delete('proposals');
    const current = () =>
      epoch === sessionEpoch.current &&
      generation === workspaceSequence.current &&
      requestId === proposalGeneration.current;
    const path =
      '/v1/staff/supplier-match-proposals?limit=100' +
      (queue ? '&state=PENDING' : '');
    setProposals([]);
    setPages((p) => ({ ...p, proposals: undefined }));
    setSections((p) => ({
      ...p,
      proposals: { scope: workspaceScope, phase: 'loading' },
    }));
    try {
      await verifyReadBinding(epoch, knownToken);
      if (!current()) return;
      const response = readPage<Proposal>(await request(path));
      if (!current()) return;
      await verifyReadBinding(epoch, knownToken);
      if (!current()) return;
      setProposals(response.rows);
      setPages((p) => ({
        ...p,
        proposals: {
          scope: workspaceScope,
          path,
          nextCursor: response.nextCursor,
          seen: [],
          loadingMore: false,
        },
      }));
      setSections((p) => ({
        ...p,
        proposals: { scope: workspaceScope, phase: 'ready' },
      }));
    } catch (caught) {
      if (!current()) return;
      if (caught instanceof SupplierApiError && caught.status === 401) {
        clearUserData();
        setError('Сеанс завершён. Войдите заново.');
        return;
      }
      setSections((p) => ({
        ...p,
        proposals: {
          scope: workspaceScope,
          phase: 'error',
          error:
            caught instanceof Error
              ? caught.message
              : 'Список решений недоступен.',
        },
      }));
    }
  }

  function pageControls(key: PageKey, label: string) {
    const page = pages[key];
    if (
      !page ||
      page.scope !== workspaceScope ||
      (!page.nextCursor && !page.error)
    )
      return null;
    return (
      <div className={styles.inlineActions}>
        {page.error && (
          <p className={styles.error} role="alert">
            {page.error}
          </p>
        )}
        {page.nextCursor && (
          <button
            type="button"
            className={styles.secondary}
            disabled={busy || page.loadingMore || !ready(key)}
            onClick={() => void loadMore(key)}
          >
            {page.loadingMore ? 'Загрузка…' : 'Загрузить ещё ' + label}
          </button>
        )}
        {page.error && (
          <button
            type="button"
            className={styles.secondary}
            disabled={busy}
            onClick={() => void loadWorkspace()}
          >
            Обновить список
          </button>
        )}
      </div>
    );
  }

  useEffect(() => {
    const epoch = sessionEpoch.current,
      knownToken = csrfRef.current;
    const generation = ++offerLookupSequence.current;
    const current = () =>
      epoch === sessionEpoch.current &&
      generation === offerLookupSequence.current;
    if (
      !authenticated ||
      view !== 'matches' ||
      !selectedOfferId ||
      listedOffer ||
      !offersPhase ||
      offersPhase === 'loading'
    ) {
      setOfferLookup(null);
      return;
    }
    const scope = workspaceScope,
      id = selectedOfferId;
    if (!isUuid(id)) {
      setOfferLookup({
        scope,
        id,
        phase: 'error',
        error: 'Неверный идентификатор предложения.',
      });
      return;
    }
    setOfferLookup({ scope, id, phase: 'loading' });
    void (async () => {
      try {
        await verifyReadBinding(epoch, knownToken);
        if (!current()) return;
        const offer = data<Offer>(
          await request('/v1/staff/supplier-offers/' + id),
        );
        if (!current()) return;
        await verifyReadBinding(epoch, knownToken);
        if (!current()) return;
        if (!offer || offer.id !== id || offer.state !== 'ACTIVE')
          throw new Error('Предложение не является действующим.');
        setOfferLookup({ scope, id, phase: 'ready', offer });
      } catch (caught) {
        if (!current()) return;
        if (caught instanceof SupplierApiError && caught.status === 401) {
          clearUserData();
          setError('Сеанс завершён. Войдите заново.');
          return;
        }
        setOfferLookup({
          scope,
          id,
          phase: 'error',
          error:
            caught instanceof Error
              ? caught.message
              : 'Предложение недоступно.',
        });
      }
    })();
    return () => {
      offerLookupSequence.current += 1;
    };
  }, [
    authenticated,
    clearUserData,
    listedOffer,
    offersPhase,
    request,
    selectedOfferId,
    verifyReadBinding,
    view,
    workspaceScope,
  ]);

  const loadCandidates = useCallback(async () => {
    const epoch = sessionEpoch.current;
    const knownToken = csrfRef.current;
    const generation = ++candidateSequence.current;
    const scope = view + ':' + (supplierId ?? '') + ':' + selectedOfferId;
    const current = () =>
      epoch === sessionEpoch.current &&
      generation === candidateSequence.current;
    if (
      !authenticated ||
      view !== 'matches' ||
      !selectedOfferId ||
      !selectedOfferAvailable
    ) {
      setCandidates([]);
      return;
    }
    setCandidates([]);
    setSections((value) => ({
      ...value,
      candidates: { scope, phase: 'loading' },
    }));
    try {
      await verifyReadBinding(epoch, knownToken);
      if (!current()) return;
      const response = await request(
        '/v1/staff/supplier-offers/' + selectedOfferId + '/match-candidates',
      );
      if (!current()) return;
      await verifyReadBinding(epoch, knownToken);
      if (!current()) return;
      const rows = data<{ candidates?: Candidate[] }>(response)?.candidates;
      if (!Array.isArray(rows))
        throw new Error('Кандидаты не подтверждены сервером.');
      setCandidates(rows);
      setSections((value) => ({
        ...value,
        candidates: { scope, phase: 'ready' },
      }));
    } catch (caught) {
      if (!current()) return;
      if (caught instanceof SupplierApiError && caught.status === 401) {
        clearUserData();
        setError('Сеанс завершён. Войдите заново.');
        return;
      }
      setCandidates([]);
      setSections((value) => ({
        ...value,
        candidates: {
          scope,
          phase: 'error',
          error:
            caught instanceof Error
              ? caught.message
              : 'Не удалось загрузить кандидатов.',
        },
      }));
    }
  }, [
    authenticated,
    clearUserData,
    request,
    selectedOfferId,
    selectedOfferAvailable,
    supplierId,
    verifyReadBinding,
    view,
  ]);

  useEffect(() => {
    let active = true;
    const epoch = sessionEpoch.current;
    void (async () => {
      try {
        const csrfResponse = await request('/v1/staff/auth/csrf');
        const token = data<{ token?: string }>(csrfResponse)?.token;
        if (token && active && epoch === sessionEpoch.current) {
          csrfRef.current = token;
        }
        const profile = await request('/v1/staff/auth/me');
        if (!active || epoch !== sessionEpoch.current) return;
        setIdentity(data<RecordValue>(profile));
        setAuthenticated(true);
      } catch {
        if (active && epoch === sessionEpoch.current) clearUserData();
      }
    })();
    return () => {
      active = false;
    };
  }, [clearUserData, request]);

  useEffect(() => {
    if (!authenticated) return;
    const epoch = sessionEpoch.current;
    void loadWorkspace().catch((caught: unknown) => {
      if (epoch !== sessionEpoch.current) return;
      setError(
        caught instanceof Error
          ? caught.message
          : 'Не удалось загрузить раздел.',
      );
    });
  }, [authenticated, loadWorkspace]);

  useEffect(() => {
    void loadCandidates();
  }, [candidateRefresh, loadCandidates]);

  async function submitLogin(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    clearUserData();
    setBusy(true);
    try {
      const token = await refreshCsrf();
      const response = await request('/v1/staff/auth/login', {
        method: 'POST',
        headers: { 'X-CSRF-Token': token },
        body: JSON.stringify({ email, password }),
      });
      await refreshCsrf();
      setIdentity(data<RecordValue>(response));
      setAuthenticated(true);
      setPassword('');
      setNotice('Вход выполнен.');
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Не удалось выполнить вход.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    setBusy(true);
    try {
      await request('/v1/staff/auth/logout', { method: 'POST', body: '{}' });
      clearUserData();
      setNotice('Сеанс завершён.');
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Не удалось завершить сеанс.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function submitSupplier(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!can('suppliers.write')) return;
    const formElement = event.currentTarget;
    await runSupplierCreateSingleFlight(
      supplierCreateSubmissionRef,
      async () => {
        const actorId = String(identity?.id ?? '');
        let requestStarted = false;
        let retryingUnresolvedOperation = false;
        setBusy(true);
        setError('');
        setNotice('');
        try {
          const form = new FormData(formElement);
          const taxIdentifier = nullable(form.get('taxIdentifier'));
          const body = JSON.stringify({
            legalName: form.get('legalName'),
            shortName: nullable(form.get('shortName')),
            taxIdentifier,
            taxJurisdiction: taxIdentifier
              ? nullable(form.get('taxJurisdiction'))
              : null,
          });
          let attempt = await prepareSupplierCreateAttempt(
            actorId,
            body,
            window.sessionStorage,
          );
          if (attempt.kind === 'replacement-required') {
            const confirmed = window.confirm(
              'Результат предыдущей отправки не подтверждён. Новый запрос может создать вторую запись. Проверьте список поставщиков и подтвердите создание отдельной операции.',
            );
            if (!confirmed) {
              setError(
                'Изменённые данные не отправлены. Предыдущий запрос всё ещё можно повторить с исходными данными.',
              );
              return;
            }
            attempt = replaceSupplierCreateAttempt(
              actorId,
              attempt.bodyHash,
              window.sessionStorage,
            );
          }

          retryingUnresolvedOperation = attempt.kind === 'retry';
          if (retryingUnresolvedOperation)
            setNotice('Повторяем исходный запрос с тем же ключом.');
          requestStarted = true;
          const created = data<{ id?: string }>(
            await request('/v1/staff/suppliers', {
              method: 'POST',
              headers: { 'Idempotency-Key': attempt.idempotencyKey },
              body,
            }),
          );
          if (!created?.id)
            throw new Error(
              'Ответ не подтвердил результат. Повторите отправку без изменения данных.',
            );

          const cleared = clearSupplierCreateAttempt(
            actorId,
            window.sessionStorage,
          );
          setNotice(
            cleared
              ? 'Поставщик создан.'
              : 'Поставщик создан; состояние повтора не удалось очистить.',
          );
          router.push(`/staff/suppliers/${created.id}`);
        } catch (caught) {
          const currentRequestWasRejected =
            caught instanceof SupplierApiError &&
            caught.status < 500 &&
            caught.code !== 'IDEMPOTENCY_KEY_REUSED';
          // Rejecting a retry does not establish the first request's outcome.
          if (currentRequestWasRejected && !retryingUnresolvedOperation)
            clearSupplierCreateAttempt(actorId, window.sessionStorage);
          const message =
            caught instanceof Error
              ? caught.message
              : 'Не удалось создать поставщика.';
          const resultIsUncertain =
            requestStarted &&
            (retryingUnresolvedOperation || !currentRequestWasRejected);
          setError(
            resultIsUncertain
              ? `${message} Результат создания не подтверждён. Поставщик мог быть создан. Повторите отправку без изменения данных; перед новой операцией сначала проверьте список поставщиков.`
              : message,
          );
        } finally {
          setBusy(false);
        }
      },
    );
  }

  async function updateSupplier(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!supplier || !can('suppliers.write')) return;
    const form = new FormData(event.currentTarget);
    const taxIdentifier = nullable(form.get('taxIdentifier'));
    const taxJurisdiction = taxIdentifier
      ? nullable(form.get('taxJurisdiction'))
      : null;
    setBusy(true);
    setError('');
    try {
      await request(`/v1/staff/suppliers/${supplier.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          expectedVersion: supplier.version,
          legalName: form.get('legalName'),
          shortName: nullable(form.get('shortName')),
          taxIdentifier,
          taxJurisdiction,
          contactName: nullable(form.get('contactName')),
          email: nullable(form.get('email')),
          phone: nullable(form.get('phone')),
          website: nullable(form.get('website')),
          internalNotes: nullable(form.get('internalNotes')),
        }),
      });
      setNotice('Изменения сохранены отдельной редакцией.');
      await loadWorkspace();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Не удалось сохранить поставщика.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function archiveSupplier() {
    if (!can('suppliers.write')) return;
    if (!supplier || !window.confirm(`Архивировать «${supplier.legalName}»?`))
      return;
    setBusy(true);
    setError('');
    try {
      await request(`/v1/staff/suppliers/${supplier.id}/archive`, {
        method: 'POST',
        body: JSON.stringify({
          expectedVersion: supplier.version,
          reasonCode: 'STAFF_ARCHIVE',
        }),
      });
      setNotice('Поставщик архивирован.');
      router.push('/staff/suppliers');
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Не удалось архивировать поставщика.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function createOffer(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Capture the actual form and exact intent during the synchronous React
    // event. The event's currentTarget is not usable after an await.
    if (
      busy ||
      offerCreateSubmissionRef.current ||
      !can('suppliers.offers.write') ||
      !ready('suppliers')
    )
      return;
    if (!formSupplierKnown || !formBrandConfirmed) {
      setError(
        'Подтвердите выбранного поставщика и бренд по действующим спискам.',
      );
      return;
    }
    const formElement = event.currentTarget;
    const epoch = sessionEpoch.current;
    const actorId = identity?.id;
    const form = new FormData(formElement);
    const body = JSON.stringify({
      supplierId: form.get('supplierId'),
      brandId: nullable(form.get('brandId')),
      manufacturerName: nullable(form.get('manufacturerName')),
      originalPartNumber: nullable(form.get('originalPartNumber')),
      modification: nullable(form.get('modification')),
      modificationEvidence: form.get('modificationEvidence'),
      supplierPartNumber: nullable(form.get('supplierPartNumber')),
      offerName: nullable(form.get('offerName')),
      purchaseCost: nullable(form.get('purchaseCost')),
      currency: nullable(form.get('currency')),
      availabilityText: nullable(form.get('availabilityText')),
      leadTimeText: nullable(form.get('leadTimeText')),
      sourceUrl: nullable(form.get('sourceUrl')),
      // The form has no independently confirmed observation time. The server
      // records its own recordedAt; neither value should substitute for the other.
      sourceObservedAt: null,
    });

    await runSupplierCreateSingleFlight(offerCreateSubmissionRef, async () => {
      const sessionCurrent = () => epoch === sessionEpoch.current;
      if (!sessionCurrent()) return;
      setBusy(true);
      setError('');
      setNotice('');
      let started = false;
      let retrying = false;
      let confirmed = false;
      let mayRemoveAttempt = false;
      // The R1-007 key scope spans all supplier endpoints. Reuse the proven
      // digest/key storage primitive, but never the supplier-create key/intent.
      const scope = isUuid(actorId) ? 'offer:' + actorId : '';
      const storage = {
        getItem(key: string) {
          if (!sessionCurrent()) throw new Error('Сеанс изменился.');
          return window.sessionStorage.getItem(key);
        },
        setItem(key: string, value: string) {
          if (!sessionCurrent()) throw new Error('Сеанс изменился.');
          window.sessionStorage.setItem(key, value);
        },
        removeItem(key: string) {
          if (!sessionCurrent()) throw new Error('Сеанс изменился.');
          if (!mayRemoveAttempt)
            throw new Error(
              'Нельзя сбросить неподтверждённое состояние повтора.',
            );
          window.sessionStorage.removeItem(key);
        },
      };
      try {
        if (!scope) throw new Error('Не удалось определить сотрудника.');
        // Verify the live actor as well as the component's epoch. A CSRF
        // token from a changed login must never dispatch the old user's intent.
        const csrf = data<{ token?: string }>(
          await request('/v1/staff/auth/csrf'),
        );
        const token = csrf?.token;
        if (!sessionCurrent()) return;
        // STAFF_BOUND tokens are deterministic for the session binding.
        // Never install a fetched token into the shared ref before verifying
        // authority: a cross-tab login could have replaced the cookie.
        if (!token || token !== csrfRef.current) {
          clearUserData();
          setBusy(false);
          setError('Сеанс изменился. Войдите заново.');
          return;
        }
        const profile = data<RecordValue>(await request('/v1/staff/auth/me'));
        if (!sessionCurrent()) return;
        if (profile?.id !== actorId) {
          clearUserData();
          setBusy(false);
          setError('Сеанс изменился. Войдите заново.');
          return;
        }
        const attempt = await prepareSupplierCreateAttempt(
          scope,
          body,
          storage,
        );
        if (!sessionCurrent()) return;
        if (attempt.kind === 'replacement-required') {
          setError(
            'Результат предыдущего создания не подтверждён. Изменённые данные не отправлены. Верните исходные значения для безопасного повтора; проверьте реестр предложений.',
          );
          return;
        }
        retrying = attempt.kind === 'retry';
        if (retrying) setNotice('Повторяем исходный запрос с тем же ключом.');
        started = true;
        const response = await request(
          '/v1/staff/supplier-offers',
          {
            method: 'POST',
            headers: {
              'X-CSRF-Token': token,
              'Idempotency-Key': attempt.idempotencyKey,
            },
            body,
          },
          201,
        );
        if (!sessionCurrent()) return;
        if (!confirmedOfferCreate(response))
          throw new Error('Ответ не подтвердил создание предложения.');
        confirmed = true;
        mayRemoveAttempt = true;
        const cleared = clearSupplierCreateAttempt(scope, storage);
        // Receipt is definitive even if a subsequent refresh fails.
        setNotice(
          cleared
            ? 'Предложение поставщика создано.'
            : 'Предложение создано; не удалось очистить состояние повтора.',
        );
        if (formElement.isConnected) formElement.reset();
        setFormSupplierId('');
        setFormBrandId('');
        try {
          const live = data<RecordValue>(await request('/v1/staff/auth/me'));
          if (!sessionCurrent()) return;
          if (live?.id !== actorId) {
            clearUserData();
            setBusy(false);
            setError('Сеанс изменился. Войдите заново.');
            return;
          }
          const refreshed = await loadWorkspace();
          if (sessionCurrent() && refreshed.offers !== true)
            throw new Error('Реестр предложений недоступен.');
        } catch (caught) {
          if (sessionCurrent())
            setError(
              'Предложение создано, но реестр не обновился. Обновите список. ' +
                (caught instanceof Error ? caught.message : ''),
            );
        }
      } catch (caught) {
        if (!sessionCurrent()) return;
        // A retry may be denied before replay lookup (session/role changed).
        // Such denial establishes nothing about the previous request.
        const rejected =
          started && !retrying && isDefinitiveOfferRejection(caught);
        if (rejected) {
          mayRemoveAttempt = true;
          clearSupplierCreateAttempt(scope, storage);
        }
        const message =
          caught instanceof Error
            ? caught.message
            : 'Не удалось создать предложение.';
        setError(
          started && !confirmed && !rejected
            ? message +
                ' Результат создания не подтверждён. Повторите отправку без изменения данных тем же запросом.'
            : message,
        );
      } finally {
        if (sessionCurrent()) setBusy(false);
      }
    });
  }

  async function archiveOffer(offer: Offer) {
    if (!can('suppliers.offers.write') || !ready('offers')) return;
    if (!window.confirm(`Архивировать предложение ${offer.id.slice(0, 8)}?`))
      return;
    setBusy(true);
    try {
      await request(`/v1/staff/supplier-offers/${offer.id}/archive`, {
        method: 'POST',
        body: JSON.stringify({
          expectedVersion: offer.version,
          reasonCode: 'STAFF_ARCHIVE',
        }),
      });
      setNotice('Предложение архивировано.');
      await loadWorkspace();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Не удалось архивировать предложение.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function proposeMatch(candidate: Candidate) {
    if (
      !currentOffer ||
      !selectedOfferAvailable ||
      !canDecide ||
      !ready('proposals') ||
      !ready('candidates')
    )
      return;
    setBusy(true);
    setError('');
    try {
      await request(
        `/v1/staff/supplier-offers/${currentOffer.id}/match-proposals`,
        {
          method: 'POST',
          body: JSON.stringify({
            productId: candidate.productId,
            expectedOfferVersion: currentOffer.version,
            expectedProductVersion: candidate.productVersion,
          }),
        },
      );
      setNotice('Предложение создано и ожидает решения сотрудника.');
      await loadWorkspace();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Не удалось создать предложение связи.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function decideProposal(
    proposal: Proposal,
    decision: 'APPROVE' | 'REJECT',
  ) {
    if (
      !currentOffer ||
      !selectedOfferAvailable ||
      !canDecide ||
      !ready('proposals') ||
      proposal.offerId !== currentOffer.id
    )
      return;
    setBusy(true);
    setError('');
    try {
      const product = data<RecordValue>(
        await request(`/v1/staff/catalog/products/${proposal.productId}`),
      );
      await request(
        `/v1/staff/supplier-match-proposals/${proposal.id}/decision`,
        {
          method: 'POST',
          body: JSON.stringify({
            decision,
            expectedVersion: proposal.version,
            expectedOfferVersion: currentOffer.version,
            expectedProductVersion: product.version,
            expectedCurrentMatchProposalId: currentOffer.currentMatchProposalId,
            reasonCode:
              decision === 'APPROVE' ? 'IDENTITY_CONFIRMED' : 'STAFF_REJECTED',
          }),
        },
      );
      setNotice(
        decision === 'APPROVE'
          ? 'Связь подтверждена вручную.'
          : 'Предложение отклонено.',
      );
      await loadWorkspace();
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : 'Решение не сохранено. Обновите данные.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function unlinkMatch() {
    if (
      !currentOffer?.currentMatchProposalId ||
      !canDecide ||
      !selectedOfferAvailable
    )
      return;
    if (!window.confirm('Снять подтверждённую связь с товаром?')) return;
    setBusy(true);
    setError('');
    try {
      await request(
        `/v1/staff/supplier-offers/${currentOffer.id}/match/unlink`,
        {
          method: 'POST',
          body: JSON.stringify({
            expectedVersion: currentOffer.version,
            expectedCurrentMatchProposalId: currentOffer.currentMatchProposalId,
            reasonCode: 'MANUAL_REVIEW',
            reason: 'Staff removed the association after review.',
          }),
        },
      );
      setNotice(
        'Связь снята. Предыдущая связь не восстановлена автоматически.',
      );
      await loadWorkspace();
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : 'Не удалось снять связь.',
      );
    } finally {
      setBusy(false);
    }
  }

  const nav = (
    <nav className={styles.nav} aria-label="Разделы поставщиков">
      <Link
        aria-current={view === 'directory' ? 'page' : undefined}
        href="/staff/suppliers"
      >
        Поставщики
      </Link>
      <Link
        aria-current={view === 'offers' ? 'page' : undefined}
        href="/staff/suppliers/offers"
      >
        Предложения
      </Link>
      <Link
        aria-current={view === 'matches' ? 'page' : undefined}
        href="/staff/suppliers/matches"
      >
        Сопоставления
      </Link>
      <Link href="/staff/suppliers/ingestion">Проверка источников</Link>
    </nav>
  );

  if (!authenticated)
    return (
      <main className={styles.authShell}>
        <form className={styles.loginCard} onSubmit={submitLogin}>
          <p className={styles.eyebrow}>STDU / STAFF</p>
          <h1>Рабочее пространство поставщиков</h1>
          <p>Войдите под сотрудником с выданными разрешениями R1-007.</p>
          <label>
            Рабочая почта
            <input
              autoComplete="username"
              onChange={(event) => setEmail(event.target.value)}
              required
              type="email"
              value={email}
            />
          </label>
          <label>
            Пароль
            <input
              autoComplete="current-password"
              onChange={(event) => setPassword(event.target.value)}
              required
              type="password"
              value={password}
            />
          </label>
          {error && (
            <p className={styles.error} role="alert">
              {error}
            </p>
          )}
          <button className={styles.primary} disabled={busy} type="submit">
            {busy ? 'Проверяем…' : 'Войти'}
          </button>
        </form>
      </main>
    );

  return (
    <main className={styles.shell}>
      <header className={styles.header}>
        <div>
          <p className={styles.eyebrow}>STDU / STAFF / SUPPLIERS</p>
          <h1>
            {view === 'directory'
              ? 'Поставщики'
              : view === 'detail'
                ? 'Карточка поставщика'
                : view === 'offers'
                  ? 'Предложения поставщиков'
                  : 'Ручные сопоставления'}
          </h1>
        </div>
        <div className={styles.userBox}>
          <span>{String(identity?.displayName ?? identity?.email ?? '')}</span>
          <button
            className={styles.secondary}
            disabled={busy}
            onClick={signOut}
            type="button"
          >
            Выйти
          </button>
        </div>
      </header>
      {nav}
      {notice && (
        <p className={styles.notice} role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}

      <SectionMessage state={sectionState('permissions')} />
      {view === 'directory' && (
        <section className={styles.grid}>
          {mayShowForm('suppliers.write') ? (
            <form className={styles.card} onSubmit={submitSupplier}>
              <div className={styles.sectionHeading}>
                <div>
                  <p className={styles.eyebrow}>НОВАЯ ЗАПИСЬ</p>
                  <h2>Добавить поставщика</h2>
                </div>
              </div>
              <fieldset
                disabled={busy || !can('suppliers.write')}
                style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}
              >
                <label>
                  Юридическое или торговое имя
                  <input maxLength={240} name="legalName" required />
                </label>
                <div className={styles.twoColumns}>
                  <label>
                    Короткое имя
                    <input maxLength={160} name="shortName" />
                  </label>
                  <label>
                    Юрисдикция
                    <input
                      defaultValue="RU"
                      maxLength={2}
                      name="taxJurisdiction"
                    />
                  </label>
                </div>
                <label>
                  Налоговый идентификатор
                  <input maxLength={64} name="taxIdentifier" />
                </label>
                <button
                  className={styles.primary}
                  disabled={busy}
                  type="submit"
                >
                  Создать поставщика
                </button>
              </fieldset>
            </form>
          ) : (
            <section className={styles.card}>
              <p className={styles.muted}>Создание поставщика недоступно.</p>
            </section>
          )}
          <section className={styles.card}>
            <div className={styles.sectionHeading}>
              <div>
                <p className={styles.eyebrow}>АКТИВНЫЕ</p>
                <h2>Справочник</h2>
              </div>
              <button
                className={styles.secondary}
                onClick={() => void loadWorkspace()}
                type="button"
              >
                Обновить
              </button>
            </div>
            <SectionMessage state={sectionState('suppliers')} />
            {visible('suppliers') &&
              (suppliers.length === 0 ? (
                ready('suppliers') && (
                  <p className={styles.muted}>Активных поставщиков пока нет.</p>
                )
              ) : (
                <div className={styles.rows}>
                  {suppliers.map((item) => (
                    <Link
                      className={styles.row}
                      href={`/staff/suppliers/${item.id}`}
                      key={item.id}
                    >
                      <span>
                        <strong>{item.legalName}</strong>
                        <small>
                          {item.shortName
                            ? String(item.shortName)
                            : 'Профиль поставщика'}
                        </small>
                      </span>
                      <span className={styles.rowArrow}>Открыть ↗</span>
                    </Link>
                  ))}
                </div>
              ))}
            {pageControls('suppliers', 'поставщиков')}
          </section>
        </section>
      )}

      {view === 'detail' && (
        <div className={styles.grid}>
          {supplier ? (
            <form className={styles.card} onSubmit={updateSupplier}>
              <SectionMessage state={sectionState('profile')} />
              <div className={styles.sectionHeading}>
                <div>
                  <p className={styles.eyebrow}>
                    ПРОФИЛЬ · ВЕРСИЯ {supplier.version}
                  </p>
                  <h2>{supplier.legalName}</h2>
                </div>
                <span className={styles.state}>{supplier.state}</span>
              </div>
              <fieldset
                disabled={busy || !can('suppliers.write')}
                style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}
              >
                <div className={styles.twoColumns}>
                  <label>
                    Полное имя
                    <input
                      defaultValue={supplier.legalName}
                      maxLength={240}
                      name="legalName"
                      required
                    />
                  </label>
                  <label>
                    Короткое имя
                    <input
                      defaultValue={String(supplier.shortName ?? '')}
                      maxLength={160}
                      name="shortName"
                    />
                  </label>
                  <label>
                    Налоговый идентификатор
                    <input
                      defaultValue={String(supplier.taxIdentifier ?? '')}
                      maxLength={64}
                      name="taxIdentifier"
                    />
                  </label>
                  <label>
                    Юрисдикция
                    <input
                      defaultValue={String(supplier.taxJurisdiction ?? '')}
                      maxLength={2}
                      name="taxJurisdiction"
                    />
                  </label>
                  <label>
                    Контактное лицо
                    <input
                      defaultValue={String(supplier.contactName ?? '')}
                      maxLength={160}
                      name="contactName"
                    />
                  </label>
                  <label>
                    Рабочая почта
                    <input
                      defaultValue={String(supplier.email ?? '')}
                      maxLength={254}
                      name="email"
                      type="email"
                    />
                  </label>
                  <label>
                    Телефон
                    <input
                      defaultValue={String(supplier.phone ?? '')}
                      maxLength={64}
                      name="phone"
                    />
                  </label>
                  <label>
                    Сайт
                    <input
                      defaultValue={String(supplier.website ?? '')}
                      maxLength={2048}
                      name="website"
                      type="url"
                    />
                  </label>
                </div>
                <label>
                  Внутренние заметки
                  <textarea
                    defaultValue={String(supplier.internalNotes ?? '')}
                    maxLength={4000}
                    name="internalNotes"
                    rows={4}
                  />
                </label>
                {can('suppliers.write') && (
                  <div className={styles.actions}>
                    <button
                      className={styles.primary}
                      disabled={busy}
                      type="submit"
                    >
                      Сохранить новую редакцию
                    </button>
                    <button
                      className={styles.danger}
                      disabled={busy || supplier.state !== 'ACTIVE'}
                      onClick={() => void archiveSupplier()}
                      type="button"
                    >
                      Архивировать
                    </button>
                  </div>
                )}
              </fieldset>
            </form>
          ) : (
            <section className={styles.card}>
              <h2>Профиль</h2>
              <SectionMessage state={sectionState('profile')} />
            </section>
          )}
          <div className={styles.stack}>
            <section className={styles.card}>
              <div className={styles.sectionHeading}>
                <div>
                  <p className={styles.eyebrow}>ТЕКУЩИЕ ЗАПИСИ</p>
                  <h2>Предложения</h2>
                </div>
                <Link
                  className={styles.textLink}
                  href="/staff/suppliers/offers"
                >
                  Все предложения ↗
                </Link>
              </div>
              <SectionMessage state={sectionState('offers')} />
              {offers.map((offer) => (
                <Link
                  className={styles.compactRow}
                  href={`/staff/suppliers/matches?offerId=${offer.id}`}
                  key={offer.id}
                >
                  <span>
                    <strong>
                      {String(
                        offer.currentRevision.originalPartNumber ??
                          offer.currentRevision.offerName ??
                          'Без артикула',
                      )}
                    </strong>
                    <small>
                      {String(
                        offer.currentRevision.manufacturerName ??
                          'Производитель не указан',
                      )}
                    </small>
                  </span>
                  <span>
                    {String(
                      offer.currentRevision.purchaseCost ?? 'Цена не указана',
                    )}{' '}
                    {String(offer.currentRevision.currency ?? '')}
                    <small>
                      {' '}
                      ·{' '}
                      {priceFreshnessLabel(
                        offer.freshness,
                        offer.currentRevision.purchaseCost,
                      )}
                    </small>
                  </span>
                </Link>
              ))}
              {ready('offers') && offers.length === 0 && (
                <p className={styles.muted}>Предложений пока нет.</p>
              )}
              {pageControls('offers', 'предложений')}
            </section>
            <section className={styles.card}>
              <div className={styles.sectionHeading}>
                <div>
                  <p className={styles.eyebrow}>НЕИЗМЕНЯЕМАЯ ИСТОРИЯ</p>
                  <h2>Редакции профиля</h2>
                </div>
              </div>
              <SectionMessage state={sectionState('revisions')} />
              {revisions.map((revision) => (
                <div className={styles.compactRow} key={String(revision.id)}>
                  <span>Редакция {String(revision.revisionNo)}</span>
                  <time>
                    {new Date(String(revision.recordedAt)).toLocaleString(
                      'ru-RU',
                    )}
                  </time>
                </div>
              ))}
              {pageControls('revisions', 'редакций')}
            </section>
            <section className={styles.card}>
              <div className={styles.sectionHeading}>
                <div>
                  <p className={styles.eyebrow}>ЖУРНАЛ ДОСТУПА</p>
                  <h2>Аудит</h2>
                </div>
              </div>
              <SectionMessage state={sectionState('audit')} />
              {auditRows.map((row) => (
                <div className={styles.compactRow} key={String(row.id)}>
                  <span>
                    <strong>{String(row.action)}</strong>
                    <small>
                      {(row.changedFieldNames as string[] | undefined)?.join(
                        ', ',
                      ) ?? ''}
                    </small>
                  </span>
                  <time>
                    {new Date(String(row.createdAt)).toLocaleString('ru-RU')}
                  </time>
                </div>
              ))}
              {pageControls('audit', 'событий')}
            </section>
          </div>
        </div>
      )}

      {view === 'offers' && (
        <>
          <div
            className={styles.inlineActions}
            role="group"
            aria-label="Режим просмотра предложений"
          >
            <button
              type="button"
              className={comparisonMode ? styles.secondary : styles.primary}
              aria-pressed={!comparisonMode}
              disabled={busy}
              onClick={() => setOffersMode('registry')}
            >
              Реестр
            </button>
            {can('suppliers.offers.read', 'suppliers.read') && (
              <button
                type="button"
                className={
                  offersMode === 'comparison'
                    ? styles.primary
                    : styles.secondary
                }
                aria-pressed={offersMode === 'comparison'}
                disabled={busy}
                onClick={() => setOffersMode('comparison')}
              >
                Сравнение предложений
              </button>
            )}
            {canViewInquiryOffers && (
              <button
                type="button"
                className={
                  offersMode === 'inquiry' ? styles.primary : styles.secondary
                }
                aria-pressed={offersMode === 'inquiry'}
                disabled={busy}
                onClick={() => setOffersMode('inquiry')}
              >
                По строке заявки
              </button>
            )}
          </div>
          {offersMode === 'inquiry' && (
            <div className={styles.stack}>
              {canViewInquiryOffers ? (
                process.env.NEXT_PUBLIC_M46_SPECIFICATIONS === 'v1' &&
                can('specifications.read', 'inquiries.documents.read') ? (
                  <InquiryFileMode
                    key={String(identity?.id ?? '')}
                    read={readScopedSource}
                    readOffers={readComparisonPage}
                    pdfEnabled={
                      process.env.NEXT_PUBLIC_M46_PDF_POSITIVE ===
                      'sealed-synthetic-v1'
                    }
                  />
                ) : (
                  <InquiryOfferComparison
                    key={String(identity?.id ?? '')}
                    read={readScopedSource}
                    readOffers={readComparisonPage}
                  />
                )
              ) : (
                <p className={styles.muted}>Сравнение по заявке недоступно.</p>
              )}
            </div>
          )}
          {offersMode === 'comparison' && (
            <div className={styles.stack}>
              {can('suppliers.offers.read', 'suppliers.read') ? (
                <OfferComparison read={readComparisonPage} />
              ) : (
                <p className={styles.muted}>Сравнение недоступно.</p>
              )}
            </div>
          )}
        </>
      )}

      {view === 'offers' && (
        <div
          className={styles.grid}
          hidden={comparisonMode}
          style={comparisonMode ? { display: 'none' } : undefined}
        >
          {mayShowForm('suppliers.offers.write') ? (
            <form className={styles.card} onSubmit={createOffer}>
              <div className={styles.sectionHeading}>
                <div>
                  <p className={styles.eyebrow}>НОВАЯ РЕДАКЦИЯ</p>
                  <h2>Добавить предложение</h2>
                </div>
              </div>
              <fieldset
                disabled={busy || !can('suppliers.offers.write')}
                style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}
              >
                <SectionMessage state={sectionState('suppliers')} />
                <label>
                  Поставщик
                  <select
                    name="supplierId"
                    required
                    disabled={!ready('suppliers')}
                    value={formSupplierId}
                    onChange={(event) => setFormSupplierId(event.target.value)}
                  >
                    {formSupplierId && !formSupplierKnown && (
                      <option value={formSupplierId} disabled>
                        Выбор не подтверждён: загрузите страницу
                      </option>
                    )}
                    <option value="">Выберите поставщика</option>
                    {suppliers.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.legalName}
                      </option>
                    ))}
                  </select>
                </label>
                {pageControls('suppliers', 'поставщиков')}
                <SectionMessage state={sectionState('brands')} />
                <label>
                  Бренд
                  <select
                    name="brandId"
                    disabled={!ready('brands')}
                    value={formBrandId}
                    onChange={(event) => setFormBrandId(event.target.value)}
                  >
                    {formBrandId && !formBrandKnown && (
                      <option value={formBrandId} disabled>
                        Выбор бренда не подтверждён
                      </option>
                    )}
                    <option value="">Не указан</option>
                    {brands.map((brand) => (
                      <option key={brand.id} value={brand.id}>
                        {brand.name}
                      </option>
                    ))}
                  </select>
                </label>
                {pageControls('brands', 'брендов')}
                {formBrandId && !formBrandKnown && (
                  <button
                    type="button"
                    className={styles.secondary}
                    disabled={busy}
                    onClick={() => setFormBrandId('')}
                  >
                    Не указывать бренд
                  </button>
                )}
                <div className={styles.twoColumns}>
                  <label>
                    Производитель
                    <input maxLength={200} name="manufacturerName" />
                  </label>
                  <label>
                    Оригинальный артикул
                    <input maxLength={160} name="originalPartNumber" />
                  </label>
                </div>
                <div className={styles.twoColumns}>
                  <label>
                    Модификация
                    <input maxLength={160} name="modification" />
                  </label>
                  <label>
                    Статус модификации
                    <select name="modificationEvidence">
                      <option value="CONFIRMED_NONE">
                        Подтверждено: без модификации
                      </option>
                      <option value="SPECIFIED">Указана модификация</option>
                      <option value="UNKNOWN">Неизвестно</option>
                    </select>
                  </label>
                </div>
                <div className={styles.twoColumns}>
                  <label>
                    Закупочная стоимость
                    <input
                      inputMode="decimal"
                      name="purchaseCost"
                      pattern="(?:[1-9][0-9]*(?:\.[0-9]*[1-9])?|0\.[0-9]*[1-9])"
                      placeholder="Без стоимости — оставить пустым"
                    />
                  </label>
                  <label>
                    Валюта
                    <select name="currency">
                      <option value="">Не указана</option>
                      <option>RUB</option>
                      <option>CNY</option>
                      <option>USD</option>
                      <option>EUR</option>
                    </select>
                  </label>
                </div>
                <div className={styles.twoColumns}>
                  <label>
                    Артикул поставщика
                    <input maxLength={160} name="supplierPartNumber" />
                  </label>
                  <label>
                    Название предложения
                    <input maxLength={240} name="offerName" />
                  </label>
                  <label>
                    Наличие
                    <input maxLength={500} name="availabilityText" />
                  </label>
                  <label>
                    Срок поставки
                    <input maxLength={160} name="leadTimeText" />
                  </label>
                </div>
                <label>
                  URL источника
                  <input maxLength={2048} name="sourceUrl" type="url" />
                </label>
                <p className={styles.muted}>
                  Дата наблюдения источника не указана. Время записи сохраняется
                  сервером.
                </p>
                <button
                  className={styles.primary}
                  disabled={
                    busy ||
                    !ready('suppliers') ||
                    !formSupplierKnown ||
                    !formBrandConfirmed
                  }
                  type="submit"
                >
                  Сохранить предложение
                </button>
              </fieldset>
            </form>
          ) : (
            <section className={styles.card}>
              <p className={styles.muted}>Создание предложения недоступно.</p>
              <SectionMessage state={sectionState('suppliers')} />
              <SectionMessage state={sectionState('brands')} />
            </section>
          )}
          <section className={styles.card}>
            <div className={styles.sectionHeading}>
              <div>
                <p className={styles.eyebrow}>ВНУТРЕННИЙ РЕЕСТР</p>
                <h2>Предложения</h2>
              </div>
              <button
                className={styles.secondary}
                onClick={() => void loadWorkspace()}
                type="button"
              >
                Обновить
              </button>
            </div>
            <SectionMessage state={sectionState('offers')} />
            {offers.map((offer) => (
              <article className={styles.offerRow} key={offer.id}>
                <div>
                  <strong>{String(offer.supplierName)}</strong>
                  <small>
                    {String(
                      offer.currentRevision.manufacturerName ??
                        'Производитель не указан',
                    )}{' '}
                    ·{' '}
                    {String(
                      offer.currentRevision.originalPartNumber ??
                        'Артикул не указан',
                    )}
                  </small>
                  <small>
                    {String(
                      offer.currentRevision.availabilityText ??
                        'Наличие не указано',
                    )}{' '}
                    ·{' '}
                    {String(
                      offer.currentRevision.leadTimeText ?? 'Срок не указан',
                    )}
                  </small>
                  <small>
                    Связь с каталогом: {catalogMatchLabel(offer.matchStatus)}
                  </small>
                  <OfferPriceDates
                    sourceObservedAt={offer.currentRevision.sourceObservedAt}
                    expiresAt={offer.currentRevision.expiresAt}
                  />
                </div>
                <div className={styles.offerCost}>
                  <strong>
                    {String(offer.currentRevision.purchaseCost ?? 'По запросу')}
                  </strong>
                  <small>{String(offer.currentRevision.currency ?? '')}</small>
                  <small>
                    {priceFreshnessLabel(
                      offer.freshness,
                      offer.currentRevision.purchaseCost,
                    )}
                  </small>
                </div>
                <div className={styles.inlineActions}>
                  <Link
                    className={styles.textLink}
                    href={`/staff/suppliers/matches?offerId=${offer.id}`}
                  >
                    Связи
                  </Link>
                  {can('suppliers.offers.write') && (
                    <button
                      className={styles.dangerSmall}
                      disabled={
                        busy || !ready('offers') || offer.state !== 'ACTIVE'
                      }
                      onClick={() => void archiveOffer(offer)}
                      type="button"
                    >
                      Архив
                    </button>
                  )}
                </div>
              </article>
            ))}
            {ready('offers') && offers.length === 0 && (
              <p className={styles.muted}>Предложений пока нет.</p>
            )}
            {pageControls('offers', 'предложений')}
          </section>
        </div>
      )}

      {view === 'matches' && (
        <div className={styles.stack}>
          <section className={styles.card}>
            <div className={styles.sectionHeading}>
              <div>
                <p className={styles.eyebrow}>ТОЛЬКО РУЧНЫЕ РЕШЕНИЯ</p>
                <h2>Выберите предложение</h2>
              </div>
              <button
                className={styles.secondary}
                onClick={() => void loadWorkspace()}
                type="button"
              >
                Обновить
              </button>
            </div>
            <SectionMessage state={sectionState('offers')} />
            <label>
              Предложение поставщика
              <select
                onChange={(event) => setSelectedOfferId(event.target.value)}
                value={selectedOfferId}
              >
                <option value="">Выберите предложение</option>
                {selectedOfferId &&
                  !offers.some((offer) => offer.id === selectedOfferId) && (
                    <option value={selectedOfferId}>
                      {currentOffer
                        ? currentOffer.supplierName +
                          ' · ' +
                          String(
                            currentOffer.currentRevision.originalPartNumber ??
                              currentOffer.id,
                          )
                        : 'Запрошенное предложение'}
                    </option>
                  )}
                {offers.map((offer) => (
                  <option key={offer.id} value={offer.id}>
                    {offer.supplierName} ·{' '}
                    {String(
                      offer.currentRevision.originalPartNumber ??
                        offer.currentRevision.offerName ??
                        offer.id,
                    )}
                  </option>
                ))}
              </select>
            </label>
            {pageControls('offers', 'предложений')}
            {lookupState && lookupState.phase === 'loading' && (
              <p className={styles.muted} role="status">
                Проверяем запрошенное предложение…
              </p>
            )}
            {lookupState?.phase === 'error' && (
              <p className={styles.error} role="alert">
                {lookupState.error}
              </p>
            )}
            {currentOffer && (
              <div className={styles.offerSummary}>
                <div>
                  <strong>{String(currentOffer.supplierName)}</strong>
                  <span>
                    {String(
                      currentOffer.currentRevision.manufacturerName ?? '',
                    )}{' '}
                    ·{' '}
                    {String(
                      currentOffer.currentRevision.originalPartNumber ?? '',
                    )}
                  </span>
                </div>
                <span className={styles.state}>
                  Связь с каталогом:{' '}
                  {catalogMatchLabel(currentOffer.matchStatus)}
                </span>
                <span>
                  {String(
                    currentOffer.currentRevision.purchaseCost ?? 'Без цены',
                  )}{' '}
                  {String(currentOffer.currentRevision.currency ?? '')}
                  {' · '}
                  {priceFreshnessLabel(
                    currentOffer.freshness,
                    currentOffer.currentRevision.purchaseCost,
                  )}
                </span>
                {canDecide && currentOffer.currentMatchProposalId && (
                  <button
                    className={styles.dangerSmall}
                    disabled={busy}
                    onClick={() => void unlinkMatch()}
                    type="button"
                  >
                    Снять связь
                  </button>
                )}
              </div>
            )}
          </section>
          {currentOffer && (
            <section className={styles.card}>
              <div className={styles.sectionHeading}>
                <div>
                  <p className={styles.eyebrow}>СТРОГОЕ СОВПАДЕНИЕ</p>
                  <h2>Точные кандидаты</h2>
                </div>
                <span className={styles.muted}>Без автосвязей и аналогов</span>
              </div>
              <SectionMessage state={sectionState('candidates')} />
              {ready('candidates') &&
                (candidates.length === 0 ? (
                  <p className={styles.muted}>
                    Совпадений по полному идентификатору нет. Проверьте бренд,
                    производителя, артикул и модификацию.
                  </p>
                ) : (
                  candidates.map((candidate) => {
                    const pending = proposals.some(
                      (proposal) =>
                        proposal.offerId === currentOffer.id &&
                        proposal.productId === candidate.productId &&
                        proposal.state === 'PENDING',
                    );
                    return (
                      <article
                        className={styles.candidateRow}
                        key={candidate.productId}
                      >
                        <div>
                          <strong>
                            {candidate.manufacturerName} ·{' '}
                            {candidate.originalPartNumber}
                          </strong>
                          <small>
                            {String(
                              candidate.modification ?? 'Без модификации',
                            )}{' '}
                            · {String(candidate.identityEvidenceKind)}
                          </small>
                          <small>Каталог: {candidate.productId}</small>
                        </div>
                        {canDecide && (
                          <button
                            className={
                              pending ? styles.secondary : styles.primary
                            }
                            disabled={busy || pending || !ready('proposals')}
                            onClick={() => void proposeMatch(candidate)}
                            type="button"
                          >
                            {pending ? 'Ожидает решения' : 'Предложить связь'}
                          </button>
                        )}
                      </article>
                    );
                  })
                ))}
            </section>
          )}
          <section className={styles.card}>
            <div className={styles.sectionHeading}>
              <div>
                <p className={styles.eyebrow}>ИСТОРИЯ РЕШЕНИЙ</p>
                <h2>
                  {proposalQueue
                    ? 'Очередь ожидающих решений'
                    : 'История решений'}
                </h2>
              </div>
            </div>
            <SectionMessage state={sectionState('proposals')} />
            {pages.proposals?.nextCursor && (
              <p className={styles.muted}>
                Очередь загружена частично; сервер проверяет повторные
                предложения связи.
              </p>
            )}
            <div className={styles.inlineActions}>
              <button
                type="button"
                className={styles.secondary}
                aria-pressed={proposalQueue}
                disabled={busy}
                onClick={() => void changeProposalQueue(true)}
              >
                Ожидают решения
              </button>
              <button
                type="button"
                className={styles.secondary}
                aria-pressed={!proposalQueue}
                disabled={busy}
                onClick={() => void changeProposalQueue(false)}
              >
                Все решения
              </button>
            </div>
            {proposals.map((proposal) => (
              <article className={styles.proposalRow} key={proposal.id}>
                <div>
                  <strong>
                    {String(proposal.state)} · {proposal.productId}
                  </strong>
                  <small>
                    {proposal.id} · версия {proposal.version}
                  </small>
                  <small>
                    {proposal.decisionReasonCode
                      ? String(proposal.decisionReasonCode)
                      : 'Ожидает решения сотрудника'}
                  </small>
                </div>
                {proposal.offerId !== selectedOfferId && (
                  <button
                    className={styles.secondary}
                    type="button"
                    disabled={busy}
                    onClick={() => setSelectedOfferId(proposal.offerId)}
                  >
                    Открыть предложение
                  </button>
                )}
                {canDecide && proposal.state === 'PENDING' && (
                  <div className={styles.inlineActions}>
                    <button
                      className={styles.primary}
                      disabled={
                        busy ||
                        !currentOffer ||
                        currentOffer.id !== proposal.offerId ||
                        !ready('proposals')
                      }
                      onClick={() => void decideProposal(proposal, 'APPROVE')}
                      type="button"
                    >
                      Подтвердить
                    </button>
                    <button
                      className={styles.secondary}
                      disabled={
                        busy ||
                        !currentOffer ||
                        currentOffer.id !== proposal.offerId ||
                        !ready('proposals')
                      }
                      onClick={() => void decideProposal(proposal, 'REJECT')}
                      type="button"
                    >
                      Отклонить
                    </button>
                  </div>
                )}
                {proposal.currentForOffer && (
                  <span className={styles.state}>Текущая связь</span>
                )}
              </article>
            ))}
            {ready('proposals') && proposals.length === 0 && (
              <p className={styles.muted}>
                {proposalQueue
                  ? 'Нет ожидающих решений.'
                  : 'История решений пуста.'}
              </p>
            )}
            {pageControls('proposals', 'решений')}
          </section>
        </div>
      )}
    </main>
  );
}
