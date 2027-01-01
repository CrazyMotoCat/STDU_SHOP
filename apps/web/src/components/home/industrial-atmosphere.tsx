import { useId } from 'react';
import styles from './industrial-atmosphere.module.css';

type AtmosphereVariant = 'section' | 'closing';

// The same folded edge is used by the face, its laminations and the rim light.
const rim = 'M-24 336 145 367 434 203 518 218 772 74 952 105';
const top = `${rim}l-62-38-180-31-254 144-84-15-289 164-169-31Z`;
const side = `${rim}v82l-180-31-254 144-84-15-289 164-169-31Z`;
const fins = [6, 14, 23, 33, 44, 56, 69, 82];
const registerMarks = 'M0 22v-8m8 8v-4m8 4v-4m8 4v-4m8 4v-8';

/** Mount inside a positioned, isolated section; this is decoration, not a diagram. */
export function IndustrialAtmosphere({
  variant = 'section',
}: {
  variant?: AtmosphereVariant;
}) {
  const instance = useId();
  const surface = `rail-surface-${instance}`;
  const edge = `rail-edge-${instance}`;
  const reflection = `rail-reflection-${instance}`;
  const cutaway = `rail-cutaway-${instance}`;

  return (
    <div
      aria-hidden="true"
      className={`${styles.atmosphere} ${variant === 'closing' ? styles.closing : styles.section}`}
      data-atmosphere={variant}
    >
      <svg
        className={styles.rail}
        viewBox="0 0 920 500"
        fill="none"
        focusable="false"
      >
        <defs>
          <linearGradient id={surface} x1="0%" y1="100%" x2="95%" y2="0%">
            <stop stopColor="#162c38" />
            <stop offset=".34" stopColor="#37535e" />
            <stop offset=".54" stopColor="#203943" />
            <stop offset=".78" stopColor="#46636b" />
            <stop offset="1" stopColor="#1c343e" />
          </linearGradient>
          <linearGradient id={edge} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop stopColor="#4a656d" />
            <stop offset=".34" stopColor="#85a6a7" />
            <stop offset=".55" stopColor="#405c65" />
            <stop offset=".79" stopColor="#9ebab9" />
            <stop offset="1" stopColor="#47616a" />
          </linearGradient>
          <linearGradient id={reflection} x1="0%" y1="0%" x2="95%" y2="20%">
            <stop stopColor="#46d3c4" stopOpacity="0" />
            <stop offset=".23" stopColor="#477a84" stopOpacity=".17" />
            <stop offset=".44" stopColor="#68b5bb" stopOpacity=".58" />
            <stop offset=".51" stopColor="#9abcbd" stopOpacity=".76" />
            <stop offset=".59" stopColor="#5a9c9e" stopOpacity=".4" />
            <stop offset=".8" stopColor="#496b76" stopOpacity=".18" />
            <stop offset="1" stopColor="#46d3c4" stopOpacity="0" />
          </linearGradient>
          <clipPath id={cutaway}>
            <path d={top} />
            <path d={side} />
          </clipPath>
        </defs>

        {/* Outside the metal, sparse construction lines pick up the same folds. */}
        <g className={styles.projection}>
          <path d="m138 389 21 13 282-160 83 15 256-145 148 25M309 166l79-45 87 15L706 5m66 39V13m0 194v35m-254 92v26m-86-44v23" />
          <path
            d="m98 442 39 7 125-71m378-226 86-49m90-36 104 18"
            strokeDasharray="2 7"
          />
          <path d="m762 19 13 8m-14-2 14-7m-264 329 14 8m-14-1 14-8" />
        </g>

        {/* A cutaway: brushed top, dark core, discrete stacked steel edges. */}
        <g className={styles.material}>
          <path d={side} fill="#111f2a" />
          <path
            d="m145 367 289-164v82L145 449Zm373-149L772 74v82L518 300Z"
            fill="#223742"
          />
          <path
            d={top}
            fill={`url(#${surface})`}
            stroke="#5b7680"
            strokeWidth=".8"
          />
        </g>
        {/* A broad reflection traverses the actual folded profile, never the copy area as an unbounded overlay. */}
        <g clipPath={`url(#${cutaway})`}>
          <rect
            className={styles.sweep}
            x="-310"
            y="0"
            width="270"
            height="500"
            fill={`url(#${reflection})`}
          />
        </g>
        <path
          d={rim}
          transform="translate(-49 -30)"
          stroke="#6b9094"
          strokeOpacity=".53"
        />
        <path
          d={rim}
          transform="translate(-42 -26)"
          stroke="#112c39"
          strokeWidth="2"
        />
        <path
          d={rim}
          transform="translate(-11 -7)"
          stroke="#71878c"
          strokeOpacity=".44"
        />
        <g stroke={`url(#${edge})`} strokeWidth=".9" opacity=".69">
          {fins.map((depth) => (
            <path key={depth} d={rim} transform={`translate(0 ${depth})`} />
          ))}
        </g>
        <path d={rim} stroke="#b3c9c8" strokeWidth="1.5" />
        <path
          d="m160 359 118-67m72-40 68-39m173-36 124-70"
          stroke="#46d3c4"
          strokeWidth="2"
        />
        <path
          d="m435 206 20 3.5m54 9.5 10 2"
          stroke="#c5955f"
          strokeWidth="2"
        />

        {/* A slotted retaining shoe and two countersunk mountings on the face. */}
        <g
          className={styles.fitting}
          transform="matrix(.92 -.522 .84 .5 523 144)"
        >
          <path
            d="M-5-3h117l5 5v38l-5 5H-5l-4-4V1Z"
            fill="#172b35"
            stroke="#8ba1a4"
          />
          <path d="M1 3h104l4 4v26l-4 4H1Z" fill="#304853" stroke="#607e85" />
          <path
            d="M11 9v22m10-22v22m10-22v22m10-22v22m10-22v22m10-22v22m10-22v22m10-22v22m10-22v22"
            stroke="#152932"
            strokeWidth="4"
          />
        </g>
        <g stroke="#99b3b3" fill="#1a303a" strokeWidth="1.1">
          <g transform="matrix(1 -.568 .84 .5 342 208)">
            <circle r="6.8" />
            <circle r="3.3" />
            <path d="m-2.2 1.4 4.4-2.8" />
          </g>
          <g transform="matrix(1 -.568 .84 .5 694 75)">
            <circle r="6.8" />
            <circle r="3.3" />
            <path d="m-2.2 1.4 4.4-2.8" />
          </g>
        </g>
        <g
          transform="matrix(.92 -.522 .84 .5 195 289)"
          stroke="#99adae"
          strokeWidth="1.5"
        >
          <path d={registerMarks} />
          <path d={registerMarks} transform="translate(40)" />
        </g>

        {/* A luminous pilot follows the fold itself, in a different phase to the reflection. */}
        <path
          className={styles.signal}
          d={rim}
          pathLength="1000"
          strokeLinecap="round"
        />
        <g className={styles.flecks} strokeLinecap="round">
          <path d="M271 129h.6m91-44h.5m86 28h.7m112-58h.8M677 321h1m83-39h.7m85-61h.6" />
          <path d="M447 58h1m292 253h1" stroke="#dbac79" />
        </g>
      </svg>

      <svg
        className={styles.datum}
        viewBox="0 0 400 94"
        fill="none"
        focusable="false"
      >
        <path
          d="M-9 24h110l32 23h104l35 25h92m-373-42h107l32 23h44"
          stroke="#57727c"
        />
        <path d="M194 47h43l17 12" stroke="#65a9aa" />
        <path
          className={styles.datumSignal}
          d="M-9 24h110l32 23h104l35 25h92"
          pathLength="1000"
          strokeLinecap="round"
        />
        <path
          d="M43 18v12m4-8v4m4-4v4m4-4v4m4-8v12M354 66v13m-5-6h10"
          stroke="#849ba2"
        />
        <circle cx="238" cy="47" r="2" fill="#c29562" />
      </svg>
    </div>
  );
}
