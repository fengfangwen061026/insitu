import type { IconDefinitionMap } from './types'

/** 阅读、主题、AI 与账号状态图标 */
export const READER_AND_THEME_ICONS = {
  sparkle: [
    { tag: 'path', d: 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z' },
    { tag: 'path', d: 'M19 3v3' },
    { tag: 'path', d: 'M20.5 4.5h-3' },
    { tag: 'path', d: 'M5 17v3' },
    { tag: 'path', d: 'M6.5 18.5h-3' }
  ],
  compass: [
    { tag: 'circle', cx: 12, cy: 12, r: 9 },
    { tag: 'polygon', points: '15.8 8.2 13.7 13.7 8.2 15.8 10.3 10.3 15.8 8.2' }
  ],
  bookmark: [
    { tag: 'path', d: 'M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5V21l-6-4-6 4V4.5Z' }
  ],
  list: [
    { tag: 'path', d: 'M8.5 6.5h11.5' },
    { tag: 'path', d: 'M8.5 12h11.5' },
    { tag: 'path', d: 'M8.5 17.5h11.5' },
    { tag: 'circle', cx: 4.5, cy: 6.5, r: 0.9, fill: 'currentColor', stroke: 'none' },
    { tag: 'circle', cx: 4.5, cy: 12, r: 0.9, fill: 'currentColor', stroke: 'none' },
    { tag: 'circle', cx: 4.5, cy: 17.5, r: 0.9, fill: 'currentColor', stroke: 'none' }
  ],
  sun: [
    { tag: 'circle', cx: 12, cy: 12, r: 4 },
    { tag: 'path', d: 'M12 2.5v2' },
    { tag: 'path', d: 'M12 19.5v2' },
    { tag: 'path', d: 'm4.9 4.9 1.4 1.4' },
    { tag: 'path', d: 'm17.7 17.7 1.4 1.4' },
    { tag: 'path', d: 'M2.5 12h2' },
    { tag: 'path', d: 'M19.5 12h2' },
    { tag: 'path', d: 'm4.9 19.1 1.4-1.4' },
    { tag: 'path', d: 'm17.7 6.3 1.4-1.4' }
  ],
  sepia: [
    { tag: 'path', d: 'M6 4h11a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z' },
    { tag: 'path', d: 'M9 8h6' },
    { tag: 'path', d: 'M9 12h6' },
    { tag: 'path', d: 'M9 16h3' }
  ],
  moon: [{ tag: 'path', d: 'M20 14.5A8 8 0 0 1 9.5 4a8.2 8.2 0 1 0 10.5 10.5Z' }],
  eye: [
    { tag: 'path', d: 'M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z' },
    { tag: 'circle', cx: 12, cy: 12, r: 2.8 }
  ],
  'eye-off': [
    { tag: 'path', d: 'M3 3l18 18' },
    { tag: 'path', d: 'M10.6 10.6a2.5 2.5 0 0 0 3.4 3.4' },
    { tag: 'path', d: 'M9.4 5.8A10.7 10.7 0 0 1 12 5.5c6.5 0 10 6.5 10 6.5a17 17 0 0 1-3.1 4' },
    { tag: 'path', d: 'M6.4 7.7C3.7 9.6 2 12 2 12s3.5 6.5 10 6.5a10.4 10.4 0 0 0 4.1-.8' }
  ],
  help: [
    { tag: 'circle', cx: 12, cy: 12, r: 9 },
    { tag: 'path', d: 'M9.5 9.2a2.6 2.6 0 0 1 5 .9c0 1.8-2.5 2.2-2.5 3.6' },
    { tag: 'circle', cx: 12, cy: 17.2, r: 0.6, fill: 'currentColor', stroke: 'none' }
  ],
  type: [
    { tag: 'path', d: 'M4 7V5h16v2' },
    { tag: 'path', d: 'M12 5v14' },
    { tag: 'path', d: 'M9 19h6' }
  ],
  alert: [
    { tag: 'path', d: 'M12 9v4.5' },
    { tag: 'circle', cx: 12, cy: 16.8, r: 0.7, fill: 'currentColor', stroke: 'none' },
    { tag: 'path', d: 'M10.3 4.2 2.8 17.3A1.8 1.8 0 0 0 4.4 20h15.2a1.8 1.8 0 0 0 1.6-2.7L13.7 4.2a1.9 1.9 0 0 0-3.4 0Z' }
  ],
  award: [
    { tag: 'circle', cx: 12, cy: 9, r: 5.5 },
    { tag: 'path', d: 'M8.5 13.5 7 21l5-2.5L17 21l-1.5-7.5' }
  ],
  quote: [
    { tag: 'path', d: 'M10 11H6.5A2.5 2.5 0 0 1 4 8.5V7a2 2 0 0 1 2-2h2.5A1.5 1.5 0 0 1 10 6.5V13a4 4 0 0 1-4 4' },
    { tag: 'path', d: 'M20 11h-3.5A2.5 2.5 0 0 1 14 8.5V7a2 2 0 0 1 2-2h2.5A1.5 1.5 0 0 1 20 6.5V13a4 4 0 0 1-4 4' }
  ],
  user: [
    { tag: 'circle', cx: 12, cy: 8, r: 4 },
    { tag: 'path', d: 'M5 20a7 7 0 0 1 14 0' }
  ],
  bulb: [
    { tag: 'path', d: 'M9 18h6' },
    { tag: 'path', d: 'M10 21h4' },
    { tag: 'path', d: 'M15.1 14c.2-.9.8-1.7 1.5-2.5 1-1 1.4-2.2 1.4-3.5a6 6 0 1 0-12 0c0 1.3.4 2.5 1.4 3.5.7.8 1.3 1.6 1.5 2.5' }
  ]
} as const satisfies IconDefinitionMap
