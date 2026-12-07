export function localProviderEndpoint(baseUrl: string): string | null {
  let url: URL
  try {
    url = new URL(baseUrl.trim())
  } catch {
    return null
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:')
    || url.username || url.password || url.search || url.hash) return null

  // URL.hash is empty for a bare '#' even though the serialized URL retains it.
  url.hash = ''
  url.pathname = url.pathname.replace(/\/+$/, '')
  return url.toString().replace(/\/$/, '')
}
