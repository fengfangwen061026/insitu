import { ACTION_ICONS } from './actions'
import { NAVIGATION_ICONS } from './navigation'
import { READER_AND_THEME_ICONS } from './readerAndTheme'
import type { SvgPrimitive } from './types'

export const ICON_REGISTRY = {
  ...NAVIGATION_ICONS,
  ...ACTION_ICONS,
  ...READER_AND_THEME_ICONS
} as const satisfies Record<string, readonly SvgPrimitive[]>

export type IconName = keyof typeof ICON_REGISTRY
export type { SvgPrimitive } from './types'
