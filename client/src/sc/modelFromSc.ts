import { ScAddr, ScClient, ScTemplate, ScType } from 'ts-sc-client'
import { getCatalogEntry } from '../model/catalog'
import { FALLBACK_INTERFACE_TITLE } from '../model/constants'
import type {
  ComponentProps,
  ComponentTypeId,
  InterfaceModel,
  LinkKindId,
  PropKey,
  UiComponent,
  UiLink,
} from '../model/types'
import { readTexts, resolveIdtfs } from './batch'
import { propIdtf, toIdtf } from './idtf'
import { ALL_PROP_KEYS, TYPE_TO_CLASS } from './names'
import { getSchema, type ScSchema } from './schema'

const LINK_KINDS: LinkKindId[] = ['contains', 'input_target', 'output_target']

const TYPE_ORDER = Object.keys(TYPE_TO_CLASS) as ComponentTypeId[]

function parsePropValue(key: PropKey, raw: string): ComponentProps[PropKey] {
  const sample = getCatalogEntry('button').defaults[key]
  if (typeof sample === 'boolean') {
    return (raw === 'true' || raw === '1') as ComponentProps[PropKey]
  }
  if (typeof sample === 'number') {
    const n = Number(raw)
    return (Number.isFinite(n) ? n : 0) as ComponentProps[PropKey]
  }
  return raw as ComponentProps[PropKey]
}

function hasComponent(schema: ScSchema, iface: ScAddr): ScTemplate {
  const templ = new ScTemplate()
  templ.quintuple(
    iface,
    ScType.VarCommonArc,
    [ScType.VarNode, '_comp'],
    ScType.VarPermPosArc,
    schema.rel.has_component,
  )
  return templ
}

function withLink(
  templ: ScTemplate,
  owner: ScAddr | string,
  rel: ScAddr,
  alias: string,
): ScTemplate {
  templ.quintuple(
    owner,
    ScType.VarCommonArc,
    [ScType.VarNodeLink, alias],
    ScType.VarPermPosArc,
    rel,
  )
  return templ
}

function withProps(
  templ: ScTemplate,
  schema: ScSchema,
  owner: ScAddr | string,
): ScTemplate {
  templ.triple([ScType.VarNode, '_prop'], ScType.VarPermPosArc, owner)
  return withLink(templ, '_prop', schema.rel.value, '_val')
}

type PropRow = { owner: number; prop: number; val: ScAddr }

async function readPropValues(
  client: ScClient,
  rows: PropRow[],
  wanted: Map<number, { owner: number; key: PropKey }>,
): Promise<Map<number, Map<PropKey, string>>> {
  const picked: { owner: number; key: PropKey; val: ScAddr }[] = []
  const seen = new Set<number>()
  for (const row of rows) {
    const target = wanted.get(row.prop)
    if (!target || target.owner !== row.owner || seen.has(row.prop)) {
      continue
    }
    seen.add(row.prop)
    picked.push({ ...target, val: row.val })
  }
  const texts = await readTexts(
    client,
    picked.map((item) => item.val),
  )
  const result = new Map<number, Map<PropKey, string>>()
  picked.forEach((item, i) => {
    let byKey = result.get(item.owner)
    if (!byKey) {
      byKey = new Map()
      result.set(item.owner, byKey)
    }
    byKey.set(item.key, texts[i])
  })
  return result
}

function firstByOwner(
  rows: { owner: number; addr: ScAddr }[],
): Map<number, ScAddr> {
  const result = new Map<number, ScAddr>()
  for (const row of rows) {
    if (!result.has(row.owner)) {
      result.set(row.owner, row.addr)
    }
  }
  return result
}

