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

const STOP_WORDS = new Set([
  'of', 'the', 'and', 'a', 'an', 'in', 'to', 'for', 'by', 'on', 'at', 'with', 'from', 'as', 'or'
])

function baseCode(module: ModuleLabelInfo): string {
  const abbreviation = module.abbreviation?.trim()
  if (abbreviation && [...abbreviation].length <= 8) return abbreviation

  const words = (abbreviation || moduleFullName(module)).split(/\s+/u)
    .filter(word => word && !STOP_WORDS.has(word.toLowerCase()) && !/^\p{Nd}+$/u.test(word))
  if (words.length > 1) return words.map(word => [...word][0]!.toUpperCase()).join('')
  return [...(words[0] ?? '')].slice(0, 8).join('')
}

function digitRun(module: ModuleLabelInfo): string | undefined {
  return moduleFullName(module).match(/\p{Nd}+/u)?.[0] ?? module.abbreviation?.match(/\p{Nd}+/u)?.[0]
}

function collisionCode(module: ModuleLabelInfo): string {
  const base = baseCode(module)
  const digits = digitRun(module)
  if (!digits) return base
  const whole = base + digits
  if ([...whole].length <= 8) return whole
  return [...([...base].slice(0, 3).join('') + digits)].slice(0, 8).join('')
}

export function moduleShortCode(module: ModuleLabelInfo, installed?: readonly ModuleLabelInfo[]): string {
  if (!installed) return baseCode(module)

  const groups = new Map<string, ModuleLabelInfo[]>()
  for (const candidate of installed) {
    const key = baseCode(candidate).toLowerCase()
    const group = groups.get(key) ?? []
    group.push(candidate)
    groups.set(key, group)
  }

  const codes = new Map<string, string>()
  const disambiguated = new Set<string>()
  for (const [key, group] of groups) {
    const hasDigits = group.length > 1 && group.some(candidate => digitRun(candidate))
    if (hasDigits) disambiguated.add(key)
    for (const candidate of group) {
      codes.set(candidate.name, hasDigits ? collisionCode(candidate) : baseCode(candidate))
    }
  }

  // If digit runs do not resolve a collision, keep the original group's base codes.
  // Recheck after reverting: a restored base code can collide with another group's
  // digit-run code. Each pass only removes groups from disambiguated.
  let changed: boolean
  do {
    changed = false
    const owners = new Map<string, string>()
    const unresolved = new Set<string>()
    for (const [key, group] of groups) {
      for (const candidate of group) {
        const code = (codes.get(candidate.name) ?? baseCode(candidate)).toLowerCase()
        const owner = owners.get(code)
        if (owner !== undefined) {
          unresolved.add(owner)
          unresolved.add(key)
        }
        owners.set(code, key)
      }
    }
    for (const key of unresolved) {
      if (!disambiguated.delete(key)) continue
      for (const candidate of groups.get(key) ?? []) {
        codes.set(candidate.name, baseCode(candidate))
      }
      changed = true
    }
  } while (changed)

  return codes.get(module.name) ?? baseCode(module)
}

export function moduleFullName(module: ModuleLabelInfo): string {
  return module.description?.trim() || moduleLabel(module).trim()
}

export function moduleAccessibleName(module: ModuleLabelInfo, installed?: readonly ModuleLabelInfo[]): string {
  const code = moduleShortCode(module, installed)
  const fullName = moduleFullName(module)
  return fullName && fullName.toLowerCase() !== code.toLowerCase() ? `${code}, ${fullName}` : code
}
