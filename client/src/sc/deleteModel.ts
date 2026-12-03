import { ScAddr, ScClient, ScTemplate, ScType } from 'ts-sc-client'
import type { InterfaceModel, PropKey } from '../model/types'
import { eraseAddrs, readTexts, resolveIdtfs } from './batch'
import { propIdtf, toIdtf } from './idtf'
import { ALL_PROP_KEYS, INTERFACE_PROP_KEYS } from './names'
import { getSchema, type ScSchema } from './schema'

export type ScOwner = {
  addr: ScAddr
  keys: PropKey[]
}

async function searchAddrs(
  client: ScClient,
  templ: ScTemplate,
  aliases: string[],
): Promise<ScAddr[]> {
  const rows = await client.searchByTemplate(templ)
  return rows.flatMap((row) => aliases.map((alias) => row.get(alias)))
}

export async function collectOwnerSubgraphs(
  client: ScClient,
  schema: ScSchema,
  owners: ScOwner[],
): Promise<ScAddr[]> {
  if (owners.length === 0) {
    return []
  }
  const idLinks = await Promise.all(
    owners.map((owner) => {
      const templ = new ScTemplate()
      templ.quintuple(
        owner.addr,
        ScType.VarCommonArc,
        [ScType.VarNodeLink, '_id'],
        ScType.VarPermPosArc,
        schema.rel.id,
      )
      return searchAddrs(client, templ, ['_id'])
    }),
  )
  const propBags = await Promise.all(
    owners.map(async (owner) => {
      const templ = new ScTemplate()
      templ.triple([ScType.VarNode, '_prop'], ScType.VarPermPosArc, owner.addr)
      templ.quintuple(
        '_prop',
        ScType.VarCommonArc,
        [ScType.VarNodeLink, '_val'],
        ScType.VarPermPosArc,
        schema.rel.value,
      )
      const rows = await client.searchByTemplate(templ)
      return {
        props: rows.map((row) => row.get('_prop')),
        values: rows.map((row) => row.get('_val')),
      }
    }),
  )

  const firstIds = idLinks.map((links) => links[0])
  const known = firstIds.filter((link): link is ScAddr => Boolean(link))
  const texts = await readTexts(client, known)
  const textByLink = new Map(known.map((link, i) => [link.value, texts[i]]))
  const propIdtfs = owners.flatMap((owner, i) => {
    const id = firstIds[i] ? textByLink.get(firstIds[i].value) : ''
    if (!id) {
      return []
    }
    return owner.keys.map((key) => propIdtf(toIdtf(id), key))
  })
  const byIdtf = await resolveIdtfs(client, propIdtfs)

  const ownerAddrs = owners.map((owner) => owner.addr)
  const propNodes = [
    ...byIdtf.values(),
    ...propBags.flatMap((bag) => bag.props),
  ]
  const graph = [
    ...idLinks.flat(),
    ...propBags.flatMap((bag) => bag.values),
    ...propNodes,
    ...ownerAddrs,
  ]

  const sysSeen = new Set<number>()
  const sysTargets: ScAddr[] = []
  for (const addr of [...ownerAddrs, ...propNodes]) {
    if (!addr.isValid() || sysSeen.has(addr.value)) {
      continue
    }
    sysSeen.add(addr.value)
    sysTargets.push(addr)
  }
  const systemLinks = await Promise.all(
    sysTargets.map((node) => {
      const templ = new ScTemplate()
      templ.quintuple(
        node,
        ScType.VarCommonArc,
        [ScType.VarNodeLink, '_sys'],
        ScType.VarPermPosArc,
        schema.systemId,
      )
      return searchAddrs(client, templ, ['_sys'])
    }),
  )

  return [...graph, ...systemLinks.flat()]
}

export async function eraseInterfaceById(
  client: ScClient,
  modelId: string,
): Promise<void> {
  const schema = await getSchema(client)
  const ifaceIdtf = toIdtf(modelId)
  const iface = (await resolveIdtfs(client, [ifaceIdtf])).get(ifaceIdtf)
  if (!iface) {
    return
  }

  const hasComp = new ScTemplate()
  hasComp.quintuple(
    iface,
    ScType.VarCommonArc,
    [ScType.VarNode, '_comp'],
    ScType.VarPermPosArc,
    schema.rel.has_component,
  )
  const comps = new Map(
    (await searchAddrs(client, hasComp, ['_comp'])).map((addr) => [
      addr.value,
      addr,
    ]),
  )

  const owners: ScOwner[] = [
    { addr: iface, keys: INTERFACE_PROP_KEYS },
    ...[...comps.values()].map((addr) => ({ addr, keys: ALL_PROP_KEYS })),
  ]
  await eraseAddrs(client, await collectOwnerSubgraphs(client, schema, owners))
}

export async function deleteModelFromSc(
  model: InterfaceModel,
  client: ScClient,
): Promise<void> {
  await eraseInterfaceById(client, model.id)
}
