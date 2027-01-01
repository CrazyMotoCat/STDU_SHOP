import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { assertM23RuntimeOwned } from '../scripts/m23-runtime-ownership.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaPg } from '@prisma/adapter-pg';
import { expect, it } from 'vitest';
import { PrismaClient } from '../src/generated/prisma/client.js';
import { createApiApp } from '../src/app.factory.js';
import { SupplierIngestionWorker } from '../src/supplier-ingestion/supplier-ingestion.worker.js';
import {
  m23CleanDirectEnv,
  withM23Browsers,
  withThreeRowExtractor,
} from '../scripts/m23-acceptance-stand.mjs';

import {
  openNamedReview,
  visitGuestProduct,
} from './fixtures/m23-browser-workflow.js';
import {
  type Obj,
  obj,
  str,
  digest,
  catalog,
  actor,
  importCatalogRows,
} from './fixtures/m23-catalog-source.js';
const enabled =
  process.env.M23_TEST_ENABLED === 'true' &&
  process.env.R1_009A_TEST_ENABLED === 'true' &&
  process.env.R1_008B_TEST_ENABLED === 'true';
const ingestion = '/v1/staff/ingestion';
const offers = '/v1/staff/supplier-offers';
const fallback = { kind: 'ON_REQUEST', label: 'Цена по запросу' };
it.skipIf(!enabled)(
  'M23: one published SKU across private CSV/XLSX, individual source decisions, explicit matching/publication and natural procurement expiry',
  async () => {
    // A wrong per-run proof must not consume the real marker. A successful
    // claim is one-shot. No application or synthetic account exists yet.
    await expect(
      assertM23RuntimeOwned({
        ...process.env,
        M23_TEST_RUN_PROOF: randomBytes(32).toString('hex'),
      }),
    ).rejects.toThrow('ownership');
    await expect(
      assertM23RuntimeOwned({ ...process.env, M23_TEST_ENABLED: 'false' }),
    ).rejects.toThrow('ownership');
    const wrongRedis = new URL(process.env.REDIS_URL!);
    wrongRedis.pathname = '/1';
    await expect(
      assertM23RuntimeOwned({ ...process.env, REDIS_URL: wrongRedis.href }),
    ).rejects.toThrow('ownership');
    const wrongDatabase = new URL(process.env.STAFF_DATABASE_URL!);
    wrongDatabase.pathname = '/postgres';
    await expect(
      assertM23RuntimeOwned({
        ...process.env,
        STAFF_DATABASE_URL: wrongDatabase.href,
      }),
    ).rejects.toThrow('ownership');
    await assertM23RuntimeOwned();
    await expect(assertM23RuntimeOwned()).rejects.toThrow('ownership');
    const root = await mkdtemp(join(tmpdir(), 'stdu-m23-cross-'));
    const oldRoot = process.env.FILE_STORAGE_ROOT;
    const oldUrl = process.env.INGESTION_INTERNAL_URL;
    const extraction = new URL(process.env.SUPPLIER_INGESTION_URL!);
    expect(extraction.hostname).toBe('127.0.0.1');
    process.env.FILE_STORAGE_ROOT = root;
    process.env.INGESTION_INTERNAL_URL = extraction.origin;
    const db = new PrismaClient({
      adapter: new PrismaPg({
        connectionString: process.env.MIGRATION_DATABASE_URL!,
      }),
    });
    let app: Awaited<ReturnType<typeof createApiApp>> | undefined;
    try {
      const ident = await db.$queryRaw<
        { name: string }[]
      >`SELECT current_database() AS name`;
      expect(ident[0]?.name).toBe('stdu_r1_008b_test');
      app = await createApiApp();
      await app.listen(0, '127.0.0.1');
      const api = `http://127.0.0.1:${app.getHttpServer().address().port}`;
      const worker = app.get(SupplierIngestionWorker);
      const editorUser = await actor(
        db,
        api,
        [
          'catalog.references.read',
          'catalog.categories.write',
          'catalog.brands.write',
          'catalog.products.read',
          'catalog.products.write',
          'catalog.products.submit',
          'catalog.products.publish',
        ],
        'editor',
      );
      const buyer = await actor(
        db,
        api,
        [
          'ingestion.read',
          'ingestion.sources.write',
          'ingestion.run',
          'ingestion.review',
          'suppliers.read',
          'suppliers.write',
          'suppliers.offers.read',
          'suppliers.offers.write',
          'suppliers.matches.decide',
          'catalog.products.read',
          'catalog.references.read',
        ],
        'sourcing',
      );
      const readOnly = await actor(db, api, ['ingestion.read'], 'observer');
      const editor = editorUser.session,
        staff = buyer.session;
      const tag = randomUUID().slice(0, 8),
        sku = 'TEST-CTRL-001',
        slug = `m23-${tag}`,
        brandName = 'TEST Instruments';
      const baseTitle = `M23 public ${tag}`,
        newTitle = `M23 reviewed ${tag}`,
        rejectTitle = `M23 rejected ${tag}`,
        privateName = `M23 supplier confidential ${tag}`;
      const categoryId = str(
        (
          await editor.write(
            'POST',
            `${catalog}/categories`,
            { slug, name: `M23 catalog ${tag}` },
            201,
          )
        ).id,
      );
      const brandId = str(
        (
          await editor.write(
            'POST',
            `${catalog}/brands`,
            { slug, name: brandName },
            201,
          )
        ).id,
      );
      async function product(modification: string) {
        return editor.write(
          'POST',
          `${catalog}/products`,
          {
            slug: modification === 'A' ? slug : slug + '-b',
            categoryId,
            brandId,
            displayName: modification === 'A' ? baseTitle : `M23 near ${tag}`,
            manufacturerName: brandName,
            originalPartNumber: sku,
            modification,
          },
          201,
        );
      }
      const a = await product('A'),
        near = await product('B');
      const productId = str(a.id),
        productPath = `${catalog}/products/${productId}`;
      const beforePublic = await fetch(
        `${api}/v1/public/catalog/products/${slug}`,
      );
      expect(beforePublic.status).toBe(404);
      async function publish() {
        const before = await editor.get(productPath);
        await editor.write(
          'POST',
          productPath + '/submit',
          { expectedVersion: before.version },
          200,
        );
        const pending = await editor.get(productPath);
        const revision = str(pending.pendingRevisionId);
        await editor.write(
          'POST',
          productPath + '/review',
          {
            decision: 'PUBLISH',
            expectedVersion: pending.version,
            revisionId: revision,
          },
          200,
        );
        expect((await editor.get(productPath)).publishedRevisionId).toBe(
          revision,
        );
        return revision;
      }
      const published = await publish();
      const supplierId = str(
        (
          await staff.write(
            'POST',
            '/v1/staff/suppliers',
            { legalName: privateName, internalNotes: `M23 buyer-only ${tag}` },
            201,
          )
        ).id,
      );
      const forbidden = [
        privateName,
        `M23 buyer-only ${tag}`,
        rejectTitle,
        `${slug}-b`,
        'mock.invalid',
        'TEST-0001',
        'TEST: tax unspecified',
        'TEST: source-reported availability',
      ];
      function checkSafe(x: unknown) {
        const s = JSON.stringify(x);
        for (const token of forbidden) expect(s).not.toContain(token);
        expect(s).not.toMatch(
          /"(?:purchaseCost|sourceUrl|supplierId|storageKey|currentDraftRevisionId|rawSnapshot|sourceHash|revisionId|supplierPartNumber|sourceVatText|expiresAt|catalogProductId)"\s*:/,
        );
      }
      async function publicState(title: string) {
        const detail = await fetch(`${api}/v1/public/catalog/products/${slug}`);
        const list = await fetch(
          `${api}/v1/public/catalog/products?categorySlug=${slug}`,
        );
        expect([detail.status, list.status]).toEqual([200, 200]);
        const d = obj((await detail.json()).data);
        const items = (await list.json()).data as Obj[];
        expect(items).toHaveLength(1);
        const card = items[0]!;
        const publicKeys = [
          'slug',
          'displayName',
          'brand',
          'manufacturerName',
          'originalPartNumber',
          'modification',
          'category',
          'priceDisplay',
        ];
        expect(Object.keys(card).sort()).toEqual([...publicKeys].sort());
        expect(Object.keys(d).sort()).toEqual(
          [
            ...publicKeys,
            'summary',
            'description',
            'attributes',
            'relations',
          ].sort(),
        );
        const docs = await fetch(
          `${api}/v2/public/catalog/products/${slug}/documents`,
        );
        expect(docs.status).toBe(200);
        expect((await docs.json()).data).toEqual([]);

        for (const value of [d, card]) {
          expect(value).toMatchObject({
            slug,
            displayName: title,
            originalPartNumber: sku,
            modification: 'A',
          });
          expect(value.priceDisplay).toEqual(fallback);
          checkSafe(value);
        }
        return { detail: d, card };
      }
      const publishedView = await publicState(baseTitle);
      const rows = (display: string) => [
        ['Name', 'Manufacturer', 'SKU', 'Modification'],
        [display, brandName, sku, 'A'],
        [`M23 rejected sibling ${tag}`, brandName, `M23-R-${tag}`, 'A'],
        [`M23 undecided ${tag}`, brandName, `M23-P-${tag}`, 'B'],
      ];
      const importArgs = {
        db,
        editor,
        root,
        tag,
        brandId,
        categoryId,
        productId,
      };
      const csv = await importCatalogRows({
        ...importArgs,
        format: 'CSV',
        rows: rows(rejectTitle),
      });
      expect(await publicState(baseTitle)).toEqual(publishedView);
      const preImport = await db.catalogProduct.findUniqueOrThrow({
        where: { id: productId },
      });
      await editor.write(
        'POST',
        `${csv.path}/rows/${csv.staged[1]!.id}/decision`,
        {
          action: 'REJECT',
          expectedRowVersion: csv.staged[1]!.version,
          reasonCode: 'SOURCE_INCOMPLETE',
        },
        200,
      );
      expect(
        await db.catalogProduct.findUniqueOrThrow({ where: { id: productId } }),
      ).toEqual(preImport);
      expect(await publicState(baseTitle)).toEqual(publishedView);
      const xlsx = await importCatalogRows({
        ...importArgs,
        format: 'XLSX',
        rows: rows(newTitle),
      });
      const target = xlsx.staged[1]!,
        sibling = xlsx.staged[2]!,
        pending = xlsx.staged[3]!;
      await editor.write(
        'POST',
        `${xlsx.path}/rows/${sibling.id}/decision`,
        {
          action: 'REJECT',
          expectedRowVersion: sibling.version,
          reasonCode: 'DUPLICATE_REVIEWED',
        },
        200,
      );
      await editor.write(
        'POST',
        `${xlsx.path}/rows/${target.id}/decision`,
        {
          action: 'ACCEPT_REVISION',
          expectedRowVersion: target.version,
          expectedProductVersion: target.expectedProductVersion,
          expectedCurrentRevisionId: target.expectedCurrentRevisionId,
        },
        200,
      );
      const draft = await editor.get(productPath);
      const draftId = str(draft.currentDraftRevisionId);
      expect(draftId).not.toBe(published);
      expect(draft.publishedRevisionId).toBe(published);
      const catalogAccepted = await db.catalogImportDecision.findFirstOrThrow({
        where: { rowId: target.id, action: 'ACCEPT_REVISION' },
      });
      expect(catalogAccepted.resultRevisionId).toBe(draftId);
      expect(catalogAccepted.targetProductId).toBe(productId);
      expect(
        await db.catalogImportDecision.count({ where: { rowId: pending.id } }),
      ).toBe(0);
      forbidden.push(
        csv.storageKey,
        xlsx.storageKey,
        csv.sourceHash,
        xlsx.sourceHash,
      );
      expect(await publicState(baseTitle)).toEqual(publishedView);
      const source = await staff.write(
        'POST',
        `${ingestion}/sources`,
        {
          supplierId,
          adapterVersion: 'fixture-json/1',
          fixtureKey: 'offers-v1',
          maxRows: 100,
          maxAttempts: 1,
          timeoutMs: 10000,
        },
        201,
      );
      const sourceId = str(source.id);
      await readOnly.session.write(
        'POST',
        `${ingestion}/runs`,
        { sourceId, expectedSourceVersion: source.version },
        403,
      );
      expect(await db.ingestionRun.count({ where: { sourceId } })).toBe(0);
      const requested = await staff.write(
        'POST',
        `${ingestion}/runs`,
        { sourceId, expectedSourceVersion: source.version },
        201,
      );
      const runId = str(requested.id);
      let expectedSourceHash = '';
      await withThreeRowExtractor(root, async (url, hash) => {
        expectedSourceHash = hash;
        const originalUrl = process.env.SUPPLIER_INGESTION_URL!;
        process.env.SUPPLIER_INGESTION_URL = url;
        try {
          await expect
            .poll(
              async () => {
                await worker.tick();
                return (
                  await db.ingestionRun.findUniqueOrThrow({
                    where: { id: runId },
                  })
                ).state;
              },
              { timeout: 20000 },
            )
            .toBe('COMPLETE');
        } finally {
          process.env.SUPPLIER_INGESTION_URL = originalUrl;
        }
      });
      const run = await db.ingestionRun.findUniqueOrThrow({
        where: { id: runId },
        include: { rows: { orderBy: { rowNumber: 'asc' } } },
      });
      expect(run).toMatchObject({
        actorId: buyer.id,
        sourceId,
        candidateCount: 3,
        errorCount: 0,
        processed: 3,
      });
      expect(run.rows.map((r) => r.reviewState)).toEqual([
        'PENDING',
        'PENDING',
        'PENDING',
      ]);
      expect(digest(Buffer.from(run.rawSnapshot!))).toBe(run.sourceHash);
      expect(run.sourceHash).toBe(expectedSourceHash);
      const undecided = run.rows[2]!;
      const first = run.rows[0]!,
        second = run.rows[1]!;
      expect(first.normalized).toMatchObject({
        original_part_number: sku,
        modification: 'A',
        purchase_cost: '1250',
      });
      expect(await db.supplierOffer.count({ where: { supplierId } })).toBe(0);
      expect(await publicState(baseTitle)).toEqual(publishedView);
      await withM23Browsers(
        api,
        staff.sessionCookies(),
        async (page, review) => {
          const publicMutations: string[] = [];
          page.on('request', (r) => {
            if (
              r.method() === 'POST' &&
              new URL(r.url()).pathname.startsWith('/v1/public/inquir')
            )
              publicMutations.push(new URL(r.url()).pathname);
          });
          const guest = (title: string) =>
            visitGuestProduct(
              page,
              { slug, sku, baseTitle, newTitle, checkSafe },
              title,
            );
          await guest(baseTitle); // warm the actual guest pages before measuring TTL
          // Pre-warm the real staff view as well: time spent compiling a Next
          // route must not be part of the freshness interval under test.
          const post = await openNamedReview(review, runId, first.id);
          // A text projection from the actual database clock avoids a driver's
          // Date/time-zone conversion being used as its own test oracle.
          const expiresAt = (
            await db.$queryRaw<
              { utc: string }[]
            >`SELECT to_char((clock_timestamp() + interval '36 seconds') AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS utc`
          )[0]!.utc;
          const offer = await staff.write(
            'POST',
            offers,
            {
              supplierId,
              brandId,
              manufacturerName: brandName,
              originalPartNumber: sku,
              modification: 'A',
              modificationEvidence: 'SPECIFIED',
              supplierPartNumber: 'TEST-0001',
              sourceBrandText: brandName,
              offerName: privateName,
              purchaseCost: '9731.49',
              currency: 'RUB',
              availabilityText: 'TEST manual availability',
              sourceObservedAt: '2025-11-07T00:00:00.000Z',
              expiresAt,
              sourceUrl: 'https://mock.invalid/offers/manual',
            },
            201,
          );
          const offerId = str(offer.id),
            oldRevision = str(offer.revisionId);
          const offerPath = offers + '/' + offerId;
          const before = await db.supplierOfferRevision.findUniqueOrThrow({
            where: { id: oldRevision },
          });
          expect(before.purchaseCost?.toString()).toBe('9731.49');
          await review.getByLabel('ID существующего предложения').fill(offerId);
          const compare = review.getByRole('button', {
            name: 'Сравнить с предложением',
            exact: true,
          });
          await compare.click();
          const comparison = review.getByRole('region', {
            name: 'Сравнение редакций',
          });
          await comparison.locator('table').waitFor();
          expect(await comparison.innerText()).toContain('1250');
          await review
            .getByLabel('Причина решения')
            .fill('TEST individual source review');
          const approved = await post(
            `${ingestion}/rows/${first.id}/decision`,
            () =>
              review
                .getByRole('button', {
                  name: 'Одобрить строку (ACCEPT)',
                  exact: true,
                })
                .click(),
          );
          await review
            .getByText(
              'Строка одобрена. Применение выполняется отдельным действием.',
              { exact: true },
            )
            .waitFor();
          expect(
            (
              await db.ingestionRow.findUniqueOrThrow({
                where: { id: second.id },
              })
            ).reviewState,
          ).toBe('PENDING');
          expect(
            (
              await db.supplierOffer.findUniqueOrThrow({
                where: { id: offerId },
              })
            ).currentRevisionId,
          ).toBe(oldRevision);
          expect(
            await db.ingestionApplication.count({ where: { runId } }),
          ).toBe(0);
          const preview = await staff.get(
            `${ingestion}/rows/${first.id}/preview?offerId=${offerId}`,
          );
          expect(preview.eligible).toBe(true);
          expect(await publicState(baseTitle)).toEqual(publishedView);
          await compare.click();
          await review
            .getByRole('button', {
              name: 'Применить одобренную строку',
              exact: true,
            })
            .click();
          const applied = await post(
            `${ingestion}/rows/${first.id}/apply`,
            () =>
              review
                .getByRole('button', { name: 'Подтвердить APPLY', exact: true })
                .click(),
          );
          const revisionId = str(applied.revisionId);
          await review
            .getByText(
              'Изменения применены. Создана новая редакция предложения.',
              { exact: true },
            )
            .waitFor();
          await review.getByTestId('row-' + second.id).click();
          const siblingReview = review.getByRole('region', {
            name: 'Проверка строки 2',
            exact: true,
          });
          await siblingReview
            .getByLabel('Причина решения')
            .fill('TEST individual source rejection');
          await post(`${ingestion}/rows/${second.id}/decision`, () =>
            siblingReview
              .getByRole('button', {
                name: 'Отклонить строку (REJECT)',
                exact: true,
              })
              .click(),
          );
          await review
            .getByText('Строка отклонена.', { exact: true })
            .waitFor();
          const finalRows = await db.ingestionRow.findMany({
            where: { runId },
            orderBy: { rowNumber: 'asc' },
          });
          await expect(
            db.auditEvent.count({
              where: {
                entityId: runId,
                action: 'ingestion.run.requested',
                actorUserId: buyer.id,
                outcome: 'SUCCESS',
              },
            }),
          ).resolves.toBe(1);
          const decisions = await db.ingestionDecision.findMany({
            where: { rowId: { in: run.rows.map((r) => r.id) } },
            select: { rowId: true, decision: true, actorId: true, id: true },
          });
          expect(decisions).toHaveLength(2);
          expect(decisions).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                id: approved.id,
                rowId: first.id,
                decision: 'ACCEPT',
                actorId: buyer.id,
              }),
              expect.objectContaining({
                rowId: second.id,
                decision: 'REJECT',
                actorId: buyer.id,
              }),
            ]),
          );
          expect(
            await db.auditEvent.count({
              where: {
                entityId: { in: decisions.map((d) => d.id) },
                action: 'ingestion.row.decided',
                actorUserId: buyer.id,
                outcome: 'SUCCESS',
              },
            }),
          ).toBe(2);
          expect(finalRows.map((r) => r.reviewState)).toEqual([
            'ACCEPTED',
            'REJECTED',
            'PENDING',
          ]);
          expect(
            await db.ingestionDecision.count({
              where: { rowId: undecided.id },
            }),
          ).toBe(0);
          expect(
            await db.ingestionApplication.count({
              where: { rowId: undecided.id },
            }),
          ).toBe(0);

          expect(
            await db.ingestionApplication.count({ where: { runId } }),
          ).toBe(1);
          expect(
            await db.ingestionApplication.count({
              where: { rowId: second.id },
            }),
          ).toBe(0);
          const link = await db.ingestionApplication.findUniqueOrThrow({
            where: { rowId: first.id },
          });
          expect(link).toMatchObject({
            actorId: buyer.id,
            sourceId,
            runId,
            offerId,
            revisionId,
            baseRevisionId: oldRevision,
            decisionId: approved.id,
          });
          const facts = await db.supplierOfferRevision.findUniqueOrThrow({
            where: { id: revisionId },
          });
          expect(facts.purchaseCost?.toString()).toBe('1250');
          expect(facts.currency).toBe('RUB');
          expect(facts.expiresAt).toEqual(before.expiresAt);
          const instant = (
            await db.$queryRaw<
              { observed: string; due: string }[]
            >`SELECT to_char(source_observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed,to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS due FROM supplier_offer_revision WHERE id=${revisionId}::uuid`
          )[0]!;
          expect(instant).toEqual({
            observed: '2026-11-07T00:00:00.000000Z',
            due: expiresAt,
          });
          const current = await staff.get(offerPath);
          expect(obj(current.currentRevision)).toMatchObject({
            sourceObservedAt: '2026-11-07T00:00:00.000Z',
            purchaseCost: '1250',
            currency: 'RUB',
          });
          expect(current.freshness).toBe('CURRENT');
          expect(current.currentMatchProposalId).toBeNull();
          expect(
            await db.productMatchProposal.count({ where: { offerId } }),
          ).toBe(0);
          const candidates = await staff.get(offerPath + '/match-candidates');
          expect(candidates.identityComplete).toBe(true);
          expect(
            (candidates.candidates as Obj[]).map((c) => c.productId),
          ).toEqual([productId]);
          expect(productId).not.toBe(near.id);
          const proposal = await staff.write(
            'POST',
            offerPath + '/match-proposals',
            {
              productId,
              expectedOfferVersion: current.version,
              expectedProductVersion: draft.version,
            },
            201,
          );
          expect(proposal.state).toBe('PENDING');
          expect(
            (await staff.get(offerPath)).currentMatchProposalId,
          ).toBeNull();
          await staff.write(
            'POST',
            `/v1/staff/supplier-match-proposals/${proposal.id}/decision`,
            {
              decision: 'APPROVE',
              expectedVersion: proposal.version,
              expectedOfferVersion: current.version,
              expectedProductVersion: draft.version,
              expectedCurrentMatchProposalId: null,
              reasonCode: 'IDENTITY_CONFIRMED',
            },
            200,
          );
          expect(await staff.get(offerPath)).toMatchObject({
            catalogProductId: productId,
            currentMatchProposalId: proposal.id,
            matchStatus: 'CURRENT',
            freshness: 'CURRENT',
          });
          expect(await publicState(baseTitle)).toEqual(publishedView);
          await guest(baseTitle);
          // Do not change clocks, use fake timers, update SQL timestamps, or delete stale cost.
          await expect
            .poll(async () => (await staff.get(offerPath)).freshness, {
              timeout: 40_000,
              interval: 250,
            })
            .toBe('STALE');
          const stale = await staff.get(offerPath);
          expect(stale).toMatchObject({
            catalogProductId: productId,
            currentMatchProposalId: proposal.id,
            matchStatus: 'CURRENT',
            freshness: 'STALE',
          });
          expect(
            await db.supplierOfferRevision.findUniqueOrThrow({
              where: { id: revisionId },
            }),
          ).toEqual(facts);
          expect(
            await db.supplierOfferRevision.findUniqueOrThrow({
              where: { id: oldRevision },
            }),
          ).toEqual(before);
          expect(
            await db.supplierOfferRevision.count({ where: { offerId } }),
          ).toBe(2);
          expect(await publicState(baseTitle)).toEqual(publishedView);
          await guest(baseTitle);
          expect((await editor.get(productPath)).publishedRevisionId).toBe(
            published,
          );
          const finalPublished = await publish();
          expect(finalPublished).toBe(draftId);
          await publicState(newTitle);
          await guest(newTitle);
          await page.locator('a[href^="/request-quote?"]').first().click();
          await page.waitForURL((u) => u.pathname === '/request-quote');
          await page
            .getByLabel('Контекст перехода')
            .getByText(`${sku} — ${newTitle}`, { exact: true })
            .waitFor();
          expect(publicMutations).toEqual([]);
          expect(
            (await fetch(`${api}/v1/public/catalog/products/${slug}-b`)).status,
          ).toBe(404);
          expect(await csv.originalAtRest()).toEqual(csv.bytes);
          expect(await xlsx.originalAtRest()).toEqual(xlsx.bytes);
          expect(await db.ingestionRun.count({ where: { sourceId } })).toBe(1);
          expect(
            (await db.ingestionRun.findUniqueOrThrow({ where: { id: runId } }))
              .rawSnapshot,
          ).toEqual(run.rawSnapshot);
          console.log(
            'M23_CROSS_RUNTIME_PASS ' +
              JSON.stringify({
                checkoutSha: execFileSync(
                  'git',
                  ['rev-parse', '--verify', 'HEAD'],
                  { encoding: 'utf8', env: m23CleanDirectEnv() },
                ).trim(),
                node: process.version,
                browser: page.context().browser()?.version(),
                productId,
                slug,
                sku,
                published,
                finalPublished,
                sourceId,
                runId,
                sourceHash: run.sourceHash,
                acceptedRow: first.id,
                rejectedRow: second.id,
                pendingRow: undecided.id,
                sourceCorpus: 'ISOLATED_THREE_ROW_INPUT',
                offerId,
                oldRevision,
                revisionId,
                purchaseCostBefore: before.purchaseCost?.toString(),
                purchaseCostAfterExpiry: facts.purchaseCost?.toString(),
                currency: facts.currency,
                sourceObservedUtc: instant.observed,
                proposalId: proposal.id,
                catalogCsv: csv.id,
                catalogXlsx: xlsx.id,
                catalogPendingRow: pending.id,
                expiresAt,
                staffFreshness: ['CURRENT', 'STALE'],
                publicPriceBeforeAndAfter: 'ON_REQUEST',
                publicNumericTransition: 'BLOCKED_OD-004A-08',
                publicRfq: 'PUBLIC_HINT_OPENED_NO_SUBMISSION',
                standOwnership: 'OWNER+RUNTIME_DB_AND_SINGLE_USE_REDIS',
                publicDocuments: 'NO_PUBLISHED_PASSPORT',
                browserActions: [
                  'preview',
                  'accept',
                  'apply',
                  'reject',
                  'guest-list',
                  'guest-detail',
                ],
                sourceRunCount: 1,
              }),
          );
        },
      );
    } finally {
      try {
        await app?.close();
      } finally {
        await db.$disconnect();
        if (oldRoot === undefined) delete process.env.FILE_STORAGE_ROOT;
        else process.env.FILE_STORAGE_ROOT = oldRoot;
        if (oldUrl === undefined) delete process.env.INGESTION_INTERNAL_URL;
        else process.env.INGESTION_INTERNAL_URL = oldUrl;
        await rm(root, { recursive: true, force: true });
      }
    }
  },
  180_000,
);
