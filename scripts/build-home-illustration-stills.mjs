import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const folder = new URL(
  '../apps/web/public/images/engineering/illustrations/',
  import.meta.url,
);
const scenes = ['equipment', 'panel', 'engineering'];
const override =
  '<style>*,*::before,*::after{animation:none!important;transition:none!important}</style>';

export function makeStill(svg) {
  if (!svg.includes('</svg>') || /<(?:animate\w*|script)\b/i.test(svg))
    throw new Error('Expected a CSS-animated, script-free SVG scene.');
  return svg.replace('</svg>', override + '\n</svg>');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const check = process.argv.includes('--check');
  for (const scene of scenes) {
    const source = readFileSync(new URL(scene + '.svg', folder), 'utf8');
    const still = makeStill(source);
    const target = new URL(scene + '-still.svg', folder);
    if (check) {
      if (readFileSync(target, 'utf8') !== still)
        throw new Error(
          scene + ': regenerate still SVG with the build script.',
        );
    } else writeFileSync(target, still);
  }
  console.log(
    check
      ? 'Home illustration stills verified.'
      : 'Home illustration stills generated.',
  );
}
