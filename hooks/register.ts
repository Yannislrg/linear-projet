import type { EngineInterface, Register, ToolCallResult } from 'claude-code'

// Le plugin est lui-même le client du serveur MCP de Linear : il enregistre les
// outils Linear dans la session en cours, sans attendre une nouvelle session.
// Ses outils s'appellent donc mcp__linear-projet__<outil Linear>.
const PLUGIN = 'linear-projet'
const MCP_URL = 'https://mcp.linear.app/mcp'
const GRAPHQL_URL = 'https://api.linear.app/graphql'
// Entrée du trousseau macOS : un compte par dossier de projet.
const KEYCHAIN_SERVICE = 'claude-linear-projet'

type Dollar = EngineInterface

type Link = {
  workspace: string
  urlKey: string
  user: string
  connectedAt: string
}

type McpTool = {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }
}

type McpContent = { type: string; text?: string; data?: string; mimeType?: string }

const storeKey = (root: string) => `project:${root}`

// Le projet = le repo git principal, pas le dossier de la session : tous les
// worktrees et tous les fils d'un même repo partagent le même workspace Linear.
// Hors d'un repo git, c'est le dossier de la session.
const rootCache = new Map<string, string>()

async function projectRoot($: Dollar): Promise<string> {
  const sessionRoot = await $.session.root()
  const cached = rootCache.get(sessionRoot)
  if (cached) return cached
  let root = sessionRoot
  try {
    const r = await $.process.run(
      ['git', 'rev-parse', '--path-format=absolute', '--git-common-dir'],
      { cwd: sessionRoot, timeoutMs: 10_000 },
    )
    const common = r.exitCode === 0 ? r.stdout.trim() : ''
    if (common.endsWith('/.git')) root = common.slice(0, -'/.git'.length)
  } catch {
    // pas de git : on garde le dossier de la session
  }
  rootCache.set(sessionRoot, root)

  return root
}

// ---------- Trousseau macOS ----------

const security = ($: Dollar, args: string[]) =>
  $.process.run(['/usr/bin/security', ...args], { timeoutMs: 30_000 })

async function readKey($: Dollar, root: string): Promise<string | undefined> {
  const r = await security($, ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', root, '-w'])
    .catch(() => undefined)
  const key = r?.exitCode === 0 ? r.stdout.trim() : ''

  return key || undefined
}

const saveKey = ($: Dollar, root: string, key: string) =>
  security($, ['add-generic-password', '-U', '-s', KEYCHAIN_SERVICE, '-a', root, '-l', 'Linear (Claude Code)', '-w', key])

const deleteKey = ($: Dollar, root: string) =>
  security($, ['delete-generic-password', '-s', KEYCHAIN_SERVICE, '-a', root]).catch(() => undefined)

// ---------- Client MCP (HTTP streamable) ----------

// Une session MCP par processus de plugin et par clé.
let mcp: { key: string; sessionId?: string } | undefined
let nextId = 1

// Le serveur répond en JSON ou en flux SSE : on récupère le message de la bonne requête.
function parseRpc(text: string, id: number): any {
  const body = text.trim()
  const candidates = body.startsWith('{')
    ? [body]
    : body
        .split('\n')
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trim())
  for (const c of candidates) {
    try {
      const msg = JSON.parse(c)
      if (msg?.id === id) return msg
    } catch {
      // ligne SSE incomplète : ignorée
    }
  }

  return undefined
}

async function post($: Dollar, key: string, payload: Record<string, unknown>, sessionId?: string) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${key}`,
  }
  if (sessionId) headers['Mcp-Session-Id'] = sessionId

  return $.http.fetch(MCP_URL, { method: 'POST', headers, body: JSON.stringify(payload) })
}

const header = (headers: unknown, name: string): string | undefined => {
  if (!headers || typeof headers !== 'object') return undefined
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (k.toLowerCase() === name) return Array.isArray(v) ? String(v[0]) : String(v)
  }

  return undefined
}

async function openSession($: Dollar, key: string) {
  const id = nextId++
  const res = await post($, key, {
    jsonrpc: '2.0',
    id,
    method: 'initialize',
    params: {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: PLUGIN, version: '0.2.0' },
    },
  })
  if (!res.ok) throw new Error(`Linear MCP a répondu ${res.status} à l'ouverture de session`)
  const sessionId = header(res.headers, 'mcp-session-id')
  await post($, key, { jsonrpc: '2.0', method: 'notifications/initialized' }, sessionId)
  mcp = { key, sessionId }
}

