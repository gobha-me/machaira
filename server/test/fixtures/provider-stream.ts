import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'

export async function listen(
  handler: (request: IncomingMessage, response: ServerResponse) => void | Promise<void>,
  { closeOpenConnections = false } = {}
) {
  const server = createServer((request, response) => {
    void Promise.resolve(handler(request, response)).catch((error: Error) => response.destroy(error))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  return {
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve())
      if (closeOpenConnections) server.closeAllConnections()
    })
  }
}

export function anthropicTextDelta(text: unknown): string {
  return `data: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text } })}\n\n`
}

export const anthropicMessageStop = 'data: {"type":"message_stop"}\n\n'
