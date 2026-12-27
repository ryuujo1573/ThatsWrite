import { useId } from "react";

// A small, deterministic woodcut. Paths share the same ridgeline so the fine
// contours remain in register when a cover is cropped to a narrow window.
export function Landscape({ scene = 0 }: { scene?: number }) {
  const uid = useId().replaceAll(":", "");
  const ridges = [
    "M-80 353 Q20 253 60 260 T210 230 T348 211 T466 224 T620 129 T823 186",
    "M-90 366 C110 110 206 406 390 278 S596 296 829 116",
    "M-90 390 C26 340 163 233 317 365 S521 213 829 219",
    "M-90 438 C120 269 183 310 365 397 S680 329 829 337",
  ];
  return (
    <svg
      className={"od-landscape od-scene-" + scene}
      viewBox="0 0 720 510"
      aria-hidden="true"
      preserveAspectRatio="xMidYMid slice"
    >
      <defs>
        <pattern id={uid + "texture"} width="12" height="12" patternUnits="userSpaceOnUse">
          <path
            d="M0 0L12 12 M-6 6L6 18 M6 -6L18 6"
            stroke="var(--hill-ink)"
            strokeWidth=".55"
            opacity=".3"
          />
        </pattern>
        {ridges.map((line, i) => (
          <path key={line} id={uid + "rid" + i} d={line} />
        ))}
      </defs>
      <rect width="720" height="510" fill="var(--hill-sky)" />
      <circle cx={503 - scene * 45} cy="163" r="76" fill="var(--hill-sun)" />
      <path
        d="M290 171h423 M335 166h160 M-20 153h208 M107 148h125 M540 204h190"
        stroke="var(--hill-paper)"
        strokeWidth="2"
      />
      {ridges.map((line, i) => (
        <g key={i} transform={"translate(0 " + Math.sin(scene * i) * 36 + ")"}>
          <path d={line + "V600 H-90 Z"} fill={"var(--hill-" + i + ")"} />
          {i === 0 || i === 2 ? (
            <path d={line + "V600 H-90 Z"} fill={"url(#" + uid + "texture)"} />
          ) : (
            Array.from({ length: 26 }, (_, k) => (
              <use
                key={k}
                href={"#" + uid + "rid" + i}
                y={k * 5}
                stroke="var(--hill-paper)"
                fill="none"
                strokeWidth=".85"
                opacity={i === 1 ? ".48" : ".22"}
              />
            ))
          )}
        </g>
      ))}
      <path d="M-20 427Q127 384 298 419T760 402V540H-20Z" fill="var(--hill-ink)" />
      <path
        d="M-15 433 Q122 390 315 426 T750 403 M-20 439 Q122 396 312 432 T750 410"
        fill="none"
        stroke="var(--hill-paper)"
        opacity=".45"
      />
      <path
        d="M315 108q13 -3 23 6q6 -13 19 -15 M366 88q10 0 16 6q4 -9 14 -10 M402 112q5 0 11 5q2 -7 10 -8"
        fill="none"
        stroke="var(--hill-ink)"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      {Array.from({ length: 33 }, (_, i) => {
        const x = 415 + i * 10 + Math.sin(i) * 3;
        const scale = 0.42 + (Math.sin(i * 17) + 1) * 0.29;
        const y = 469 - (x - 415) * 0.132;
        return (
          <path
            key={i}
            transform={"translate(" + x + " " + y + ") scale(" + scale + ")"}
            d="M0 2V-116L-12 -77L-5 -81L-21 -55L-9 -61L-27 -29L-12 -36L-33 -5L-4 -13V2Z M0 -116L13 -77L6 -80L22 -55L8 -63L25 -29L10 -38L33 -6L3 -13V2H0Z"
            fill="var(--hill-ink)"
          />
        );
      })}
    </svg>
  );
}
