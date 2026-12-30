const storageNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })

export function storageSize(bytes: number): string {
  const mb = bytes / 1_000_000
  return mb > 0 && mb < 0.01 ? '<0.01 MB' : `${storageNumber.format(mb)} MB`
}
