import { ScAddr, ScClient, ScType } from 'ts-sc-client'
import { appConfig } from '../config'

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size))
  }
  return out
}

export async function resolveIdtfs(
  client: ScClient,
  ids: string[],
  type: ScType = new ScType(),
): Promise<Map<string, ScAddr>> {
  const unique = [...new Set(ids)]
  const maps = await Promise.all(
    chunks(unique, appConfig.scReadBatch).map((part) =>
      client.resolveKeynodes(part.map((id) => ({ id, type }))),
    ),
  )
  const result = new Map<string, ScAddr>()
  for (const map of maps) {
    for (const [id, addr] of Object.entries(map)) {
      if (addr?.isValid()) {
        result.set(id, addr)
      }
    }
  }
  return result
}

export async function readTexts(
  client: ScClient,
  links: ScAddr[],
): Promise<string[]> {
  const parts = await Promise.all(
    chunks(links, appConfig.scReadBatch).map((part) =>
      client.getLinkContents(part),
    ),
  )
  return parts.flat().map((content) => {
    const data = content?.data
    return data == null ? '' : String(data)
  })
}

export async function eraseAddrs(
  client: ScClient,
  addrs: ScAddr[],
): Promise<void> {
  const toErase: ScAddr[] = []
  const seen = new Set<number>()
  for (const addr of addrs) {
    if (addr.isValid() && !seen.has(addr.value)) {
      seen.add(addr.value)
      toErase.push(addr)
    }
  }
  if (toErase.length === 0) {
    return
  }
  const ok = await client.eraseElements(toErase)
  if (!ok) {
    throw new Error('error.deleteFailed')
  }
}
