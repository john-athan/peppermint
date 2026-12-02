// The outlines for map charts (shared/geo.ts), loaded once, the first time a page shows a map.
import { api } from "./api";
import type { Geo } from "../../shared/geo";

let pending: Promise<Geo> | null = null;
export const loadGeo = () => pending ??= api<Geo>("/api/geo").catch(e => { pending = null; throw e; });
