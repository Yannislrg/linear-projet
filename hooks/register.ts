import type { EngineInterface, Register } from 'claude-code'

// Nom du serveur MCP ajouté au projet. Distinct du connecteur Linear global.
const SERVER = 'linear-projet'
const MCP_URL = 'https://mcp.linear.app/mcp'
const GRAPHQL_URL = 'https://api.linear.app/graphql'

type Link = {
  workspace: string
  urlKey: string
  user: string
  connectedAt: string
}

type Dollar = EngineInterface

const storeKey = (root: string) => `project:${root}`

// Lance la CLI `claude` via un shell de login (pour avoir le PATH de l'utilisateur).
// Les arguments passent en positionnels : aucune interpolation dans le shell.
const claudeCli = ($: Dollar, root: string, args: string[]) =>
  $.process.run(['/bin/zsh', '-lc', 'claude "$@"', 'zsh', ...args], {
    cwd: root,
    timeoutMs: 60_000,
  })

// Fenêtre macOS native, saisie masquée : la clé ne passe jamais par le chat.
async function askKey($: Dollar): Promise<string | undefined> {
  const script = [
    'display dialog "Colle la clé API personnelle du workspace Linear à relier à ce projet.\\n\\nLinear → Settings → Security & access → Personal API keys"',
    'default answer "" with hidden answer with title "Linear · ce projet"',
    'buttons {"Annuler", "Connecter"} default button "Connecter" cancel button "Annuler"',
  ].join(' ')
  const ran = await $.process.run(
    ['/usr/bin/osascript', '-e', script, '-e', 'text returned of result'],
    { timeoutMs: 300_000 },
  )
  if (ran.exitCode !== 0) return undefined
  const key = ran.stdout.trim()

  return key.length > 0 ? key : undefined
}

async function whoIs($: Dollar, key: string) {
  const res = await $.http.fetch(GRAPHQL_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: key },
    body: JSON.stringify({
      query: '{ viewer { name email } organization { name urlKey } }',
    }),
  })
  if (!res.ok) return undefined
  try {
    const data = JSON.parse(res.text)?.data
    if (!data?.organization) return undefined

    return {
      workspace: String(data.organization.name),
      urlKey: String(data.organization.urlKey),
      user: String(data.viewer?.name ?? data.viewer?.email ?? ''),
    }
  } catch {
    return undefined
  }
}

const note = (link: Link) =>
  `Ce projet est relié au workspace Linear « ${link.workspace} » (linear.app/${link.urlKey}) ` +
  `par le serveur MCP « ${SERVER} ». Pour tout ce qui touche à Linear dans ce projet, ` +
  `utilise les outils de ce serveur (mcp__${SERVER}__*) et pas ceux d'un autre connecteur Linear.`

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'linear-connect',
      description: 'Relier ce projet à un workspace Linear (clé API saisie dans une fenêtre masquée)',
    })
    await $.command.register({
      name: 'linear-status',
      description: 'Voir le workspace Linear relié à ce projet',
    })
    await $.command.register({
      name: 'linear-disconnect',
      description: 'Détacher le workspace Linear de ce projet',
    })

    return next(e)
  })

  on('command.run', { command: 'linear-connect' }, async $ => {
    const root = await $.session.root()

    let key: string | undefined
    try {
      key = await askKey($)
    } catch {
      return { text: "Impossible d'ouvrir la fenêtre de saisie (macOS uniquement)." }
    }
    if (!key) return { text: 'Connexion annulée.' }

    const who = await whoIs($, key).catch(() => undefined)
    if (!who) {
      return { text: "Linear a refusé cette clé. Vérifie qu'elle est complète et toujours active." }
    }

    // Remplace un éventuel lien précédent, puis ajoute le serveur pour ce dossier seulement.
    await claudeCli($, root, ['mcp', 'remove', '--scope', 'local', SERVER]).catch(() => undefined)
    const added = await claudeCli($, root, [
      'mcp', 'add', '--transport', 'http', '--scope', 'local', SERVER, MCP_URL,
      '--header', `Authorization: Bearer ${key}`,
    ])
    if (added.exitCode !== 0) {
      return { text: `L'ajout du serveur a échoué : ${added.stderr.split(key).join('***').trim()}` }
    }

    const link: Link = { ...who, connectedAt: new Date().toISOString() }
    await $.store.set(storeKey(root), link)

    return {
      text:
        `Ce projet est maintenant relié au workspace Linear « ${link.workspace} »` +
        (link.user ? ` (compte : ${link.user})` : '') +
        `.\nOuvre une nouvelle session dans ce projet pour que les outils Linear se chargent.` +
        `\nPense à désactiver le connecteur Linear global (menu + → Connectors) pour éviter les doublons.`,
      context: [note(link)],
    }
  })

  on('command.run', { command: 'linear-status' }, async $ => {
    const root = await $.session.root()
    const link = (await $.store.get(storeKey(root))) as Link | undefined
    // On ne lit que le code de sortie : la sortie contient l'en-tête avec la clé.
    const configured = await claudeCli($, root, ['mcp', 'get', SERVER])
      .then((r: { exitCode: number }) => r.exitCode === 0)
      .catch(() => false)

    if (!configured) {
      return { text: 'Aucun workspace Linear relié à ce projet. Lance /linear-connect.' }
    }
    if (!link) {
      return { text: `Un serveur « ${SERVER} » est configuré pour ce projet, mais son workspace est inconnu. Relance /linear-connect pour le confirmer.` }
    }
    const since = new Date(link.connectedAt).toLocaleDateString('fr-FR')

    return {
      text:
        `Workspace Linear de ce projet : « ${link.workspace} » (linear.app/${link.urlKey})` +
        (link.user ? `, compte ${link.user}` : '') +
        `, relié le ${since}.`,
    }
  })

  on('command.run', { command: 'linear-disconnect' }, async $ => {
    const root = await $.session.root()
    const removed = await claudeCli($, root, ['mcp', 'remove', '--scope', 'local', SERVER])
      .then((r: { exitCode: number }) => r.exitCode === 0)
      .catch(() => false)
    await $.store.delete(storeKey(root))

    return {
      text: removed
        ? 'Workspace Linear détaché de ce projet. Pense à révoquer la clé dans Linear si tu ne la réutilises pas.'
        : "Aucun workspace Linear n'était relié à ce projet.",
    }
  })

  // Rappelle au modèle quel workspace utiliser dans ce projet.
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const root = await $.session.root().catch(() => undefined)
    const link = root ? ((await $.store.get(storeKey(root))) as Link | undefined) : undefined
    if (!link) return composed

    return {
      ...composed,
      sections: [
        ...composed.sections,
        { id: 'linear-projet:workspace', text: note(link), scope: 'session' as const },
      ],
    }
  })
}
