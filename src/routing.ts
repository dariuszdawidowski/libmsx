import type { MixerSettings, ProjectData } from './project.js'

/** Order main outputs, sends and detector dependencies before processing any samples. */
export function routing(data: ProjectData, file = '<mixer>') {
  const strips = new Map<string, MixerSettings>([
    ['master', data.master ?? {}],
    ...Object.entries(data.bus ?? {}),
    ...Object.entries(data.track),
  ])
  const edges = new Map<string, Set<string>>()
  const counts = new Map<string, number>()
  for (const id of strips.keys()) {
    edges.set(id, new Set())
    counts.set(id, 0)
  }

  function connect(source: string, destination: string, path: string) {
    const targets = edges.get(source)
    if (!targets || !counts.has(destination)) throw Error(file + ': ' + path + ' unknown routing endpoint')
    if (targets.has(destination)) return
    targets.add(destination)
    counts.set(destination, counts.get(destination)! + 1)
  }

  for (const [id, settings] of strips) {
    if (id !== 'master') connect(id, settings.bus ?? 'master', id + '.bus')
    for (const send of settings.send ?? []) connect(id, send.bus, id + '.send')
    for (const [index, effect] of (settings.effect ?? []).entries())
      if (effect.type === 'compressor' && effect.sidechain !== undefined)
        connect(effect.sidechain, id, id + '.effect[' + index + '].sidechain')
  }
  const ready = [...strips.keys()].filter((id) => !counts.get(id))
  const order: string[] = []
  while (ready.length) {
    const id = ready.pop()!
    order.push(id)
    for (const target of edges.get(id)!) {
      const remaining = counts.get(target)! - 1
      counts.set(target, remaining)
      if (!remaining) ready.push(target)
    }
  }
  if (order.length !== strips.size)
    throw Error(
      file +
        ': routing cycle involving ' +
        [...counts]
          .filter(([, n]) => n)
          .map(([id]) => id)
          .join(', '),
    )
  return order
}