export async function modelFromSc(
  client: ScClient,
  modelId: string,
): Promise<InterfaceModel> {
  const schema = await getSchema(client)
  const ifaceIdtf = toIdtf(modelId)
  const iface = (await resolveIdtfs(client, [ifaceIdtf])).get(ifaceIdtf)
  if (!iface) {
    throw new Error(`error.ifaceNotFound|${ifaceIdtf}`)
  }

  const isIfaceTempl = new ScTemplate()
  isIfaceTempl.triple(schema.iface, ScType.VarPermPosArc, iface)

  const typeTempl = hasComponent(schema, iface)
  typeTempl.triple([ScType.VarNode, '_cls'], ScType.VarPermPosArc, '_comp')

  const [isIface, typeRows, idRows, propRows, ifaceIdRows, ifacePropRows, ...linkRows] =
    await Promise.all([
      client.searchByTemplate(isIfaceTempl),
      client.searchByTemplate(typeTempl),
      client.searchByTemplate(
        withLink(hasComponent(schema, iface), '_comp', schema.rel.id, '_id'),
      ),
      client.searchByTemplate(
        withProps(hasComponent(schema, iface), schema, '_comp'),
      ),
      client.searchByTemplate(
        withLink(new ScTemplate(), iface, schema.rel.id, '_id'),
      ),
      client.searchByTemplate(withProps(new ScTemplate(), schema, iface)),
      ...LINK_KINDS.map((kind) => {
        const templ = hasComponent(schema, iface)
        templ.quintuple(
          '_comp',
          ScType.VarCommonArc,
          [ScType.VarNode, '_trg'],
          ScType.VarPermPosArc,
          schema.rel[kind],
        )
        return client.searchByTemplate(templ)
      }),
    ])
  if (!isIface.length) {
    throw new Error(`error.ifaceNotClass|${ifaceIdtf}`)
  }

  const compAddrs = new Map<number, ScAddr>()
  const typesOf = new Map<number, Set<ComponentTypeId>>()
  for (const row of typeRows) {
    const comp = row.get('_comp')
    const typeId = schema.typeByClass.get(row.get('_cls').value)
    if (!typeId) {
      continue
    }
    compAddrs.set(comp.value, comp)
    const types = typesOf.get(comp.value) ?? new Set()
    types.add(typeId)
    typesOf.set(comp.value, types)
  }

  const idLinks = firstByOwner([
    ...ifaceIdRows.map((row) => ({ owner: iface.value, addr: row.get('_id') })),
    ...idRows.map((row) => ({
      owner: row.get('_comp').value,
      addr: row.get('_id'),
    })),
  ])
  const idOwners = [...idLinks.keys()]
  const idTexts = await readTexts(
    client,
    idOwners.map((owner) => idLinks.get(owner) as ScAddr),
  )
  const idOf = new Map(idOwners.map((owner, i) => [owner, idTexts[i]]))

  const components: UiComponent[] = []
  const compById = new Map<string, number>()
  for (const [value, types] of typesOf) {
    const id = idOf.get(value) || String(value)
    if (compById.has(id)) {
      continue
    }
    const typeId = TYPE_ORDER.find((item) => types.has(item)) as ComponentTypeId
    compById.set(id, value)
    components.push({
      id,
      typeId,
      props: structuredClone(getCatalogEntry(typeId).defaults),
    })
  }

  const propSpecs: { idtf: string; owner: number; key: PropKey }[] = [
    { idtf: propIdtf(ifaceIdtf, 'name'), owner: iface.value, key: 'name' },
    ...components.flatMap((component) =>
      ALL_PROP_KEYS.map((key) => ({
        idtf: propIdtf(toIdtf(component.id), key),
        owner: compById.get(component.id) as number,
        key,
      })),
    ),
  ]
  const propAddrs = await resolveIdtfs(
    client,
    propSpecs.map((spec) => spec.idtf),
  )
  const wanted = new Map<number, { owner: number; key: PropKey }>()
  for (const spec of propSpecs) {
    const addr = propAddrs.get(spec.idtf)
    if (addr) {
      wanted.set(addr.value, { owner: spec.owner, key: spec.key })
    }
  }

  const values = await readPropValues(
    client,
    [
      ...ifacePropRows.map((row) => ({
        owner: iface.value,
        prop: row.get('_prop').value,
        val: row.get('_val'),
      })),
      ...propRows.map((row) => ({
        owner: row.get('_comp').value,
        prop: row.get('_prop').value,
        val: row.get('_val'),
      })),
    ],
    wanted,
  )

  for (const component of components) {
    const stored = values.get(compById.get(component.id) as number)
    if (!stored) {
      continue
    }
    for (const [key, raw] of stored) {
      component.props[key] = parsePropValue(key, raw) as never
    }
  }

  const componentByAddr = new Map(
    components.map((c) => [compById.get(c.id) as number, c]),
  )
  const targets = LINK_KINDS.map((_, i) => {
    const bySource = new Map<number, ScAddr[]>()
    for (const row of linkRows[i]) {
      const source = row.get('_comp').value
      const list = bySource.get(source) ?? []
      list.push(row.get('_trg'))
      bySource.set(source, list)
    }
    return bySource
  })

  const links: UiLink[] = []
  const seenLinks = new Set<string>()
  for (const component of components) {
    const source = compById.get(component.id) as number
    LINK_KINDS.forEach((kind, i) => {
      for (const trg of targets[i].get(source) ?? []) {
        const child = componentByAddr.get(trg.value)
        if (!child) {
          continue
        }
        const key = `${kind}:${component.id}->${child.id}`
        if (seenLinks.has(key)) {
          continue
        }
        seenLinks.add(key)
        links.push({
          id: `lnk_${links.length + 1}`,
          kind,
          sourceId: component.id,
          targetId: child.id,
        })
      }
    })
  }

  return {
    id: idOf.get(iface.value) || modelId,
    title: values.get(iface.value)?.get('name') ?? FALLBACK_INTERFACE_TITLE,
    components,
    links,
  }
}

