/**
 * A bot's face on Tavo Bot: a plain shape in its own color with two eyes, so each is told apart at a
 * glance in the list. Its color is also what its person's messages to it are in. Drawn here, one for
 * each look the database holds (core ongoing.ts BOT_LOOKS).
 */
import type { BotLook } from "@crewtavo/core/ongoing";
import type { CSSProperties, ReactNode } from "react";
import styles from "./bots.module.css";

/** Each one dark enough for white words on it, in light and dark (test/bots.test.ts). */
export const BOT_COLORS: Record<BotLook, string> = {
  tavo: "#1f7a4d",
  leaf: "#4d7c0f",
  drop: "#1d6fd1",
  sun: "#b45309",
  stone: "#57606e",
  flower: "#be3f7f",
  cloud: "#5b5bd6",
  acorn: "#8a4b2a",
};

/** A closed curve that swells `waves` times round a circle: a sun's rim, a flower's petals. */
function wavy(waves: number, radius: number, depth: number, turn = 0): string {
  const points = Array.from({ length: 120 }, (_, i) => {
    const angle = (i / 120) * 2 * Math.PI;
    const r = radius + depth * Math.cos(waves * angle);
    return `${(24 + r * Math.sin(angle + turn)).toFixed(2)} ${(24 - r * Math.cos(angle + turn)).toFixed(2)}`;
  });
  return `M${points.join("L")}Z`;
}

const SHAPES: Record<BotLook, { shape: ReactNode; eyes: [x: number, y: number] }> = {
  tavo: {
    shape: (
      <>
        <path d="M24 15c-.5-5-3.6-8.5-9-9 .2 5 3.5 8.6 9 9ZM24 14c.4-4.2 3-7 7.5-7.5-.1 4.3-2.9 7.2-7.5 7.5Z" />
        <path d="M24 13c11 0 18 6 18 15.5S35.5 44 24 44 6 38 6 28.5 13 13 24 13Z" />
      </>
    ),
    eyes: [24, 28],
  },
  leaf: { shape: <path d="M41 6.5C22 5 7 13.5 7 29c0 8 5.5 13 13 13C35.5 42 43 26 41 6.5Z" />, eyes: [25, 25] },
  drop: { shape: <path d="M24 4c2 5.5 15 14 15 25.5A15 15 0 0 1 24 44.5 15 15 0 0 1 9 29.5C9 18 22 9.5 24 4Z" />, eyes: [24, 29] },
  sun: { shape: <path d={wavy(9, 18.6, 1.7)} />, eyes: [24, 24] },
  stone: { shape: <path d="M17 8.5h13c7.5 0 12 4.5 12 12V29c0 7.5-4.5 11.5-12 11.5H18c-7.5 0-12-4-12-11.5v-8c0-8 4-12.5 11-12.5Z" />, eyes: [24, 24.5] },
  flower: { shape: <path d={wavy(5, 17.2, 3.4)} />, eyes: [24, 24] },
  cloud: { shape: <path d="M14.5 40A10.5 10.5 0 0 1 11 19.6 13.5 13.5 0 0 1 36.5 18 11 11 0 0 1 34.5 40Z" />, eyes: [24, 28] },
  acorn: {
    shape: (
      <>
        <path d="M22.5 4h3a1 1 0 0 1 1 1v3.5C35 9.3 41 13.5 41 19.5c0 2-1.2 3-3 3H10c-1.8 0-3-1-3-3 0-6 6-10.2 14.5-11V5a1 1 0 0 1 1-1Z" opacity="0.72" />
        <path d="M10.5 24.5h27c0 10-6.5 16-13.5 20-7-4-13.5-10-13.5-20Z" />
      </>
    ),
    eyes: [24, 30.5],
  },
};

export function BotFace({ look, size = 40, working = false }: { look: BotLook; size?: number; working?: boolean }) {
  const { shape, eyes } = SHAPES[look];
  const [x, y] = eyes;
  return (
    <svg className={styles.face} style={{ color: BOT_COLORS[look] } as CSSProperties} width={size} height={size} viewBox="0 0 48 48" fill="currentColor" data-working={working || undefined} aria-hidden="true">
      {shape}
      <g className={styles.eyes} fill="#fff">
        <rect x={x - 6.1} y={y - 3.8} width="3.4" height="7.6" rx="1.7" />
        <rect x={x + 2.7} y={y - 3.8} width="3.4" height="7.6" rx="1.7" />
      </g>
    </svg>
  );
}
