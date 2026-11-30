/**
 * 宿主 web 服务的两种调用，收成普通对象。
 * fetch：{ statusCode, truncated, kind, content }
 * search：{ content, sources: [{ title, url, snippet, publishedAt }] }
 */

export function canFetch(web) {
  return !!(web && typeof web.fetch === 'function')
}

export function canSearch(web) {
  return !!(web && typeof web.search === 'function')
}

export function assertSearch(web) {
  if (!canSearch(web)) throw new Error('宿主没有 web 检索服务，搜不了')
}

export function assertResearchWeb(web) {
  if (!canSearch(web) || !canFetch(web)) {
    throw new Error('宿主没有提供 web 检索服务（web.search / web.fetch），自由浏览用不了')
  }
}

export async function fetchPage(web, url, signal) {
  if (!canFetch(web)) return null
  const r = await web.fetch({ url }, signal)
  if (!r) return null
  const body = r.body || {}
  return {
    statusCode: Number(r.statusCode) || 0,
    truncated: !!r.truncated,
    kind: body.kind || '',
    content: String(body.content || ''),
  }
}

export async function searchPages(web, query, maxResults, signal) {
  assertSearch(web)
  const r = await web.search({ query, maxResults }, signal)
  const sources = ((r && r.sources) || []).map((s) => ({
    title: s && s.title,
    url: s && s.url,
    snippet: s && s.snippet,
    publishedAt: (s && s.publishedAt) || '',
  }))
  return { content: String((r && r.content) || ''), sources }
}