export type ScInterfaceRef = {
  id: string
  title: string
}

export async function listInterfaces(
  client: ScClient,
): Promise<ScInterfaceRef[]> {
  const schema = await getSchema(client)
  const ifaces = () => {
    const templ = new ScTemplate()
    templ.triple(schema.iface, ScType.VarPermPosArc, [ScType.VarNode, '_iface'])
    return templ
  }
  const [idRows, propRows] = await Promise.all([
    client.searchByTemplate(withLink(ifaces(), '_iface', schema.rel.id, '_id')),
    client.searchByTemplate(withProps(ifaces(), schema, '_iface')),
  ])

  const idLinks = firstByOwner(
    idRows.map((row) => ({
      owner: row.get('_iface').value,
      addr: row.get('_id'),
    })),
  )
  const owners = [...idLinks.keys()]
  const idTexts = await readTexts(
    client,
    owners.map((owner) => idLinks.get(owner) as ScAddr),
  )

  const items: { owner: number; id: string }[] = []
  const seen = new Set<string>()
  owners.forEach((owner, i) => {
    const id = idTexts[i]
    if (!id || seen.has(id)) {
      return
    }
    seen.add(id)
    items.push({ owner, id })
  })

  const nameIdtfs = items.map((item) => propIdtf(toIdtf(item.id), 'name'))
  const nameAddrs = await resolveIdtfs(client, nameIdtfs)
  const wanted = new Map<number, { owner: number; key: PropKey }>()
  items.forEach((item, i) => {
    const addr = nameAddrs.get(nameIdtfs[i])
    if (addr) {
      wanted.set(addr.value, { owner: item.owner, key: 'name' })
    }
  })
  const values = await readPropValues(
    client,
    propRows.map((row) => ({
      owner: row.get('_iface').value,
      prop: row.get('_prop').value,
      val: row.get('_val'),
    })),
    wanted,
  )

  const result = items.map((item) => ({
    id: item.id,
    title: values.get(item.owner)?.get('name') || item.id,
  }))
  result.sort((a, b) =>
    a.title.localeCompare(b.title, 'en', { sensitivity: 'base' }),
  )
  return result
}

export async function listInterfaceIdtfs(client: ScClient): Promise<string[]> {
  const items = await listInterfaces(client)
  return items.map((item) => item.id)
}
