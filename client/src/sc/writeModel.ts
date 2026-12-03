import {
  ScAddr,
  ScClient,
  ScConstruction,
  ScLinkContent,
  ScLinkContentType,
  ScTemplate,
  ScType,
} from 'ts-sc-client'
import { appConfig } from '../config'
import { diffModels } from '../model/modelDiff'
import type {
  ComponentProps,
  InterfaceModel,
  PropKey,
  UiComponent,
  UiLink,
} from '../model/types'
import { eraseAddrs, resolveIdtfs } from './batch'
import { collectOwnerSubgraphs, type ScOwner } from './deleteModel'
import { propIdtf, toIdtf } from './idtf'
import { formatPropValue } from './modelToScs'
import { ALL_PROP_KEYS, storedPropKeys } from './names'
import { getSchema, requirePropClasses, type ScSchema } from './schema'

type Target = ScAddr | string

class ConstructionPack {
  private readonly done: ScConstruction[] = []
  private current = new ScConstruction()
  private seq = 0

  arc(source: Target, target: Target): void {
    this.current.generateConnector(ScType.ConstPermPosArc, source, target)
  }

  relate(source: Target, target: Target, rel: ScAddr): void {
    const arc = this.alias()
    this.current.generateConnector(ScType.ConstCommonArc, source, target, arc)
    this.current.generateConnector(ScType.ConstPermPosArc, rel, arc)
  }

  relateText(source: Target, text: string, rel: ScAddr): void {
    const link = this.alias()
    this.current.generateLink(
      ScType.ConstNodeLink,
      new ScLinkContent(text, ScLinkContentType.String),
      link,
    )
    this.relate(source, link, rel)
  }

  cut(): void {
    if (this.current.commands.length >= appConfig.scWriteBatch) {
      this.done.push(this.current)
      this.current = new ScConstruction()
    }
  }

  async send(client: ScClient): Promise<void> {
    const all = [...this.done, this.current].filter(
      (item) => item.commands.length > 0,
    )
    const results = await Promise.all(
      all.map((item) => client.generateElements(item)),
    )
    const failed = results.some(
      (addrs, i) =>
        addrs.length !== all[i].commands.length ||
        addrs.some((addr) => !addr.isValid()),
    )
    if (failed) {
      throw new Error('error.writeFailed')
    }
  }

  private alias(): string {
    this.seq += 1
    return `_e${this.seq}`
  }
}

type Writer = {
  client: ScClient
  schema: ScSchema
  propClass: Record<PropKey, ScAddr>
  pack: ConstructionPack
}

async function openWriter(client: ScClient): Promise<Writer> {
  const schema = await getSchema(client)
  return {
    client,
    schema,
    propClass: await requirePropClasses(client, schema),
    pack: new ConstructionPack(),
  }
}

async function createNodes(
  client: ScClient,
  idtfs: string[],
): Promise<Map<string, ScAddr>> {
  const nodes = await resolveIdtfs(client, idtfs, ScType.ConstNode)
  if (idtfs.some((idtf) => !nodes.has(idtf))) {
    throw new Error('error.writeFailed')
  }
  return nodes
}

function componentIdtfs(component: UiComponent): string[] {
  const idtf = toIdtf(component.id)
  return [
    idtf,
    ...storedPropKeys(component.typeId).map((key) => propIdtf(idtf, key)),
  ]
}

function emitProp(
  w: Writer,
  owner: ScAddr,
  prop: ScAddr,
  key: PropKey,
  value: ComponentProps[PropKey],
): void {
  w.pack.arc(w.propClass[key], prop)
  w.pack.relateText(prop, formatPropValue(value), w.schema.rel.value)
  w.pack.arc(prop, owner)
  w.pack.cut()
}

function emitComponent(
  w: Writer,
  iface: ScAddr,
  nodes: Map<string, ScAddr>,
  component: UiComponent,
): void {
  const idtf = toIdtf(component.id)
  const node = nodes.get(idtf) as ScAddr
  w.pack.arc(w.schema.typeClass[component.typeId], node)
  w.pack.relateText(node, component.id, w.schema.rel.id)
  w.pack.relate(iface, node, w.schema.rel.has_component)
  w.pack.cut()
  for (const key of storedPropKeys(component.typeId)) {
    const prop = nodes.get(propIdtf(idtf, key)) as ScAddr
    emitProp(w, node, prop, key, component.props[key])
  }
}

