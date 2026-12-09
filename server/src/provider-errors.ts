// Provider diagnostics are operator-only. The public Error message is fixed,
// while the bounded diagnostic is deliberately non-enumerable and is only
// read explicitly by the server's logging boundary.
export class ProviderCallError extends Error {
  readonly #diagnostic?: string

  constructor(message: string, readonly status?: number, diagnostic?: string) {
    super(message)
    this.#diagnostic = diagnostic?.slice(0, 2000)
  }

  get diagnostic(): string | undefined {
    return this.#diagnostic
  }
}

export function providerRejectionMessage(provider: 'chat' | 'STT', status: number): string {
  return `The ${provider} provider rejected the request. Check the provider settings and try again. (HTTP ${status})`
}

export function errorDiagnostic(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
