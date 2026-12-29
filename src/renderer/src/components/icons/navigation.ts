import type { IconDefinitionMap } from './types'

/** 导航、布局、文件夹与方向图标 */
export const NAVIGATION_ICONS = {
  shelf: [
    { tag: 'path', d: 'M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20' },
    { tag: 'path', d: 'M8 7h8' },
    { tag: 'path', d: 'M8 11h5' }
  ],
  'book-open': [
    { tag: 'path', d: 'M2 5.5A2.5 2.5 0 0 1 4.5 3H9a3 3 0 0 1 3 3v14a2.5 2.5 0 0 0-2.5-2.5H4.5A2.5 2.5 0 0 1 2 15V5.5Z' },
    { tag: 'path', d: 'M22 5.5A2.5 2.5 0 0 0 19.5 3H15a3 3 0 0 0-3 3v14a2.5 2.5 0 0 1 2.5-2.5h5A2.5 2.5 0 0 0 22 15V5.5Z' }
  ],
  vocab: [
    { tag: 'rect', x: 3, y: 4, width: 14, height: 16, rx: 2.5 },
    { tag: 'path', d: 'M7 9h6' },
    { tag: 'path', d: 'M7 13h4' },
    { tag: 'path', d: 'M17 7h2.5A1.5 1.5 0 0 1 21 8.5v10A1.5 1.5 0 0 1 19.5 20H17' }
  ],
  settings: [
    { tag: 'circle', cx: 12, cy: 12, r: 3 },
    {
      tag: 'path',
      d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z'
    }
  ],
  folder: [
    { tag: 'path', d: 'M3 6.5A2.5 2.5 0 0 1 5.5 4H9l2 2.5h7.5A2.5 2.5 0 0 1 21 9v8.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-11Z' }
  ],
  'folder-open': [
    { tag: 'path', d: 'M3 7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v1.5' },
    { tag: 'path', d: 'M3 10.5h18l-1.7 7.5a2 2 0 0 1-1.95 1.5H5.65a2 2 0 0 1-1.95-1.5L3 10.5Z' }
  ],
  'folder-plus': [
    { tag: 'path', d: 'M3 6.5A2.5 2.5 0 0 1 5.5 4H9l2 2.5h7.5A2.5 2.5 0 0 1 21 9v8.5a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 3 17.5v-11Z' },
    { tag: 'path', d: 'M12 11v5' },
    { tag: 'path', d: 'M9.5 13.5h5' }
  ],
  doc: [
    { tag: 'path', d: 'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8l-5-5Z' },
    { tag: 'path', d: 'M14 3v5h5' },
    { tag: 'path', d: 'M9 13h6' },
    { tag: 'path', d: 'M9 17h4' }
  ],
  'arrow-left': [
    { tag: 'path', d: 'M19 12H5' },
    { tag: 'path', d: 'm11 6-6 6 6 6' }
  ],
  'arrow-right': [
    { tag: 'path', d: 'M5 12h14' },
    { tag: 'path', d: 'm13 6 6 6-6 6' }
  ],
  'chevron-down': [{ tag: 'path', d: 'm6 9 6 6 6-6' }],
  'chevron-left': [{ tag: 'path', d: 'm15 18-6-6 6-6' }],
  'chevron-right': [{ tag: 'path', d: 'm9 18 6-6-6-6' }],
  'panel-right': [
    { tag: 'rect', x: 3, y: 4, width: 18, height: 16, rx: 2.5 },
    { tag: 'path', d: 'M15 4v16' }
  ],
  layers: [
    { tag: 'path', d: 'm12 3 9 4.5-9 4.5-9-4.5L12 3Z' },
    { tag: 'path', d: 'm3 12 9 4.5 9-4.5' },
    { tag: 'path', d: 'm3 16.5 9 4.5 9-4.5' }
  ],
  more: [
    { tag: 'circle', cx: 5, cy: 12, r: 1.4, fill: 'currentColor', stroke: 'none' },
    { tag: 'circle', cx: 12, cy: 12, r: 1.4, fill: 'currentColor', stroke: 'none' },
    { tag: 'circle', cx: 19, cy: 12, r: 1.4, fill: 'currentColor', stroke: 'none' }
  ],
  maximize: [
    { tag: 'path', d: 'M15 4h5v5' },
    { tag: 'path', d: 'M9 20H4v-5' },
    { tag: 'path', d: 'M20 4 14 10' },
    { tag: 'path', d: 'M4 20 10 14' }
  ],
  minimize: [
    { tag: 'path', d: 'M14 5v5h5' },
    { tag: 'path', d: 'M10 19v-5H5' },
    { tag: 'path', d: 'M20 4 14 10' },
    { tag: 'path', d: 'M4 20 10 14' }
  ]
} as const satisfies IconDefinitionMap
