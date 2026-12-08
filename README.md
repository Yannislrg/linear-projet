# linear-projet

> Un workspace Linear par projet, dans Claude Code.

Tu travailles sur plusieurs projets, chacun avec son propre workspace Linear ? Normalement, le connecteur Linear ne connaît qu'un seul workspace, et il faut changer de connexion à chaque fois que tu passes d'un projet à l'autre.

**linear-projet** relie chaque dossier de projet à son workspace Linear. Tu ouvres une session dans un projet, et Claude parle directement au bon workspace. Ça marche **aussi dans une session déjà ouverte** : les outils Linear arrivent tout de suite, sans redémarrer.

---

## Fonctionnement

| Commande | Ce qu'elle fait |
|---|---|
| `/linear-connect` | Relie le projet ouvert à un workspace Linear |
| `/linear-status` | Affiche le workspace et le compte reliés au projet |
| `/linear-disconnect` | Détache le workspace du projet |

Voici ce qui se passe quand tu lances `/linear-connect` :

1. Une fenêtre macOS te demande la clé API du workspace, en saisie masquée.
2. Le plugin vérifie la clé auprès de Linear et récupère le nom du workspace.
3. Il range la clé dans le **trousseau macOS**, rattachée **uniquement à ce projet** : le repo git principal, donc tous ses worktrees et tous les fils qui y travaillent partagent le même workspace (hors git, le dossier de la session).
4. Il se connecte au serveur MCP officiel de Linear (`https://mcp.linear.app/mcp`) et ajoute ses outils (`mcp__linear-projet__*`) à la session en cours.

Ensuite, à chaque session ouverte dans ce projet, le plugin charge les outils du bon workspace et indique à Claude de les utiliser pour tout ce qui concerne Linear.

## Installation

**Dans l'app desktop Claude** : clique sur **+** à côté de la zone de message, puis **Plugins** → **Add marketplace** et saisis `Yannislrg/linear-projet`. Clique ensuite sur **Add plugin**.

**Dans Claude Code (terminal)** :

```
/plugin install linear-projet --marketplace Yannislrg/linear-projet
```

**Depuis un shell** :

```bash
claude plugin install linear-projet --marketplace Yannislrg/linear-projet
```

## Utilisation

1. **Crée une clé API** dans le workspace Linear voulu : *Settings → Security & access → Personal API keys*.
2. **Ouvre une session** dans le dossier du projet, puis lance `/linear-connect` et colle la clé.
3. C'est tout : les outils Linear sont disponibles dès le message suivant, dans la même session.
4. **Désactive le connecteur Linear global**, si tu en as un, pour que Claude ne voie pas deux Linear en même temps.

Recommence l'étape 2 dans chaque projet, avec la clé de son workspace.

## Dans un projet de l'app Claude (conteneur cloud)

Les fils d'un projet de l'app Claude tournent dans un conteneur Linux : pas de fenêtre macOS ni de trousseau. La clé y arrive par une variable d'environnement.

1. **Dans le repo du projet**, déclare le plugin dans `.claude/settings.json`, puis committe et pousse :

```json
{
  "enabledPlugins": { "linear-projet@linear-projet": true },
  "extraKnownMarketplaces": {
    "linear-projet": { "source": { "source": "github", "repo": "Yannislrg/linear-projet" } }
  }
}
```

2. **Dans l'app** : Paramètres du projet → Environnement → crée un environnement cloud **dédié au projet** (pour ne pas partager la clé avec les autres) → Variables d'environnement → `LINEAR_API_KEY` = la clé du workspace. Dans Accès réseau, autorise `mcp.linear.app`.
3. **Ouvre un nouveau fil** : les outils `mcp__plugin_linear-projet_linear__*` sont là, et la skill `linear-projet` indique à Claude de les utiliser à la place du connecteur Linear global.

## Sécurité

- La clé est saisie dans une fenêtre native. Elle ne passe **jamais par le chat** et le modèle ne la voit pas.
- Elle est rangée dans le **trousseau macOS** (service `claude-linear-projet`, un compte par projet), **jamais dans le repo du projet** ni dans un fichier de config.
- `/linear-disconnect` la supprime du trousseau.
- Le plugin n'appelle que Linear : `api.linear.app` pour vérifier la clé, `mcp.linear.app` pour les outils.

## Limites

- **macOS uniquement** : la saisie de la clé passe par `osascript`.
- Une clé API personnelle agit **avec tes droits** dans le workspace et n'expire pas toute seule. Révoque-la dans Linear quand un projet s'arrête.
- Dans une session déjà ouverte, `/linear-disconnect` bloque les outils Linear mais ne les retire de la liste qu'à la session suivante.
- Les projets reliés avec la v0.1 (serveur dans `~/.claude.json`) sont migrés vers le trousseau automatiquement.

## Structure

```
.claude-plugin/
  plugin.json        manifeste du plugin
  marketplace.json   permet l'installation depuis ce repo
.mcp.json            serveur MCP Linear (cloud : clé dans LINEAR_API_KEY)
skills/linear-projet/SKILL.md   dit à Claude quel Linear utiliser
hooks/
  hooks.json         déclare le module de code
  register.ts        les commandes, le client MCP Linear et le rappel au modèle
```
