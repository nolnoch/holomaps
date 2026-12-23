# holomaps

Second-monitor dungeon maps for World of Warcraft: Forever tanks. Each dungeon is a translucent 3D hologram seen from outside, with coloured areas, boss markers and a glowing route line that you step through stop by stop.

So far: **Ragefire Chasm**, **Hall of Thanes**, **Ruins of Lordaeron**, **Wailing Caverns**, **The Deadmines**, **Shadowfang Keep**, **The Stockade**, **Blackfathom Deeps**, **Excavation Site: Wetlands**, **City of Dalaran**, **Gnomeregan**, **Razorfen Kraul**, **The Drowned City**, **Krol'dok Stronghold**, **Scarlet Monastery** (Graveyard, Library, Armory and Cathedral), **Razorfen Downs**, **Uldaman**, **Zul'Farrak**, **Maraudon**, **Alcaz Prison**, **Sunken Temple**, **Blackrock Depths**, **Dire Maul** (East, West and North), **Blackrock Spire** (Lower and Upper), **Scholomance**, **Blackmaw Hold**, **Stratholme** (Live Side and Undead Side) and **The Shaper's Terrace**. Three raids are here too: **Onyxia's Lair**, **The Barrow Deeps** and **Hyjal Summit** (without the Wild King).

`/` is a landing page that explains the site and lists the dungeons, lowest level first. It is plain HTML: `vite.config.ts` writes the list into `index.html` from `dungeons/*.json` at build time, and the 3D code loads only for a map.

## Run it

Needs Node 26 (see `.node-version`).

```sh
npm ci
npm run dev      # dev server
npm run build    # type check, then static site in dist/
```

The menu at the top left of a map switches dungeon. `?d=<dungeon-id>` links to a map and `#<route>/<stop>` after it links to a stop.

**Edit route** in the viewer lets you draw your own route: shift-click the floor to add a stop. The line follows walkable ground, and crosses a gap only where a built-in route hops or dives. Export downloads it as JSON to add to the dungeon's config.

## Add or change a dungeon

```sh
npm run dungeon wailing-caverns
```

