export type SvgPrimitive =
  | { tag: 'path'; d: string; fill?: string; stroke?: string }
  | { tag: 'circle'; cx: number; cy: number; r: number; fill?: string; stroke?: string }
  | { tag: 'rect'; x: number; y: number; width: number; height: number; rx?: number; fill?: string; stroke?: string }
  | { tag: 'polygon'; points: string; fill?: string; stroke?: string }

export type IconDefinitionMap = Record<string, readonly SvgPrimitive[]>
