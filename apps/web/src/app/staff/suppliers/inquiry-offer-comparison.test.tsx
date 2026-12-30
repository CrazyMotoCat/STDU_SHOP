import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { InquiryOfferComparison } from './inquiry-offer-comparison';
import { ComparisonResults, type ComparisonPage } from './offer-comparison';

// FAST CI runs Vitest before a browser is installed. Exercise the real
// component callbacks/effect cleanup with a minimal deterministic hook driver;
// the actual Chromium/Nest UI workflow is covered separately in FULL.
type Props = Record<string, unknown>;
type Element = ReactElement<Props>;
type Dependencies = readonly unknown[];
type Effect = () => void | (() => void);
function same(a: Dependencies, b: Dependencies) {
  return a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
}
class Frame {
  private cursor = 0;
  private values: unknown[] = [];
  private effects = new Map<
    number,
    { deps: Dependencies; cleanup?: () => void }
  >();
  private pending: (() => void)[] = [];

  render(component: () => ReactNode) {
    this.cursor = 0;
    frames.push(this);
    try {
      return component();
    } finally {
      frames.pop();
      const effects = this.pending.splice(0);
      for (const effect of effects) effect();
    }
  }

  state<T>(initial: T) {
    const index = this.cursor++;
    if (!(index in this.values))
      this.values[index] = typeof initial === 'function' ? initial() : initial;
    return [
      this.values[index] as T,
      (next: T | ((existing: T) => T)) => {
        this.values[index] =
          typeof next === 'function'
            ? (next as (existing: T) => T)(this.values[index] as T)
            : next;
      },
    ] as const;
  }

  ref<T>(initial: T) {
    const index = this.cursor++;
    if (!(index in this.values)) this.values[index] = { current: initial };
    return this.values[index] as { current: T };
  }

  callback<T>(fn: T, deps: Dependencies) {
    const index = this.cursor++;
    const old = this.values[index] as { fn: T; deps: Dependencies } | undefined;
    if (old && same(old.deps, deps)) return old.fn;
    this.values[index] = { fn, deps };
    return fn;
  }

  effect(fn: Effect, deps: Dependencies) {
    const index = this.cursor++;
    const old = this.effects.get(index);
    if (old && same(old.deps, deps)) return;
    this.pending.push(() => {
      old?.cleanup?.();
      const cleanup = fn();
      this.effects.set(index, {
        deps,
        cleanup: typeof cleanup === 'function' ? cleanup : undefined,
      });
    });
  }

  unmount() {
    for (const effect of this.effects.values()) effect.cleanup?.();
    this.effects.clear();
  }
}
const frames: Frame[] = [];
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: <T,>(initial: T) => frames.at(-1)!.state(initial),
    useRef: <T,>(initial: T) => frames.at(-1)!.ref(initial),
    useCallback: <T,>(fn: T, deps: Dependencies) =>
      frames.at(-1)!.callback(fn, deps),
    useEffect: (fn: Effect, deps: Dependencies) =>
      frames.at(-1)!.effect(fn, deps),
  };
});

function find(
  node: ReactNode,
  predicate: (element: Element) => boolean,
): Element | undefined {
  if (Array.isArray(node)) {
    for (const child of node) {
      const match = find(child, predicate);
      if (match) return match;
    }
  } else if (isValidElement<Props>(node)) {
    if (predicate(node)) return node;
    return find(node.props.children as ReactNode, predicate);
  }
  return undefined;
}
function byLabel(node: ReactNode, label: string) {
  const element = find(node, (el) => el.props['aria-labelledby'] === label);
  if (!element) throw new Error('Missing label ' + label);
  return element;
}
function change(node: ReactNode, label: string, value: string) {
  const fn = byLabel(node, label).props.onChange as (event: {
    target: { value: string };
  }) => void;
  fn({ target: { value } });
}
function click(node: ReactNode, text: string) {
  const element = find(
    node,
    (el) => el.type === 'button' && el.props.children === text,
  );
  if (!element) throw new Error('Missing button ' + text);
  (element.props.onClick as () => void)();
}
function elementChild(node: ReactNode) {
  const element = find(node, (el) => typeof el.type === 'function');
  if (!element) throw new Error('Missing nested component');
  return element;
}
function draw(frame: Frame, element: Element) {
  return frame.render(() =>
    (element.type as (props: Props) => ReactNode)(element.props),
  );
}
function settle() {
  return new Promise<void>((resolve) => setImmediate(resolve));
}
function deferredFailure() {
  let reject!: (error: Error) => void;
  const promise = new Promise<never>((_resolve, fail) => {
    reject = fail;
  });
  return { promise, reject: () => reject(new Error('Temporary read failure')) };
}

