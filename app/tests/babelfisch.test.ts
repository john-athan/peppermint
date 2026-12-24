// Real route and credential exchange, in-memory feed, no scheduler or model.
process.env.PEPPERMINT_DB = ":memory:";
process.env.PEPPERMINT_NO_SCHEDULER = "1";
process.env.PORT = "0";
process.env.PEPPERMINT_ORIGIN = "http://localhost:4317";
process.env.PEPPERMINT_LLM = "off";
import { expect,test,afterAll } from "bun:test";
const { server,routes } = await import("../server/main");
const { db } = await import("../server/db");
const { createSession, COOKIE } = await import("../server/auth");
const origin = process.env.PEPPERMINT_ORIGIN;
const base = "http://localhost:"+server.port;
afterAll(()=>server.stop(true));

test("an explicitly paired Babelfisch reads only this reader’s stored material",async()=>{
  for (const owner of [1,2]) {
    const title=owner===1?"Oranges":"Private";
    db.query("INSERT INTO users(id,name,created_at) VALUES (?,?,1)").run(owner,title);
    db.query("INSERT INTO stories(id,owner_id,title,first_at,last_at) VALUES(?,?,?,1,1)").run(owner,owner,title);
    db.query("INSERT INTO editions(id,owner_id,slot,day,created_at,updated_at) VALUES(?,?,'morning','2026-12-22',1,1)").run(owner,owner);
    db.query("INSERT INTO edition_items(edition_id,story_id,rank,score,reasons,added_at) VALUES(?,?,1,1,'{}',1)").run(owner,owner);
    db.query("INSERT INTO sources(id,owner_id,kind,name,config,created_at) VALUES(?,?,'rss',?,'{\"private\":\"hidden-source-config\"}',1)").run(owner,owner,title);
    db.query("INSERT INTO items(owner_id,source_id,ext_id,title,summary,body,published_at,fetched_at,story_id) VALUES(?,?,'x',?,'Fresh',?,1,1,?)").run(owner,owner,title,title+" are ripe in the valley.",owner);
    db.query("INSERT INTO pins(owner_id,story_id,at) VALUES (?,?,1)").run(owner,owner);
  }
  const cookie=COOKIE+"="+await createSession(1);
  const post=(path:string,data:unknown,token?:string)=>fetch(base+path,{method:"POST",headers:{"content-type":"application/json",...(token?{authorization:"Bearer "+token}:{cookie,origin})},body:JSON.stringify(data)});
  const pair=await (await post("/api/devices/pair?kind=babelfisch",{})).json() as any;
  const claim=await post("/api/devices/claim",{code:pair.code,name:"Babelfisch",kind:"babelfisch"});
  expect(claim.status).toBe(200);
  const {token,deviceId}=await claim.json() as any;
  expect(routes.filter(r=>r.scope==="babelfisch").map(r=>r.path)).toEqual(["/api/babelfisch/read"]);
  const read=(action:string,extra={})=>post("/api/babelfisch/read",{action,...extra},token);
  for (const action of ["edition","saved","sources","search"]) {
    const r=await read(action, action==="search"?{query:"oranges"}:{});
    expect(r.status).toBe(200);
    const s=await r.text();
    expect(s).toContain("Oranges");
    expect(s).not.toContain("Private");
    expect(s).not.toContain("hidden-source-config");
  }
  expect(await (await read("read",{ref:"story/1"})).text()).toContain("ripe in the valley");
  expect(await (await read("read",{ref:"story/2"})).text()).not.toContain("Private");
  const german=async(action:string,extra={})=>(await (await read(action,{language:"de",...extra})).json()) as {speech:string};
  const edition=await german("edition",{excerpts:true});
  expect(edition.speech).toContain("Morgenausgabe vom 22. Dezember 2026");
  expect(edition.speech).toContain("Oranges. Fresh. Von Oranges");
  expect((await german("saved")).speech).toContain("Deine Leseliste");
  expect((await german("search",{query:"missing"})).speech).toContain("keine passenden");
  expect((await german("read",{ref:"story/2"})).speech).toBe("Dieser Artikel ist nicht verfügbar.");
  expect((await (await read("edition",{language:"xx"})).text())).toContain("Your morning edition");
  expect((await read("podcasts")).status).toBe(200);
  expect((await read("delete")).status).toBe(400);
  db.query("INSERT INTO sources(owner_id,kind,name,config,created_at) VALUES(1,'rss','Über Land','{}',1)").run();
  expect((await german("sources",{query:"über"})).speech).toContain("Über Land");
  // a chunked body names no length, so only counting the bytes can stop it
  const big=new ReadableStream({start(c){ c.enqueue(new TextEncoder().encode(JSON.stringify({action:"saved",query:"x".repeat(8000)}))); c.close(); }});
  expect((await fetch(base+"/api/babelfisch/read",{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+token},body:big})).status).toBe(413);
  const headers={authorization:"Bearer "+token};
  for (const path of ["/api/listen","/api/edition","/api/listen/queue","/api/stories/1"]) {
    expect((await fetch(base+path,{headers})).status).toBe(401);
  }
  expect((await post("/api/edition/rebuild",{},token)).status).toBe(401);
  await fetch(base+"/api/devices/"+deviceId,{method:"DELETE", headers:{cookie,origin}});
  expect((await read("edition")).status).toBe(401);
});
