// Stored reads for Babelfisch. Never start a harvest, stream a generated lens, mark
// something heard or contact a publisher. Recheck the owner for every reference.
import { db } from "./db";
import { searchStories } from "./search";
import { queue } from "./listen-routes";

type Pick = { title: string; href: string; detail: string; ref?: string };
type Story = { id: number; title: string; summary: string | null; body: string | null; name: string | null };
const clean = (s: unknown, length = 150) => typeof s === "string" ? s.replace(/\s+/g," ").trim().slice(0,length) : "";
const columns = `SELECT st.id, st.title, i.summary, i.body, s.name
  FROM stories st LEFT JOIN items i ON i.id=(
    SELECT id FROM items WHERE owner_id=st.owner_id AND story_id=st.id ORDER BY length(body) DESC,id DESC LIMIT 1
  ) LEFT JOIN sources s ON s.id=i.source_id AND s.owner_id=st.owner_id`;
function card(st:Story,de:boolean,full=false):Pick {
  const title=clean(st.title);
  const passage=clean(full ? st.body || st.summary : st.summary || st.body,full ? 2100 : 360);
  return {ref:"story/"+st.id, title, href:"/story/"+st.id, detail:[title,passage,st.name ? (de ? "Von " : "From ")+clean(st.name) : ""].filter(Boolean).join(". ")};
}
function item(owner:number,id:number,de:boolean,full=false) {
  const row=db.query(columns+" WHERE st.id=? AND st.owner_id=?").get(id,owner) as Story|null;
  return row ? card(row,de,full) : null;
}

export function babelfisch(owner:number,b:Record<string,unknown>) {
  const q=clean(b.query);
  const de=b.language==="de";
  let title="",items:Pick[]=[];
  switch (b.action) {
    case "edition": {
      const edition=db.query("SELECT id,day,slot FROM editions WHERE owner_id=? ORDER BY day DESC, CASE WHEN slot='evening' THEN 1 ELSE 0 END DESC LIMIT 1")
        .get(owner) as {id:number;day:string;slot:string}|null;
      if (!edition) return {speech:de?"Es gibt noch keine gespeicherte Ausgabe.":"There is no saved edition yet.",items};
      const rows=db.query(columns+" JOIN edition_items e ON e.story_id=st.id WHERE e.edition_id=? AND st.owner_id=? ORDER BY e.rank LIMIT 8").all(edition.id,owner) as Story[];
      const day=new Date(edition.day+"T12:00:00Z");
      const date=Number.isFinite(day.getTime()) ? day.toLocaleDateString(de?"de-DE":"en-US",
        {timeZone:"UTC",day:"numeric",month:"long",year:"numeric"}) : edition.day;
      title=de ? (edition.slot==="evening"?"Deine Abendausgabe vom ":"Deine Morgenausgabe vom ")+date :
        "Your "+edition.slot+" edition for "+date;
      items=rows.map(s=>card(s,de));
      break;
    }
    case "saved": {
      const rows=db.query(columns+" JOIN pins p ON p.story_id=st.id WHERE p.owner_id=? AND st.owner_id=? ORDER BY p.at DESC LIMIT 8").all(owner,owner) as Story[];
      items=rows.map(s=>card(s,de));
      title=de?"Deine Leseliste":"Your reading list";
      break;
    }
    case "search": {
      if (!q) return {speech:de?"Wonach soll ich in Peppermint suchen?":"What should I look for in Peppermint?",items};
      items=searchStories(owner,q,8).flatMap(h=>{
        const found=item(owner,h.story_id,de);
        return found ? [{...found, detail:clean(h.snippet.replace(/[\u0002\u0003]/g,""),360) || found.detail}] : [];
      });
      title=de?"Artikel in Peppermint":"Stories in Peppermint";
      break;
    }
    case "read": {
      const m=/^story\/([1-9]\d*)$/.exec(clean(b.ref));
      if (!m || !Number.isSafeInteger(Number(m[1]))) return null;
      const result=item(owner,Number(m[1]),de,true);
      return result ? {speech:result.detail.slice(0,600),items:[result]} : {speech:de?"Dieser Artikel ist nicht verfügbar.":"That story is unavailable.",items};
    }
    case "podcasts":
      title=de?"Deine Podcast-Warteschlange":"Your podcast queue";
      items=queue(owner).filter(e=>!q || (e.title+" "+e.show).toLowerCase().includes(q.toLowerCase())).slice(0,8).map(e=>({
        title:clean(e.title), detail:clean(e.title)+(de?" von ":" from ")+clean(e.show),
        ...(e.story_id?{ref:"story/"+e.story_id}:{}),href:e.story_id?"/story/"+e.story_id:"/listen"
      }));
      break;
    case "sources": {
      title=de?"Quellen, denen du folgst":"Sources you follow";
      // matched here: SQLite's lower() leaves Ü and every other non-ASCII letter as it is
      const rows=(db.query("SELECT name,kind FROM sources WHERE owner_id=? AND enabled=1 ORDER BY name").all(owner) as {name:string;kind:string}[])
        .filter(s=>s.name.toLowerCase().includes(q.toLowerCase())).slice(0,8);
      items=rows.map(s=>({title:clean(s.name),detail:clean(s.name)+", "+clean(s.kind),href:"/sources"}));
      break;
    }
    default: return null;
  }
  const n = Math.min(3,Math.max(1,Number.isInteger(b.count)?Number(b.count):3));
  const lead=items.slice(0,n).map((i,index)=>(de ? "Nummer "+(index+1)+", " : (index+1)+". ")+(b.excerpts===true?i.detail:i.title)).join(". ");
  return {speech:items.length ? (title+". "+lead+".").slice(0,850) : de ? "Ich habe in Peppermint keine passenden Einträge gefunden." : "I found no matching items in Peppermint.",items};
}
