import type { IconDefinitionMap } from './types'

/** 操作、编辑、传输与控制图标 */
export const ACTION_ICONS = {
  search: [
    { tag: 'circle', cx: 11, cy: 11, r: 7 },
    { tag: 'path', d: 'm20 20-3.8-3.8' }
  ],
  plus: [
    { tag: 'path', d: 'M12 5v14' },
    { tag: 'path', d: 'M5 12h14' }
  ],
  minus: [{ tag: 'path', d: 'M5 12h14' }],
  link: [
    { tag: 'path', d: 'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71' },
    { tag: 'path', d: 'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71' }
  ],
  unlink: [
    { tag: 'path', d: 'm18.84 12.25 1.72-1.71a5 5 0 0 0-7.07-7.07l-1.72 1.71' },
    { tag: 'path', d: 'm5.16 11.75-1.72 1.71a5 5 0 0 0 7.07 7.07l1.72-1.71' },
    { tag: 'path', d: 'm2 2 20 20' }
  ],
  refresh: [
    { tag: 'path', d: 'M20 11a8 8 0 1 0 2 5.3' },
    { tag: 'path', d: 'M20 4v7h-7' }
  ],
  download: [
    { tag: 'path', d: 'M12 4v11' },
    { tag: 'path', d: 'm7.5 10.5 4.5 4.5 4.5-4.5' },
    { tag: 'path', d: 'M5 19h14' }
  ],
  upload: [
    { tag: 'path', d: 'M12 15V4' },
    { tag: 'path', d: 'm7.5 8.5 4.5-4.5 4.5 4.5' },
    { tag: 'path', d: 'M5 19h14' }
  ],
  trash: [
    { tag: 'path', d: 'M4 7h16' },
    { tag: 'path', d: 'M9 7V4.5A1.5 1.5 0 0 1 10.5 3h3A1.5 1.5 0 0 1 15 4.5V7' },
    { tag: 'path', d: 'M6.5 7l1 12.5A1.5 1.5 0 0 0 9 21h6a1.5 1.5 0 0 0 1.5-1.5L17.5 7' },
    { tag: 'path', d: 'M10 11.5v5' },
    { tag: 'path', d: 'M14 11.5v5' }
  ],
  edit: [
    { tag: 'path', d: 'M12 20h9' },
    { tag: 'path', d: 'M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4L16.5 3.5Z' }
  ],
  check: [{ tag: 'path', d: 'm5 12.5 4.5 4.5L19 7.5' }],
  'check-circle': [
    { tag: 'circle', cx: 12, cy: 12, r: 9 },
    { tag: 'path', d: 'm8.5 12.5 2.4 2.4 4.8-5.2' }
  ],
  close: [
    { tag: 'path', d: 'M18 6 6 18' },
    { tag: 'path', d: 'm6 6 12 12' }
  ],
  copy: [
    { tag: 'rect', x: 9, y: 9, width: 11, height: 11, rx: 2 },
    { tag: 'path', d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }
  ],
  stop: [{ tag: 'rect', x: 6, y: 6, width: 12, height: 12, rx: 2, fill: 'currentColor', stroke: 'none' }],
  rotate: [
    { tag: 'path', d: 'M3 12a9 9 0 1 0 3-6.7L3 8' },
    { tag: 'path', d: 'M3 3v5h5' }
  ],
  'rotate-cw': [
    { tag: 'path', d: 'M21 12a9 9 0 1 1-3-6.7L21 8' },
    { tag: 'path', d: 'M21 3v5h-5' }
  ],
  pin: [
    { tag: 'path', d: 'M12 17v4' },
    { tag: 'path', d: 'M7 10.5 9 4h6l2 6.5 2 2.5H5l2-2.5Z' }
  ],
  export: [
    { tag: 'path', d: 'M12 3v11' },
    { tag: 'path', d: 'm8 7 4-4 4 4' },
    { tag: 'path', d: 'M5 14v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5' }
  ],
  send: [
    { tag: 'path', d: 'M21 3 10 14' },
    { tag: 'path', d: 'm21 3-7 18-4-7-7-4 18-7Z' }
  ],
  sliders: [
    { tag: 'path', d: 'M4 7h10' },
    { tag: 'path', d: 'M18 7h2' },
    { tag: 'circle', cx: 16, cy: 7, r: 2 },
    { tag: 'path', d: 'M4 17h4' },
    { tag: 'path', d: 'M12 17h8' },
    { tag: 'circle', cx: 10, cy: 17, r: 2 }
  ],
  tag: [
    { tag: 'path', d: 'M12.4 3.6A2 2 0 0 0 11 3H5a2 2 0 0 0-2 2v6a2 2 0 0 0 .59 1.41l7.7 7.7a2.2 2.2 0 0 0 3.12 0l5.7-5.7a2.2 2.2 0 0 0 0-3.12l-7.71-7.69Z' },
    { tag: 'circle', cx: 8, cy: 8, r: 1.1, fill: 'currentColor', stroke: 'none' }
  ]
} as const satisfies IconDefinitionMap
