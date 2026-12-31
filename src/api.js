import { createRequire } from 'node:module'
import { apiOrigin } from './config.js'

const { version: VERSION } = createRequire(import.meta.url)('../package.json')

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function createClient({ key, api }) {
  const base = `${apiOrigin(api)}/v1`

  async function request(method, path, body, confirm) {
    let response, text
    try {
      response = await fetch(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${key}`,
          'User-Agent': `paysum-cli/${VERSION} node/${process.versions.node}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(90_000),
      })
      text = await response.text()
    } catch (error) {
      const reason = error?.cause?.code || error?.name || 'network error'
      throw new ApiError(0, 'network_error', `Could not reach ${api} (${reason})`)
    }
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
    }
    if (!response.ok) {
      throw new ApiError(
        response.status,
        data?.error || 'http_error',
        data?.message || `Request failed with status ${response.status}`,
      )
    }
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new ApiError(response.status, 'invalid_response', 'Paysum returned an incomplete response.')
    if (confirm && !confirm(data))
      throw new ApiError(response.status, 'invalid_response', 'Could not confirm every draft change. Check remote files before retrying.')
    return data
  }

  return {
    store: () => request('GET', '/store'),
    files: (content = true) => request('GET', `/theme/files${content ? '' : '?content=false'}`),
    writeFiles: (files, deleted = [], revision) =>
      request('PUT', '/theme/files', { files, deleted, revision }, (result) =>
        result.saved === files.length && result.deleted === deleted.length),
    preview: () => request('POST', '/theme/preview'),
    publish: () => request('POST', '/theme/publish'),
    publishSnapshot: (files, deployment) => request('POST', '/theme/publish-snapshot', { files, deployment }),
    portTheme: (archive, includeArchive = false) =>
      request('POST', '/theme/port', { archive_base64: archive, include_archive: includeArchive }),
    versions: () => request('GET', '/theme/versions'),
  }
}

export { VERSION }
