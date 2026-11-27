# shared/

Pure TypeScript modules copied from the plugin repository
([Meeting_Card_Collab_Obsidian_Plugin](https://github.com/ZazaSaki/Meeting_Card_Collab_Obsidian_Plugin)):

| Here | In the plugin |
|---|---|
| `core/` | `src/core/` |
| `types.ts` | `src/types.ts` |
| `collab/protocol.ts` | `src/collab/protocol.ts` |

The server and the web viewer use them to parse notes, cards and boards, and to name the
collaboration documents, exactly like the plugin does. They have no Obsidian imports.

**Keep them identical to the plugin's copy.** When the card syntax or the sync protocol changes in
the plugin, copy these files over again (and run `npm test`).