function emitLink(
  w: Writer,
  link: UiLink,
  nodeOf: (id: string) => ScAddr | undefined,
): void {
  const source = nodeOf(link.sourceId)
  const target = nodeOf(link.targetId)
  if (!source || !target) {
    return
  }
  w.pack.relate(source, target, w.schema.rel[link.kind])
  w.pack.cut()
}

function rootIds(model: InterfaceModel): Set<string> {
  const children = new Set(
    model.links.filter((l) => l.kind === 'contains').map((l) => l.targetId),
  )
  return new Set(
    model.components.map((c) => c.id).filter((id) => !children.has(id)),
  )
}

function linkKey(link: UiLink): string {
  return `${link.kind}|${link.sourceId}|${link.targetId}`
}

function linksByKey(model: InterfaceModel): Map<string, UiLink> {
  return new Map(model.links.map((link) => [linkKey(link), link]))
}

export async function generateModel(
  client: ScClient,
  model: InterfaceModel,
): Promise<void> {
  const w = await openWriter(client)
  const ifaceIdtf = toIdtf(model.id)
  const nameIdtf = propIdtf(ifaceIdtf, 'name')
  const nodes = await createNodes(client, [
    ifaceIdtf,
    nameIdtf,
    ...model.components.flatMap(componentIdtfs),
  ])
  const iface = nodes.get(ifaceIdtf) as ScAddr
  const nodeOf = (id: string) => nodes.get(toIdtf(id))

  w.pack.arc(w.schema.iface, iface)
  w.pack.relateText(iface, model.id, w.schema.rel.id)
  emitProp(w, iface, nodes.get(nameIdtf) as ScAddr, 'name', model.title)

  for (const component of model.components) {
    emitComponent(w, iface, nodes, component)
  }
  for (const id of rootIds(model)) {
    w.pack.relate(iface, nodeOf(id) as ScAddr, w.schema.rel.contains)
    w.pack.cut()
  }
  for (const link of model.links) {
    emitLink(w, link, nodeOf)
  }
  await w.pack.send(client)
}

async function searchAll(
  client: ScClient,
  templ: ScTemplate,
  alias: string,
): Promise<ScAddr[]> {
  const rows = await client.searchByTemplate(templ)
  return rows.map((row) => row.get(alias))
}

function findRelationArcs(
  client: ScClient,
  source: ScAddr | undefined,
  target: ScAddr | undefined,
  rel: ScAddr,
): Promise<ScAddr[]> {
  if (!source || !target) {
    return Promise.resolve([])
  }
  const templ = new ScTemplate()
  templ.quintuple(
    source,
    [ScType.VarCommonArc, '_arc'],
    target,
    ScType.VarPermPosArc,
    rel,
  )
  return searchAll(client, templ, '_arc')
}

function findValueLinks(
  client: ScClient,
  prop: ScAddr,
  rel: ScAddr,
): Promise<ScAddr[]> {
  const templ = new ScTemplate()
  templ.quintuple(
    prop,
    ScType.VarCommonArc,
    [ScType.VarNodeLink, '_val'],
    ScType.VarPermPosArc,
    rel,
  )
  return searchAll(client, templ, '_val')
}

type PropUpdate = {
  ownerIdtf: string
  key: PropKey
  value: ComponentProps[PropKey]
}

