# holomaps

Second-monitor dungeon maps for World of Warcraft: Forever tanks. Each dungeon is a translucent 3D hologram seen from outside, with coloured areas, boss markers and a glowing route line that you step through stop by stop.

So far: **Wailing Caverns**. More dungeons are on the way.

## Run it

Needs Node 26 (see `.node-version`).

```sh
npm ci
npm run dev      # dev server
npm run build    # type check, then static site in dist/
```

`?d=<dungeon-id>` picks a dungeon and `#<route>/<stop>` links to a stop.

**Edit route** in the viewer lets you draw your own route: shift-click the floor to add a stop. The line follows walkable ground, and Export downloads it as JSON to add to the dungeon's config.

## Add or change a dungeon

```sh
npm run dungeon wailing-caverns
```

This reads `dungeons/<id>.json` (room names, colours, markers, routes), downloads the game files it needs from [wago.tools](https://wago.tools) into `raw/`, and writes `public/dungeons/<id>/`:

- `mesh.glb`: the simplified cave shell, one node per room
- `navmesh.bin`: the walkable surface that routes are traced on
- `dungeon.json`: rooms, markers and finished routes

It exits with an error and a list of problems if a route leg doesn't connect, a jump is blocked by rock, or a marker is not on a floor.

Only dungeons stored as a single building model (WMO) work today. Dungeons built on terrain maps, such as Shadowfang Keep and the Deadmines, need a terrain loader first.

## Accuracy

Room shapes come from the game files of the build named in each `dungeons/<id>.json`. Boss positions come from [AzerothCore](https://www.azerothcore.org) spawn data for game version 3.3.5, so they may differ in Forever. Boss order and notes come from the guides listed under `sources` in the same file.

## Notice

This is a non-commercial fan project. It is not affiliated with or endorsed by Blizzard Entertainment. World of Warcraft and its dungeon geometry are the property of Blizzard Entertainment, Inc.