async function rpc($: Dollar, key: string, method: string, params: Record<string, unknown>, retried = false): Promise<any> {
  if (!mcp || mcp.key !== key) await openSession($, key)
  const id = nextId++
  const res = await post($, key, { jsonrpc: '2.0', id, method, params }, mcp?.sessionId)
  // Session expirée côté serveur : on la rouvre une fois.
  if ((res.status === 404 || res.status === 400) && !retried) {
    mcp = undefined

    return rpc($, key, method, params, true)
  }
  if (!res.ok) throw new Error(`Linear MCP a répondu ${res.status}`)
  const msg = parseRpc(res.text, id)
  if (!msg) throw new Error('Réponse illisible du serveur Linear MCP')
  if (msg.error) throw new Error(msg.error.message ?? 'Erreur du serveur Linear MCP')

  return msg.result
}

async function listTools($: Dollar, key: string): Promise<McpTool[]> {
  const tools: McpTool[] = []
  let cursor: string | undefined
  do {
    const page = await rpc($, key, 'tools/list', cursor ? { cursor } : {})
    tools.push(...((page?.tools ?? []) as McpTool[]))
    cursor = page?.nextCursor
  } while (cursor)

  return tools
}

// ---------- Outils enregistrés dans la session ----------

// La version installée de Claude Code peut ne pas fournir dispose().
let registered: { tool: string; dispose?: () => Promise<void> }[] = []
let activeRoot: string | undefined

async function unregisterTools() {
  const old = registered
  registered = []
  await Promise.all(old.map(t => t.dispose?.().catch(() => undefined)))
}

async function registerTools($: Dollar, key: string, link: Link | undefined): Promise<number> {
  const tools = await listTools($, key)
  await unregisterTools()
  const label = link ? `[Linear · ${link.workspace}] ` : '[Linear] '
  for (const t of tools) {
    registered.push(
      await $.tool.register({
        name: t.name,
        description: label + (t.description ?? t.name),
        inputSchema: t.inputSchema ?? { type: 'object' },
        isDeferred: true,
      }),
    )
  }

  return tools.length
}

// Charge les outils du projet ouvert, s'il est relié. Ne lève jamais.
async function loadProject($: Dollar): Promise<string | undefined> {
  try {
    const root = await projectRoot($)
    activeRoot = root
    await migrateV1($, root)
    const key = await readKey($, root)
    if (!key) return undefined
    const link = (await $.store.get(storeKey(root))) as Link | undefined
    const n = await registerTools($, key, link)

    return `${n} outils Linear chargés`
  } catch (err) {
    return `Outils Linear non chargés : ${(err as Error).message}`
  }
}

// ---------- Migration depuis la v0.1 (serveur MCP local dans ~/.claude.json) ----------

const claudeCli = ($: Dollar, root: string, args: string[]) =>
  $.process.run(['/bin/zsh', '-lc', 'claude "$@"', 'zsh', ...args], { cwd: root, timeoutMs: 60_000 })

async function migrateV1($: Dollar, root: string) {
  const link = await $.store.get(storeKey(root))
  if (!link || (await readKey($, root))) return
  const home = (await $.process.run(['/bin/zsh', '-lc', 'printf %s "$HOME"'])).stdout
  const raw = await $.fs.read(`${home}/.claude.json`).catch(() => undefined)
  const text = typeof raw === 'string' ? raw : (raw as { text?: string } | undefined)?.text
  if (!text) return
  const auth: unknown = JSON.parse(text)?.projects?.[root]?.mcpServers?.[PLUGIN]?.headers?.Authorization
  if (typeof auth !== 'string') return
  const key = auth.replace(/^Bearer\s+/i, '').trim()
  if (!key) return
  const saved = await saveKey($, root, key)
  if (saved.exitCode === 0) {
    await claudeCli($, root, ['mcp', 'remove', '--scope', 'local', PLUGIN]).catch(() => undefined)
  }
}

