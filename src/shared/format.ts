// Data written by tools/build-dungeon.ts and read by the viewer. All positions are yards, Y-up, app frame.
export type Vec3 = [number, number, number];

export interface Room { id: number; node: string; name: string; zone: string; center: Vec3; outside?: boolean /* behind the instance portal: not playable, left out of bounds */ }
export interface Zone { id: string; name: string; color: string }
export interface Marker { id: string; name: string; kind: 'boss' | 'rare' | 'npc' | 'entrance'; pos: Vec3; notes: string[]; approx?: boolean /* estimated: no game data gives the position */ }
export interface Stop {
  title: string; text: string; marker?: string; pos: Vec3; room: number;
  /** The leg that ends at this stop: indices into `points`, inclusive. */
  leg: [number, number];
  length: number; swim: number; rooms: number[];
  /** Where the player lands after jumping from this stop. The next leg starts there. */
  drop?: Vec3;
  /** Points of the leg to this stop that lie off the walkable map: a swim under water or hops between ledges. */
  via?: Vec3[];
}
export interface Route { id: string; name: string; note: string; points: Vec3[]; stops: Stop[] }
export interface Dungeon {
  id: string; name: string; subtitle: string; gameBuild: string; bounds: [Vec3, Vec3];
  zones: Zone[]; rooms: Room[]; water: Vec3[] /* min corners of game water tiles */; deepest?: number /* yards of water that still count as one pool, if more than the usual 40 */; portals: { a: number; b: number; center: Vec3 }[]; markers: Marker[]; routes: Route[];
  sources: { label: string; url: string }[];
}
