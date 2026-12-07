import { channel } from 'node:diagnostics_channel'
import type { ServerResponse } from 'node:http'

export function onProviderResponseHeaders(baseUrl: string, action: () => void): () => void {
  const origin = new URL(baseUrl).origin
  const headers = channel('undici:request:headers')
  let immediate: ReturnType<typeof setImmediate> | undefined

  const onHeaders = (message: unknown) => {
    const { request } = message as { request: { origin: string } }
    if (request.origin !== origin) return
    headers.unsubscribe(onHeaders)
    // Let fetch resolve and the consumer begin reading before interrupting the response.
    immediate = setImmediate(action)
  }

  headers.subscribe(onHeaders)
  return () => {
    headers.unsubscribe(onHeaders)
    if (immediate) clearImmediate(immediate)
  }
}

export function writePartialProviderResponse(response: ServerResponse, status: number, partialBody: string): void {
  response.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(partialBody) + 100
  })
  response.write(partialBody)
}