// ---------- Connexion ----------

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
    body: JSON.stringify({ query: '{ viewer { name email } organization { name urlKey } }' }),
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
  `Ce projet est relié au workspace Linear « ${link.workspace} » (linear.app/${link.urlKey}). ` +
  `Pour tout ce qui touche à Linear dans ce projet, utilise les outils mcp__${PLUGIN}__* ` +
  `(cherche-les avec ToolSearch) et pas ceux d'un autre connecteur Linear.`

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'linear-connect',
      description: 'Relier ce projet à un workspace Linear (actif tout de suite, sans nouvelle session)',
    })
    await $.command.register({
      name: 'linear-status',
      description: 'Voir le workspace Linear relié à ce projet',
    })
    await $.command.register({
      name: 'linear-disconnect',
      description: 'Détacher le workspace Linear de ce projet',
    })
    void loadProject($)

    return next(e)
  })

  // Sert chaque outil Linear enregistré en le relayant au serveur MCP de Linear.
  on('tool.run', { tool: new RegExp(`^mcp__${PLUGIN}__`) }, async ($, e) => {
    const { tool, tool_use_id: _id, agentId: _agent, requestMeta: _meta, ...args } = e as Record<string, unknown>
    const name = String(tool).slice(`mcp__${PLUGIN}__`.length)
    const root = activeRoot ?? (await projectRoot($))
    const key = await readKey($, root)
    if (!key) return { deny: 'Aucun workspace Linear relié à ce projet. Lance /linear-connect.' } as ToolCallResult
    try {
      const out = await rpc($, key, 'tools/call', { name, arguments: args })
      const text = ((out?.content ?? []) as McpContent[])
        .map(c => (c.type === 'text' ? (c.text ?? '') : `[${c.type}${c.mimeType ? ` ${c.mimeType}` : ''} non affiché]`))
        .join('\n')
      if (out?.isError) return { deny: text || `L'outil Linear ${name} a échoué.` } as ToolCallResult

      return { result: text || '(vide)', content: [{ type: 'text', text: text || '(vide)' }] } as ToolCallResult
    } catch (err) {
      return { deny: `Linear : ${(err as Error).message}` } as ToolCallResult
    }
  })

  on('command.run', { command: 'linear-connect' }, async $ => {
    const root = await projectRoot($)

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

    const saved = await saveKey($, root, key)
    if (saved.exitCode !== 0) {
      return { text: "Impossible d'enregistrer la clé dans le trousseau macOS." }
    }
    // Retire un éventuel serveur de la v0.1, qui doublerait les outils.
    await claudeCli($, root, ['mcp', 'remove', '--scope', 'local', PLUGIN]).catch(() => undefined)

    const link: Link = { ...who, connectedAt: new Date().toISOString() }
    await $.store.set(storeKey(root), link)
    activeRoot = root
    mcp = undefined

    let loaded: string
    try {
      loaded = `${await registerTools($, key, link)} outils Linear sont disponibles dès maintenant dans cette session.`
    } catch (err) {
      loaded = `Les outils Linear n'ont pas pu être chargés : ${(err as Error).message}`
    }

    return {
      text:
        `Ce projet est maintenant relié au workspace Linear « ${link.workspace} »` +
        (link.user ? ` (compte : ${link.user})` : '') +
        `.\n${loaded}` +
        `\nPense à désactiver le connecteur Linear global (menu + → Connectors) pour éviter les doublons.`,
      context: [note(link)],
    }
  })

  on('command.run', { command: 'linear-status' }, async $ => {
    const root = await projectRoot($)
    const link = (await $.store.get(storeKey(root))) as Link | undefined
    const hasKey = Boolean(await readKey($, root))

    if (!hasKey) {
      return { text: 'Aucun workspace Linear relié à ce projet. Lance /linear-connect.' }
    }
    const since = link ? new Date(link.connectedAt).toLocaleDateString('fr-FR') : undefined

    return {
      text:
        (link
          ? `Workspace Linear de ce projet : « ${link.workspace} » (linear.app/${link.urlKey})` +
            (link.user ? `, compte ${link.user}` : '') +
            `, relié le ${since}.`
          : 'Une clé Linear est enregistrée pour ce projet, mais son workspace est inconnu.') +
        `\n${registered.length} outils Linear chargés dans cette session.`,
    }
  })

  on('command.run', { command: 'linear-disconnect' }, async $ => {
    const root = await projectRoot($)
    const had = Boolean(await readKey($, root))
    await deleteKey($, root)
    await claudeCli($, root, ['mcp', 'remove', '--scope', 'local', PLUGIN]).catch(() => undefined)
    await $.store.delete(storeKey(root))
    await unregisterTools()
    mcp = undefined

    return {
      text: had
        ? 'Workspace Linear détaché de ce projet, et ses outils retirés de la session. Pense à révoquer la clé dans Linear si tu ne la réutilises pas.'
        : "Aucun workspace Linear n'était relié à ce projet.",
    }
  })

  // Rappelle au modèle quel workspace utiliser dans ce projet.
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const root = await projectRoot($).catch(() => undefined)
    const link = root ? ((await $.store.get(storeKey(root))) as Link | undefined) : undefined
    if (!link) return composed

    return {
      ...composed,
      sections: [
        ...composed.sections,
        { id: `${PLUGIN}:workspace`, text: note(link), scope: 'session' as const },
      ],
    }
  })
}
