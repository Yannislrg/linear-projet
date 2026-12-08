---
name: linear-projet
description: Workspace Linear propre à ce projet. À utiliser pour toute demande liée à Linear (issues, projets, cycles, équipes) dans un projet qui utilise le plugin linear-projet, à la place du connecteur Linear global.
---

# Linear de ce projet

Ce projet est relié à **son propre workspace Linear** par le plugin `linear-projet`.

- Pour tout ce qui touche à Linear, utilise les outils du serveur MCP de ce plugin : leur nom commence par `mcp__plugin_linear-projet_linear__` (par exemple `mcp__plugin_linear-projet_linear__list_issues`). Cherche-les avec ToolSearch s'ils ne sont pas chargés. Sur Mac, après `/linear-connect`, les mêmes outils existent aussi sous le préfixe `mcp__linear-projet__`.
- N'utilise **pas** les outils d'un autre connecteur Linear (celui du compte claude.ai par exemple) : il peut pointer vers un autre workspace.
- Avant une première action, appelle l'outil `whoami` de ce serveur pour confirmer le workspace et l'annoncer à l'utilisateur.

## Si les outils sont absents ou refusés (401)

La clé du workspace n'est pas configurée. Explique à l'utilisateur :

1. Créer une clé API dans le workspace Linear voulu : *Settings → Security & access → Personal API keys*.
2. **Dans un projet de l'app Claude (conteneur cloud)** : Paramètres du projet → Environnement → environnement cloud du projet → **Variables d'environnement** → ajouter `LINEAR_API_KEY` avec la clé. Utiliser un environnement dédié à ce projet pour ne pas partager la clé avec les autres projets. Ouvrir ensuite un nouveau fil.
3. **Dans Claude Code sur Mac** : lancer `/linear-connect` (saisie masquée, clé rangée dans le trousseau macOS).

Ne demande jamais à l'utilisateur de coller la clé dans le chat.
