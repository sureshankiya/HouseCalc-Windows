/** Families of member kinds, as the 3D model, load path, frame, plans and sections read them. */
import type { MemberSpec } from "@/engine/project/schema";

type Kind = MemberSpec["kind"];
type Of<T extends MemberSpec, K extends Kind> = Extract<T, { kind: K }>;
const kinds = <K extends Kind>(...k: K[]): ReadonlySet<Kind> => new Set<Kind>(k);

type BeamKind = "beam" | "steelBeam" | "concreteBeam";
type PostKind = "post" | "steelColumn" | "concreteColumn";
type TrussKind = "truss" | "woodTruss" | "steelTruss";
type AreaKind = "joist" | "ijoist" | "ceilingJoist" | "rafter" | "concreteSlab" | "purlin" | TrussKind;
type WallKind = "wall" | "shearWall" | "masonryWall" | "cfsWall";

export const BEAMS = kinds<BeamKind>("beam", "steelBeam", "concreteBeam");
export const POSTS = kinds<PostKind>("post", "steelColumn", "concreteColumn");
export const TRUSSES = kinds<TrussKind>("truss", "woodTruss", "steelTruss");
/** framing drawn as an area: one piece at each spacing, or a slab, spanning one way */
export const AREAS = kinds<AreaKind>(
  "joist",
  "ijoist",
  "ceilingJoist",
  "rafter",
  "truss",
  "woodTruss",
  "steelTruss",
  "concreteSlab",
  "purlin",
);
export const ROOF = kinds("rafter", "truss", "woodTruss", "steelTruss", "purlin");
export const FLOORS = kinds("joist", "ijoist", "concreteSlab");
export const WALLS = kinds<WallKind>("wall", "shearWall", "masonryWall", "cfsWall");
/** drawn from their base up to what is above them */
export const STANDING: ReadonlySet<Kind> = new Set([...POSTS, ...WALLS]);
/** areas on the ground: nothing is supported by them and nothing supports them but the soil */
export const ON_GRADE = kinds("slabOnGrade", "crawlSpace");

export const isBeam = <T extends MemberSpec>(m: T): m is Of<T, BeamKind> => BEAMS.has(m.kind);
export const isPost = <T extends MemberSpec>(m: T): m is Of<T, PostKind> => POSTS.has(m.kind);
export const isTruss = <T extends MemberSpec>(m: T): m is Of<T, TrussKind> => TRUSSES.has(m.kind);
export const isArea = <T extends MemberSpec>(m: T): m is Of<T, AreaKind> => AREAS.has(m.kind);