This reads `dungeons/<id>.json` (room names, colours, markers, routes), downloads the game files it needs from [wago.tools](https://wago.tools) into `raw/`, and writes `public/dungeons/<id>/`:

- `mesh.glb`: the simplified shell, one node per room
- `navmesh.bin`: the walkable surface that routes are traced on
- `dungeon.json`: rooms, markers and finished routes

It exits with an error and a list of problems if a route leg doesn't connect, a jump or swim is blocked by rock, or a marker is not on a floor.

Then render its picture for the landing page:

```sh
npx playwright install chromium        # once
npm run pictures wailing-caverns       # writes public/dungeons/<id>/picture.webp
```

Without an id, `npm run pictures` renders every dungeon's picture again, and the two larger ones in `public/pictures/`. The `subtitle` in the config should end in `levels <from>–<to>`, which sets the dungeon's place in the list.

The config names one of two sources:

- `"wmo": <file id>` for a dungeon stored as a single building model. Its groups are the rooms. If the building stands on a terrain map, add `"placedOn": <that map's WDT file id>`: the building is then put where the map has it, and the terrain is left out. `"more": [<file id>, ...]` adds other buildings on that map, and `"ground": [{ "area": <area id>, "box": [...] }]` adds patches of its land with their water and scenery; their groups are numbered on after the first building's. Four optional limits cut away scenery: `"margin"` keeps only what stands within that many yards of ground you can reach from the entrance marker, `"top"` leaves out everything above that height, `"skip": [<group>, ...]` leaves out whole groups, and `"crop": { "<group>": [<lowest y>, <highest y>] }` keeps one layer of a group. Lava is drawn where there is a floor under it, but routes never cross it.
- `"terrain": { "wdt": <file id>, "rooms": [...], "margin": 25 }` for a dungeon built on a terrain map. Each room is an area id, with an optional box `[min x, min z, max x, max z]` when one area id covers several rooms. Chunks that have a listed area id but fall outside every box go to the nearest room, or are left out with `"boxed": true`, which a large map needs. Only what stands within `margin` yards of ground you can reach from the entrance marker is kept.

`navRadius` is the clearance in yards that routes keep from walls. If narrow doors cut a dungeon into pieces, lower it and set `navCell`, the grid size of the walkable map (0.4 yards by default), as Shadowfang Keep does.

A stop's leg follows walkable ground and the water's surface. Where players dive or hop from ledge to ledge instead, give the stop `"via": [[x, y, z], ...]`: the line walks to the first point, goes straight from point to point, and walks on from the last. `"drop": [x, y, z]` is where players land after jumping down from a stop.

Mark a marker with `"approx": true` when no game data gives its position. The page then says "estimated spot".

## Accuracy

Room shapes come from the game files of the build named in each `dungeons/<id>.json`. Boss positions in every dungeon that is not new in Forever, and the doors where a dungeon has any, come from [AzerothCore](https://www.azerothcore.org) spawn data for game version 3.3.5, so they may differ in Forever. In Shadowfang Keep the bosses' old positions stand within 0.13 yards of the floors in Forever's files. Its "Courtyard ramp" route is open in those files, but no guide for Forever confirms it. In Blackrock Depths the old spawns also stand on Forever's floors, half of them within 0.08 yards; no guide we found gives turn-by-turn directions checked in Forever, so its legs follow the walkable ground in the game files between the stops the guides name. Lord Roccor and Fineous Darkvire patrol, so their markers are where they start. In Blackfathom Deeps the old spawns stand within 0.08 yards of Forever's floors (median); the guides name the stops but give no turn-by-turn directions, so the walking legs, the pillar hops and the dives are worked out from the game files. Lorgus Jett patrols there too. In Uldaman they stand within 0.05 yards (median), and the walking legs come from the game files as well. No guide for Forever describes the Altar of the Keepers, so its note tells how the room works in older versions of the game. The Ancient Stone Keeper patrols. In Gnomeregan they stand within 0.05 yards too (median), and the walking legs come from the game files. Viscous Fallout and the Dark Iron Ambassador patrol there, and the names of most small rooms and tunnels are ours. In Ragefire Chasm and The Stockade they stand within 0.06 yards (median), and the walking legs come from the game files. In The Stockade the guides say that Targorr the Dread can be in any of several cells, and they disagree on the cell of the rare Bruegal Ironknuckle, so both markers are only where the old data puts them. In Sunken Temple they stand within 0.03 yards (median), and the statues' numbers in that data run in the order the guides give for clicking them. No guide for Forever gives its turns: the way round the ring, the jump to the dragon floor and the jump to the pool follow a wiki page about the older game, checked against the game files. The Avatar of Hakkar's marker is the middle of his room. In Maraudon they stand within 0.08 yards (median). No guide for Forever gives its turns, so the walking legs, the jump down the waterfall and the jump from Princess Theradras to the river come from the game files, in the boss order one guide gives. Meshlok the Harvester and Rotgrip move around. In Dire Maul they stand within 0.05 yards (median). The guides we used for its turns were partly written from data of the older game, so the walking legs come from the game files. Guides name two of its jumps: from the entrance of the East wing into the Conservatory, and from Zevrim's altar into the pool. The third, off the bridge in the West wing, comes only from the game files, because no guide says how to get back down there. Pusillin's stops come from AzerothCore too, and Guard Fengus patrols. In Onyxia's Lair the old spawns of Onyxia and the Warders stand within 0.1 yards of Forever's floor, and the tank spot is an estimate from the guides. Excavation Site: Wetlands, Hall of Thanes, Ruins of Lordaeron, City of Dalaran, The Drowned City, Krol'dok Stronghold, Alcaz Prison, Blackmaw Hold, The Shaper's Terrace, The Barrow Deeps and Hyjal Summit are new in Forever and have no such data: their boss positions are estimates from the guides and the game's own rooms and terrain, and the page marks them "estimated spot". The entrances of Wetlands, The Shaper's Terrace and Hyjal Summit are estimates too. In The Barrow Deeps the guides give no positions at all: we matched each boss to a room by the guides' descriptions and the room names in the game files, and the turns come from the walkable ground in those files. In Hyjal Summit the way from the Ancient of Decay over the broken stone ring to the walled garden follows pictures from a raid video. The files hold the rocks on top of the waterfall but not the logs. In Hyjal Summit three arenas match pictures in the guides (Bandalar, Gharalis, Anara Chillwind), and the way to the Time-Lost Battalion is our reading of the land. Boss order and notes come from the guides listed under `sources` in the same file.

## Notice

This is a non-commercial fan project. It is not affiliated with or endorsed by Blizzard Entertainment. World of Warcraft and its dungeon geometry are the property of Blizzard Entertainment, Inc.