const inquiry = {
  id: '13f3c647-cebc-46b8-85f6-c9e2d0b72f97',
  publicReference: 'TEST-4071',
  kind: 'EQUIPMENT',
};
const detail = {
  data: {
    ...inquiry,
    equipmentLines: ['A', 'B'].map((suffix) => ({
      rawTitle: 'Испытательный выключатель',
      originalSku: 'TEST-' + suffix,
      quantity: '2,50',
      unit: 'шт',
    })),
  },
};
const page: ComparisonPage = { rows: [], nextCursor: null };

async function setup() {
  let nextFailure: ReturnType<typeof deferredFailure> | undefined;
  const read = vi.fn(async (path: string) => {
    if (path.includes('?'))
      return { data: [inquiry], meta: { nextCursor: null } };
    expect(path).toBe('/v1/staff/inquiries/' + inquiry.id);
    if (nextFailure) {
      const pending = nextFailure.promise;
      nextFailure = undefined;
      return pending;
    }
    return detail;
  });
  const readOffers = vi.fn(async () => page);
  const root = new Frame();
  const renderRoot = () =>
    root.render(() => InquiryOfferComparison({ read, readOffers }));
  renderRoot();
  await settle();
  change(renderRoot(), 'src07-inquiry-label', inquiry.id);
  const sourceElement = elementChild(renderRoot());
  const source = new Frame();
  const renderSource = () => draw(source, sourceElement);
  renderSource();
  await settle();

  function open(position: string) {
    change(renderSource(), 'src07-line-label', position);
    click(renderSource(), 'Сравнить предложения без связи');
    return elementChild(renderSource());
  }
  function delayNextRead() {
    const pending = deferredFailure();
    nextFailure = pending;
    return pending;
  }
  function mountResults(scoped: Frame, element: Element) {
    const result = elementChild(draw(scoped, element));
    expect(result.type).toBe(ComparisonResults);
    const frame = new Frame();
    draw(frame, result);
    return { frame, result };
  }
  function expectOpen(position: string) {
    const tree = renderSource();
    expect(byLabel(tree, 'src07-line-label').props.value).toBe(
      Number(position),
    );
    expect(elementChild(tree).props.position).toBe(Number(position));
  }
  return {
    open,
    renderSource,
    delayNextRead,
    mountResults,
    expectOpen,
    readOffers,
  };
}

describe('inquiry comparison late ordinary read result', () => {
  it.each(['2', '1'])(
    'does not hide the newer selection of line %s',
    async (position) => {
      const ui = await setup();
      const first = ui.open('1');
      const pending = ui.delayNextRead();
      const old = ui.mountResults(new Frame(), first);
      old.frame.unmount();

      if (position === '1') ui.open('2');
      const currentSelection = ui.open(position);
      ui.mountResults(new Frame(), currentSelection);
      await settle();
      expect(ui.readOffers).toHaveBeenCalledTimes(1);
      pending.reject();
      await settle();

      ui.expectOpen(position);
    },
  );

  it('ignores a previous comparison request after sorting the same line', async () => {
    const ui = await setup();
    const selection = ui.open('1');
    const scoped = new Frame();
    const pending = ui.delayNextRead();
    const old = ui.mountResults(scoped, selection);
    change(draw(scoped, selection), 'src07-sort-label', 'DESC');
    old.frame.unmount();
    const newer = ui.mountResults(scoped, selection);
    await settle();
    expect(newer.result.props.path).toContain('sortDirection=DESC');
    expect(ui.readOffers).toHaveBeenCalledTimes(1);

    pending.reject();
    await settle();
    ui.expectOpen('1');
  });

  it('still hides the current comparison on a current read failure', async () => {
    const ui = await setup();
    const selection = ui.open('1');
    const pending = ui.delayNextRead();
    ui.mountResults(new Frame(), selection);
    pending.reject();
    await settle();
    expect(
      find(ui.renderSource(), (el) => el.props.role === 'alert'),
    ).toBeDefined();
    expect(ui.readOffers).not.toHaveBeenCalled();
  });
});