export async function syncModel(
  client: ScClient,
  baseline: InterfaceModel,
  model: InterfaceModel,
): Promise<boolean> {
  const w = await openWriter(client)
  const { rel } = w.schema
  const ifaceIdtf = toIdtf(model.id)
  const changes = diffModels(baseline, model)
  const current = new Map(model.components.map((c) => [c.id, c]))

  const added = new Set<string>()
  const removed = new Set<string>()
  const updates: PropUpdate[] = []
  for (const change of changes) {
    if (change.kind === 'add_component') {
      added.add(change.componentId)
    } else if (change.kind === 'remove_component') {
      removed.add(change.componentId)
    } else if (change.kind === 'prop') {
      const component = current.get(change.componentId) as UiComponent
      if (storedPropKeys(component.typeId).includes(change.prop)) {
        updates.push({
          ownerIdtf: toIdtf(component.id),
          key: change.prop,
          value: component.props[change.prop],
        })
      }
    }
  }
  if (baseline.title !== model.title) {
    updates.push({ ownerIdtf: ifaceIdtf, key: 'name', value: model.title })
  }

  const baseLinks = linksByKey(baseline)
  const curLinks = linksByKey(model)
  const linksAdded = [...curLinks]
    .filter(([key]) => !baseLinks.has(key))
    .map(([, link]) => link)
  const linksRemoved = [...baseLinks]
    .filter(
      ([key, link]) =>
        !curLinks.has(key) &&
        !removed.has(link.sourceId) &&
        !removed.has(link.targetId),
    )
    .map(([, link]) => link)

  const baseRoots = rootIds(baseline)
  const curRoots = rootIds(model)
  const rootsAdded = [...curRoots].filter(
    (id) => added.has(id) || !baseRoots.has(id),
  )
  const rootsRemoved = [...baseRoots].filter(
    (id) => !removed.has(id) && !curRoots.has(id),
  )

  const existing = await resolveIdtfs(client, [
    ifaceIdtf,
    ...baseline.components.map((c) => toIdtf(c.id)),
    ...model.components.map((c) => toIdtf(c.id)),
  ])
  const iface = existing.get(ifaceIdtf)
  if (!iface) {
    return false
  }
  const kept = model.components.filter((c) => !added.has(c.id))
  if (kept.some((c) => !existing.has(toIdtf(c.id)))) {
    return false
  }

  if (
    added.size === 0 &&
    removed.size === 0 &&
    updates.length === 0 &&
    linksAdded.length === 0 &&
    linksRemoved.length === 0 &&
    rootsAdded.length === 0 &&
    rootsRemoved.length === 0
  ) {
    return true
  }

  const stale: ScOwner[] = [...removed, ...added]
    .map((id) => existing.get(toIdtf(id)))
    .filter((addr): addr is ScAddr => Boolean(addr))
    .map((addr) => ({ addr, keys: ALL_PROP_KEYS }))
  const existingOf = (id: string) => existing.get(toIdtf(id))

  const updateIdtfs = updates.map((u) => propIdtf(u.ownerIdtf, u.key))
  const propNodes = await resolveIdtfs(client, updateIdtfs)

  const [staleAddrs, arcs, valueLinks] = await Promise.all([
    collectOwnerSubgraphs(client, w.schema, stale),
    Promise.all([
      ...linksRemoved.map((link) =>
        findRelationArcs(
          client,
          existingOf(link.sourceId),
          existingOf(link.targetId),
          rel[link.kind],
        ),
      ),
      ...rootsRemoved.map((id) =>
        findRelationArcs(client, iface, existingOf(id), rel.contains),
      ),
    ]),
    Promise.all(
      updateIdtfs.map((idtf) => {
        const prop = propNodes.get(idtf)
        return prop
          ? findValueLinks(client, prop, rel.value)
          : Promise.resolve([])
      }),
    ),
  ])

  await eraseAddrs(client, [
    ...staleAddrs,
    ...arcs.flat(),
    ...valueLinks.flatMap((links) => links.slice(1)),
  ])

  const missingProps = updates.filter((_, i) => !propNodes.has(updateIdtfs[i]))
  const created = await createNodes(client, [
    ...model.components.filter((c) => added.has(c.id)).flatMap(componentIdtfs),
    ...missingProps.map((u) => propIdtf(u.ownerIdtf, u.key)),
  ])
  const nodeOf = (id: string) =>
    created.get(toIdtf(id)) ?? existing.get(toIdtf(id))

  const contents: ScLinkContent[] = []
  updates.forEach((update, i) => {
    const text = formatPropValue(update.value)
    const prop = propNodes.get(updateIdtfs[i])
    if (!prop) {
      const owner = existing.get(update.ownerIdtf) as ScAddr
      const node = created.get(updateIdtfs[i]) as ScAddr
      emitProp(w, owner, node, update.key, update.value)
      return
    }
    const link = valueLinks[i][0]
    if (link) {
      contents.push(new ScLinkContent(text, ScLinkContentType.String, link))
    } else {
      w.pack.relateText(prop, text, rel.value)
      w.pack.cut()
    }
  })

  for (const component of model.components) {
    if (added.has(component.id)) {
      emitComponent(w, iface, created, component)
    }
  }
  for (const id of rootsAdded) {
    w.pack.relate(iface, nodeOf(id) as ScAddr, rel.contains)
    w.pack.cut()
  }
  for (const link of linksAdded) {
    emitLink(w, link, nodeOf)
  }

  const [written] = await Promise.all([
    contents.length > 0
      ? client.setLinkContents(contents)
      : Promise.resolve([]),
    w.pack.send(client),
  ])
  if (written.some((ok) => !ok)) {
    throw new Error('error.writeFailed')
  }
  return true
}
