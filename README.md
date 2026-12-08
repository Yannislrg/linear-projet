# linear-projet

> Un workspace Linear par projet, dans Claude Code.

Tu travailles sur plusieurs projets, chacun avec son propre workspace Linear ? Normalement, le connecteur Linear ne connaît qu'un seul workspace, et il faut changer de connexion à chaque fois que tu passes d'un projet à l'autre.

**linear-projet** relie chaque dossier de projet à son workspace Linear. Tu ouvres une session dans un projet, et Claude parle directement au bon workspace.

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
3. Il ajoute un serveur MCP `linear-projet` (le serveur officiel `https://mcp.linear.app/mcp`), rattaché **uniquement à ce dossier**.

Ensuite, dans chaque session de ce projet, le plugin indique à Claude d'utiliser ce serveur pour tout ce qui concerne Linear.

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
3. **Ouvre une nouvelle session** dans ce projet. Les outils Linear (`mcp__linear-projet__*`) se chargent au démarrage.
4. **Désactive le connecteur Linear global**, si tu en as un, pour que Claude ne voie pas deux Linear en même temps.

Recommence l'étape 2 dans chaque projet, avec la clé de son workspace.

## Sécurité

- La clé est saisie dans une fenêtre native. Elle ne passe **jamais par le chat** et le modèle ne la voit pas.
- Elle est enregistrée dans ta config locale (`~/.claude.json`, scope `local`), **jamais dans le repo du projet**.
- `/linear-status` ne lit pas la configuration du serveur. La clé n'est donc jamais affichée.
- Le plugin n'appelle qu'un seul hôte réseau : `api.linear.app`, pour vérifier la clé.

## Limites

- **macOS uniquement** : la saisie de la clé passe par `osascript`.
- Une clé API personnelle agit **avec tes droits** dans le workspace et n'expire pas toute seule. Révoque-la dans Linear quand un projet s'arrête.
- Un nouveau lien n'est pris en compte qu'à la **prochaine session** du projet.

## Structure

```
.claude-plugin/
  plugin.json        manifeste du plugin
  marketplace.json   permet l'installation depuis ce repo
hooks/
  hooks.json         déclare le module de code
  register.ts        les commandes et le rappel au modèle
```
