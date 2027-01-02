import {
  calculateSyntheticRationalLine,
  type SyntheticCostContribution,
} from '../pricing/synthetic-rational-costing.js';
import type { LabFixture, LabLine, LabSeller } from './types.js';

const currency = { kind: 'SYNTHETIC_KNOWN', code: 'DST' } as const;
const basisPolicyRef = 'lab-basis-v1';
const sections = [
  { id: 'equipment', title: 'Оборудование' },
  { id: 'services', title: 'Инжиниринг' },
  { id: 'delivery', title: 'Доставка' },
];
const sellers: LabSeller[] = [
  {
    id: 'seller-a',
    profileVersion: 'seller-a-v1',
    name: 'Учебное ООО «Контур А»',
    bankDetails: 'Учебные реквизиты A, не для платежей',
    taxLabel: 'Условный компонент 20%',
  },
  {
    id: 'seller-b',
    profileVersion: 'seller-b-v1',
    name: 'Учебное ИП «Контур Б»',
    bankDetails: 'Учебные реквизиты B, не для платежей',
    taxLabel: 'Условный компонент 10%',
  },
];
const sourceLines = [
  {
    id: 'line-1',
    sectionId: 'equipment',
    title: 'Модуль управления',
    quantity: '2',
    unit: 'шт.',
    cost: null,
  },
  {
    id: 'line-2',
    sectionId: 'services',
    title: 'Проектирование',
    quantity: '1',
    unit: 'усл.',
    cost: '40',
  },
  {
    id: 'line-3',
    sectionId: 'delivery',
    title: 'Доставка',
    quantity: '1',
    unit: 'усл.',
    cost: '20',
  },
];

function minor(fixed: string): string {
  if (!/^\d+\.\d{2}$/.test(fixed)) throw new Error('INVALID_LAB_AMOUNT');
  return BigInt(fixed.replace('.', '')).toString();
}

/** Independent fictional calculation snapshots, never a live M4 handoff. */
export function createLabFixture(selected?: {
  sellerId: string;
  selectionId: string;
  contribution: SyntheticCostContribution;
  targetCostMinor: string;
}): LabFixture {
  return {
    kind: 'SYNTHETIC_ONLY',
    inquiryId: 'lab-inquiry-1',
    technicalRevisionId: 'lab-technical-revision-1',
    sections: structuredClone(sections),
    sellers: structuredClone(sellers),
    calculations: sellers.map((seller, index) => {
      const lines: LabLine[] = sourceLines.map((source) => {
        const procurement =
          source.cost === null && selected?.sellerId === seller.id
            ? selected
            : undefined;
        if (source.cost === null && !procurement) {
          return {
            id: source.id,
            sectionId: source.sectionId,
            title: source.title,
            quantity: source.quantity,
            unit: source.unit,
            baseMinor: null,
            taxMinor: null,
            totalMinor: null,
            internalCostMinor: null,
            internalSource: 'private-lab-awaiting-manager-selection',
          };
        }
        const cost: SyntheticCostContribution = procurement?.contribution ?? {
          contributionRef: 'cost-' + source.id,
          economicContributionRef: 'economic-' + source.id,
          kind: 'OTHER_EXPLICIT',
          exactCost: source.cost!,
          currency,
          basisPolicyRef,
        };
        const result = calculateSyntheticRationalLine({
          salesLineRef: source.id,
          saleQuantity: source.quantity,
          saleUnit: source.unit,
          costs: [cost],
          profile: {
            versionRef: seller.profileVersion,
            currency,
            basisPolicyRef,
            scale: 2,
            roundingMode: 'HALF_UP',
            treatment: {
              kind: 'SYNTHETIC_ADDED',
              versionRef: 'lab-tax-' + seller.id,
              rate: index === 0 ? '0.2' : '0.1',
            },
          },
          price: {
            kind: 'MARKUP',
            versionRef: 'lab-markup-' + seller.id,
            fraction: index === 0 ? '0.25' : '0.5',
          },
          discounts: [],
          marginPolicy: { versionRef: 'lab-margin-v1', minimum: '0.1' },
        });
        if (result.margin.state !== 'PASS')
          throw new Error('LAB_MARGIN_BLOCKED');
        return {
          id: source.id,
          sectionId: source.sectionId,
          title: source.title,
          quantity: source.quantity,
          unit: source.unit,
          baseMinor: minor(result.base),
          taxMinor: minor(result.component),
          totalMinor: minor(result.total),
          internalCostMinor:
            procurement?.targetCostMinor ??
            (BigInt(source.cost!) * 100n).toString(),
          internalSource: procurement
            ? 'private-lab-procurement-' + procurement.selectionId
            : 'private-lab-source-' + source.id,
        };
      });
      return {
        id:
          'lab-calculation-' +
          seller.id +
          '-' +
          (selected?.sellerId === seller.id
            ? selected.selectionId
            : 'awaiting-basis'),
        sellerId: seller.id,
        sellerProfileVersion: seller.profileVersion,
        technicalRevisionId: 'lab-technical-revision-1',
        currency: 'DST',
        scale: 2,
        ready: selected?.sellerId === seller.id,
        lines,
      };
    }),
  };
}
