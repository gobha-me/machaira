import type { ModuleInfo } from '../services/api'

type ModuleLabelInfo = Pick<ModuleInfo, 'name' | 'description' | 'abbreviation'>

// These catalog IDs lack a useful short name in some SWORD repositories. Keep display
// aliases separate from the IDs used in API requests, saved preferences, and URLs.
const DISPLAY_ALIASES: Record<string, string> = {
  enggnv1599eb: 'Geneva 1599',
  Geneva1599: 'Geneva 1599',
  LSV: 'LSV'
}

export function moduleLabel(module: ModuleLabelInfo): string {
  return Object.hasOwn(DISPLAY_ALIASES, module.name) ? DISPLAY_ALIASES[module.name]!
    : module.abbreviation?.trim() || module.description?.trim() || module.name
}

export function moduleShortCode(module: ModuleLabelInfo): string {
  return [...(module.abbreviation?.trim() || moduleLabel(module).trim())].slice(0, 6).join('').trim()
}

export function moduleFullName(module: ModuleLabelInfo): string {
  return module.description?.trim() || moduleLabel(module).trim()
}

export function moduleAccessibleName(module: ModuleLabelInfo): string {
  const code = moduleShortCode(module)
  const fullName = moduleFullName(module)
  return fullName && fullName.toLowerCase() !== code.toLowerCase() ? `${code}, ${fullName}` : code
}
