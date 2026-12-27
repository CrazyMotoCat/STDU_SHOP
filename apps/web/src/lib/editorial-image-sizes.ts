// Match the existing hero layouts. The browser uses these hints before CSS loads.
// The two tall, cover-cropped tablet photos also need enough pixels for their height.
const mobileContainer =
  '(max-width: 380px) calc(100vw - 1.5rem), (max-width: 760px) calc(100vw - 2rem)';

export const editorialHeroSizes = {
  home: `${mobileContainer}, max(56vw, 37rem)`,
  panels: `${mobileContainer}, (max-width: 1040px) max(calc(52.5vw - 2.625rem), 22.75rem), min(43rem, calc(52.25vw - 1.65rem))`,
  engineering:
    '(max-width: 380px) calc(100vw - 3rem), (max-width: 760px) calc(100vw - 3.5rem), (max-width: 1040px) max(calc(54vw - 3rem), 33rem), clamp(34rem, calc(54vw - 3rem), 43rem)',
  catalog:
    '(max-width: 560px) calc(100vw - 2rem), (max-width: 760px) calc(100vw - 2.5rem), clamp(17rem, 35.625vw - 1.125rem, 29.25rem)',
} as const;
