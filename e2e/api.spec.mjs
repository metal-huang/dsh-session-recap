/* global fetch, URL, Buffer */
import http from 'node:http'

function postRawHttp(baseUrl, path, body, headers) {
  return new Promise((resolve, reject) => {
    const u = new URL(path, baseUrl)
    const req = http.request(
      u,
      { method: 'POST', headers: { ...headers, 'content-length': Buffer.byteLength(body) } },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () =>
          resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }),
        )
      },
    )
    req.on('error', (err) => {
      // Server destroying socket after sending 400 + connection:close on oversized streaming body
      if (err.code !== 'ECONNRESET' && err.code !== 'EPIPE') reject(err)
    })
    req.end(body)
  })
}

// Headless HTTP 行为通道：验证 /api/session-relay/* 鉴权、分叉树读取、未保存回顾与 64 KiB 流式上限。
export default async function ({ instance, h, expect }) {
  const unauth = await h.post('/api/session-relay/fork-tree', {})
  expect(unauth.status === 401, `未鉴权请求应返回 HTTP 401，实际 ${unauth.status}`)

  const authRes = await fetch(instance.url, { redirect: 'manual' })
  const rawCookies =
    typeof authRes.headers.getSetCookie === 'function'
      ? authRes.headers.getSetCookie()
      : [authRes.headers.get('set-cookie')].filter(Boolean)
  const cookie = rawCookies.map((c) => c.split(';')[0]).join('; ')
  expect(cookie.length > 0, '从 instance.url 应能换取到会话 Cookie')

  const headers = { 'content-type': 'application/json', cookie }

  const configRes = await h.post('/api/session-relay/config', {}, { headers })
  expect(configRes.status === 200, `config 应返回 200，实际 ${configRes.status}`)
  expect(
    configRes.json?.ok === true &&
      typeof configRes.json?.features?.fork === 'boolean' &&
      typeof configRes.json?.features?.recap === 'boolean' &&
      typeof configRes.json?.autoRecap === 'boolean' &&
      typeof configRes.json?.autoRecapIdleMinutes === 'number',
    `config 响应结构异常: ${JSON.stringify(configRes.json)}`,
  )

  const treeRes = await h.post('/api/session-relay/fork-tree', {}, { headers })
  expect(treeRes.status === 200, `fork-tree 应返回 200，实际 ${treeRes.status}`)
  expect(treeRes.json?.ok === true, `fork-tree ok=true，实际 ${JSON.stringify(treeRes.json)}`)
  expect(Array.isArray(treeRes.json?.tree), 'fork-tree 应返回 tree 数组')
  expect(treeRes.json?.byId && typeof treeRes.json.byId === 'object', 'fork-tree 应返回 byId 映射')

  const getRes = await h.post(
    '/api/session-relay/recap/get',
    { sessionId: 'nonexistent-session-id' },
    { headers },
  )
  expect(getRes.status === 200, `recap/get 应返回 200，实际 ${getRes.status}`)
  expect(getRes.json?.ok === true && getRes.json?.exists === false, '未保存会话应返回 exists=false')

  const badBody = await h.post('/api/session-relay/recap', {}, { headers })
  expect(badBody.status === 400, `缺 sessionId 应返回 400，实际 ${badBody.status}`)

  const unauthMeta = await h.post('/api/session-relay/fork-meta', {
    sessionId: 'a',
    parentId: 'b',
  })
  expect(unauthMeta.status === 401, `未鉴权 fork-meta 应返回 401，实际 ${unauthMeta.status}`)

  const badMeta = await h.post(
    '/api/session-relay/fork-meta',
    { sessionId: 'same', parentId: 'same' },
    { headers },
  )
  expect(badMeta.status === 400, `自指向 fork-meta 应返回 400，实际 ${badMeta.status}`)

  const oversized = await postRawHttp(
    instance.url,
    '/api/session-relay/recap',
    JSON.stringify({ sessionId: 'x', pad: 'a'.repeat(80 * 1024) }),
    headers,
  )
  expect(oversized.status === 400, `超 64 KiB 请求应返回 400，实际 ${oversized.status}`)
}
