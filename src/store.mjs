import {repairText} from './repair-text.mjs';
import {isTestFixture,collectionExcluded,collectionKey,DEMO_DESCRIPTIONS} from '../public/result-view.mjs';
import {randomUUID} from 'node:crypto';
import {PROJECT_CONTEXT} from './research.mjs';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const REVIEW_STATES = ['New', 'Under Review', 'Approved', 'Rejected', 'Implemented'];
export class LibraryStore {
  constructor(file) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    // A library may be missing either table. One backup protects both upgrades.
    this.backupBefore(file, 'video_notes', 'post_checks', 'availability');
    this.db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS videos (
        id TEXT PRIMARY KEY, url TEXT NOT NULL, title TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
        available_at INTEGER NOT NULL DEFAULT 0, error TEXT, result_json TEXT,
        review_status TEXT NOT NULL DEFAULT 'New', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
      -- A receipt keeps a confirmed Personafy copy out of active work after a reimport.
      CREATE TABLE IF NOT EXISTS verified_personafy(id TEXT PRIMARY KEY,checked INTEGER NOT NULL,bytes INTEGER NOT NULL);
      -- Keep a single schedule per link, without storing page contents or signed image URLs.
      CREATE TABLE IF NOT EXISTS availability(id TEXT PRIMARY KEY, since INTEGER, step INTEGER, next INTEGER, reason TEXT);
      CREATE TABLE IF NOT EXISTS post_checks(id TEXT PRIMARY KEY, state TEXT NOT NULL, checked INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS memberships (
        video_id TEXT NOT NULL REFERENCES videos(id), name TEXT NOT NULL,
        PRIMARY KEY(video_id,name));
      CREATE TABLE IF NOT EXISTS imports (
        hash TEXT PRIMARY KEY, filename TEXT NOT NULL, imported_at INTEGER NOT NULL,
        added INTEGER NOT NULL, existing INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS export_presence (video_id TEXT PRIMARY KEY REFERENCES videos(id), september INTEGER NOT NULL, october INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS collection_exclusions(name_key TEXT PRIMARY KEY,name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS research_overrides(video_id TEXT PRIMARY KEY REFERENCES videos(id));
      CREATE TABLE IF NOT EXISTS reference_history(video_id TEXT PRIMARY KEY REFERENCES videos(id),previous_result_json TEXT,at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS project_details(project_id TEXT PRIMARY KEY,description TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS projects(id TEXT PRIMARY KEY,name TEXT NOT NULL,name_key TEXT NOT NULL UNIQUE,description TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,aliases_json TEXT NOT NULL DEFAULT '[]');
      CREATE TABLE IF NOT EXISTS project_settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS project_combinations(id TEXT PRIMARY KEY,project_id TEXT NOT NULL,fingerprint TEXT NOT NULL,sources_json TEXT NOT NULL,plans_json TEXT NOT NULL,usage_json TEXT,created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS project_rechecks(video_id TEXT NOT NULL REFERENCES videos(id),project_id TEXT NOT NULL,fingerprint TEXT NOT NULL,result_json TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(video_id,project_id,fingerprint));
      CREATE TABLE IF NOT EXISTS manual_projects(video_id TEXT PRIMARY KEY REFERENCES videos(id),project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,application TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS scheduled_checks(id INTEGER PRIMARY KEY,kind TEXT NOT NULL,result_json TEXT NOT NULL,at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY, video_id TEXT, action TEXT NOT NULL, detail TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS coachlab_sends(video_id TEXT PRIMARY KEY REFERENCES videos(id),url TEXT NOT NULL,status TEXT NOT NULL,reason TEXT,at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS reference_handoffs(code TEXT PRIMARY KEY,record_json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS destination_feedback(video_id TEXT NOT NULL,destination TEXT NOT NULL,action TEXT NOT NULL,reason TEXT,example TEXT,at INTEGER NOT NULL,PRIMARY KEY(video_id,destination));
      CREATE TABLE IF NOT EXISTS project_profiles(project_id TEXT PRIMARY KEY,what TEXT NOT NULL DEFAULT '',uses TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS media_cleanup(video_id TEXT PRIMARY KEY,freed_bytes INTEGER NOT NULL,at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS video_notes(video_id TEXT PRIMARY KEY,file_hash TEXT NOT NULL,model TEXT NOT NULL,notes_json TEXT NOT NULL,at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS project_apply_plans(project_id TEXT NOT NULL,video_id TEXT NOT NULL,plan_json TEXT NOT NULL,usage_json TEXT,created_at INTEGER NOT NULL,PRIMARY KEY(project_id,video_id));
    `);
    this.transaction(()=>{if(!this.db.prepare("SELECT 1 FROM project_settings WHERE key='seeded'").get()){for(const name of ['Pennywise','Personafy','Tech','Dev Squad AI','Sims 4 Upgrades'])this.saveProject({name,description:PROJECT_CONTEXT[name]});this.db.prepare("INSERT INTO project_settings VALUES('seeded','1')").run();}if(!this.db.prepare("SELECT 1 FROM project_settings WHERE key='exclusions_seeded'").get()){this.db.prepare("INSERT OR IGNORE INTO collection_exclusions VALUES('reference','reference')").run();this.db.prepare("INSERT INTO project_settings VALUES('exclusions_seeded','1')").run();}});
    this.migrateDemoDescriptions();
  }
  // Copies an existing library to the backups folder once, before a new table is added to it.
  backupBefore(file, ...tables) {
    const has = name => this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    const table=tables.find(name=>!has(name));
    if (file === ':memory:' || !has('videos') || !table) return;
    const folder = join(dirname(file), 'backups'); mkdirSync(folder, { recursive: true });
    this.db.prepare('VACUUM INTO ?').run(join(folder, `before-${table}-${Date.now()}.sqlite`));
  }
  // Puts finished posts back in line. Each keeps its saved result until a new one replaces it.
  // Finished posts chosen for re-sorting wait in the queue. Their earlier status is saved, so a stopped run or a restart can put them back.
  requeueFinished(ids){this.transaction(()=>{const waiting=this.setting('resort_waiting',{});for(const id of ids){const before=this.db.prepare('SELECT status,updated_at FROM videos WHERE id=?').get(id);if(before)waiting[id]={status:before.status,at:before.updated_at};}this.setSetting('resort_waiting',waiting);for(const id of ids)if(!this.db.prepare("UPDATE videos SET status='pending',attempts=0,available_at=0,error=NULL,updated_at=? WHERE id=? AND status IN ('completed','needs_analysis')").run(Date.now(),id).changes)throw Error('A finished post changed. Preview again.');});}
  // Only posts still waiting are put back; a post that was re-sorted or that failed keeps its new status.
  restoreUnfinished(){this.transaction(()=>{const waiting=this.setting('resort_waiting',{});if(!Object.keys(waiting).length)return;for(const [id,before] of Object.entries(waiting))this.db.prepare("UPDATE videos SET status=?,attempts=0,available_at=0,error=NULL,updated_at=? WHERE id=? AND status IN ('pending','retry_wait')").run(before.status,before.at,id);this.setSetting('resort_waiting',{});});}
  // What Gemini saw in each video. Found by post, or by the exact same file saved under another post.
  videoNotes(videoId,hash=''){const row=this.db.prepare('SELECT * FROM video_notes WHERE video_id=? OR file_hash=? ORDER BY video_id=? DESC LIMIT 1').get(videoId,hash,videoId);return row?{model:row.model,notes:JSON.parse(row.notes_json),at:row.at}:null;}
  saveVideoNotes({videoId,hash,model,notes,at=Date.now()}){this.db.prepare('INSERT OR REPLACE INTO video_notes VALUES(?,?,?,?,?)').run(videoId,hash,model,JSON.stringify(notes),at);}
  logEvent(videoId,action,detail,at=Date.now()){this.db.prepare('INSERT INTO events(video_id,action,detail,at) VALUES(?,?,?,?)').run(videoId,action,String(detail).slice(0,500),at);}
  setting(key,fallback){const row=this.db.prepare('SELECT value FROM project_settings WHERE key=?').get(key);return row?JSON.parse(row.value):fallback;}
  setSetting(key,value){this.db.prepare('INSERT OR REPLACE INTO project_settings VALUES(?,?)').run(key,JSON.stringify(value));}
  // How long each step took for the posts of the last run. Kept as one small setting, so no new table is needed.
  startStepTimes(run){this.setSetting('last-run-timings',{run,posts:{}});}
  addStepTimes(videoId,times){const saved=this.setting('last-run-timings',{run:null,posts:{}});saved.posts[videoId]={...saved.posts[videoId],...times};this.setSetting('last-run-timings',saved);}
  stepTimes(run){const saved=this.setting('last-run-timings',{run:null,posts:{}});return saved.run===run?saved.posts:{};}
  logCheck(kind,result,at=Date.now()){this.db.prepare('INSERT INTO scheduled_checks(kind,result_json,at) VALUES(?,?,?)').run(kind,JSON.stringify(result),at);}
  checkLogs(kind,limit=10){return this.db.prepare('SELECT result_json,at FROM scheduled_checks WHERE kind=? ORDER BY id DESC LIMIT ?').all(kind,limit).map(r=>({...JSON.parse(r.result_json),at:r.at}));}
  combinations(){return this.db.prepare('SELECT * FROM project_combinations ORDER BY created_at DESC,rowid DESC').all().map(r=>({id:r.id,projectId:r.project_id,fingerprint:r.fingerprint,sources:JSON.parse(r.sources_json),plans:JSON.parse(r.plans_json),usage:r.usage_json?JSON.parse(r.usage_json):null,createdAt:r.created_at,verification:'NOT VERIFIED'}));}
  saveCombination({projectId,fingerprint,sources,plans,usage}){this.db.prepare('INSERT INTO project_combinations VALUES(?,?,?,?,?,?,?)').run(randomUUID(),projectId,fingerprint,JSON.stringify(sources),JSON.stringify(plans),usage?JSON.stringify(usage):null,Date.now());}
  migrateDemoDescriptions(){this.transaction(()=>{if(this.db.prepare("SELECT 1 FROM project_settings WHERE key='demo_descriptions'").get())return;for(const project of this.projects())if(Object.hasOwn(DEMO_DESCRIPTIONS,project.name)){this.db.prepare('INSERT OR IGNORE INTO project_details VALUES(?,?)').run(project.id,project.description);this.db.prepare('UPDATE projects SET description=? WHERE id=?').run(DEMO_DESCRIPTIONS[project.name],project.id);}this.db.prepare("INSERT INTO project_settings VALUES('demo_descriptions','1')").run();});}
  excludedCollections(){return this.db.prepare('SELECT name FROM collection_exclusions ORDER BY name').all().map(r=>r.name);}
  setCollectionExcluded(name,excluded){if(typeof name!=='string'||!name.trim()||name.length>300||typeof excluded!=='boolean')throw Error('Choose a collection and whether to exclude it.');if(excluded)this.db.prepare('INSERT OR REPLACE INTO collection_exclusions VALUES(?,?)').run(collectionKey(name),name.trim());else this.db.prepare('DELETE FROM collection_exclusions WHERE name_key=?').run(collectionKey(name));if(!excluded)for(const v of this.list())if(v.status==='skipped'&&v.result?.skipReason==='excluded_collection'&&!this.isExcluded(v))this.db.prepare("UPDATE videos SET status='pending',attempts=0,available_at=0,error=NULL WHERE id=?").run(v.id);return this.excludedCollections();}
  isExcluded(video){return collectionExcluded(video,this.excludedCollections());}
  overrideReference(id){const v=this.get(id);if(!v)throw Error('Post not found.');if(v.status==='running')throw Error('Wait for the current video to finish.');this.transaction(()=>{this.db.prepare('INSERT OR IGNORE INTO research_overrides VALUES(?)').run(id);this.db.prepare("UPDATE videos SET status='pending',attempts=0,available_at=0,error=NULL,updated_at=? WHERE id=?").run(Date.now(),id);});}
  projects(){const profiles=this.projectProfiles();return this.db.prepare('SELECT * FROM projects ORDER BY rowid').all().map(p=>({...p,enabled:Boolean(p.enabled),aliases:JSON.parse(p.aliases_json),technicalDescription:this.db.prepare('SELECT description FROM project_details WHERE project_id=?').get(p.id)?.description||'',profile:profiles[p.id]||null,aliases_json:undefined}));}
  activeProjects(){return this.projects().filter(p=>p.enabled);}
  // The two editable boxes: what this project is and what it already uses.
  projectProfiles(){return Object.fromEntries(this.db.prepare('SELECT project_id,what,uses FROM project_profiles').all().map(r=>[r.project_id,{what:r.what,uses:r.uses}]));}
  saveProjectProfile(id,what,uses){if(!this.projects().some(p=>p.id===id))throw Error('Project not found.');const profile={what:String(what||'').trim().slice(0,3000),uses:String(uses||'').trim().slice(0,3000)};this.db.prepare('INSERT INTO project_profiles VALUES(?,?,?) ON CONFLICT(project_id) DO UPDATE SET what=excluded.what,uses=excluded.uses').run(id,profile.what,profile.uses);return profile;}
  saveProject({id,name,description,enabled=true}){
    if(typeof name!=='string'||!name.trim()||name.trim().length>80||name.trim().toLowerCase()==='new ideas'||typeof description!=='string'||!description.trim()||description.trim().length>3000||typeof enabled!=='boolean')throw Error('Enter a project name (up to 80 characters) and description (up to 3000 characters).');
    name=name.trim();description=description.trim();const old=id?this.projects().find(p=>p.id===id):null;if(id&&!old)throw Error('Project not found.');
    if(this.projects().some(p=>p.id!==id&&p.name.toLowerCase()===name.toLowerCase()))throw Error('That project name already exists.');
    const aliases=old?[...new Set([...old.aliases,old.name])]:[];id=id||randomUUID();
    this.db.prepare('INSERT INTO projects VALUES(?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,name_key=excluded.name_key,description=excluded.description,enabled=excluded.enabled,aliases_json=excluded.aliases_json').run(id,name,name.toLowerCase(),description,Number(enabled),JSON.stringify(aliases));return this.projects().find(p=>p.id===id);
  }
  deleteProject(id,confirmed){if(confirmed!==true)throw Error('Confirm deletion first.');if(!this.db.prepare('DELETE FROM projects WHERE id=?').run(id).changes)throw Error('Project not found.');}
  hasProjectRecheck(videoId,projectId,fingerprint){return Boolean(this.db.prepare('SELECT 1 FROM project_rechecks WHERE video_id=? AND project_id=? AND fingerprint=?').get(videoId,projectId,fingerprint));}
  saveProjectRecheck(videoId,project,fingerprint,analysis){return this.transaction(()=>{const video=this.get(videoId);if(!video?.result)throw Error('Saved result is unavailable.');const recs=(video.result.recommendations||[]).filter(r=>r.projectId!==project.id&&!( !r.projectId&&[project.name,...project.aliases].includes(r.project)));const replacements=analysis.recommendations.filter(r=>r.project===project.name).map(r=>({...r,projectId:project.id}));video.result.recommendations=[...recs,...replacements];this.db.prepare("UPDATE videos SET result_json=?,review_status='New' WHERE id=?").run(JSON.stringify(video.result),videoId);this.db.prepare('INSERT INTO project_rechecks VALUES(?,?,?,?,?)').run(videoId,project.id,fingerprint,JSON.stringify(analysis),Date.now());});}
  moveToProject(id,projectId){const video=this.get(id),project=this.projects().find(p=>p.id===projectId);if(!video?.result?.summary||!project)throw Error('Choose a saved result and project.');if(video.status==='running')throw Error('Wait for this video to finish.');const application=video.result.recommendations?.find(r=>r.project==='New ideas')?.application||video.result.summary;this.db.prepare('INSERT OR REPLACE INTO manual_projects VALUES(?,?,?)').run(id,projectId,application);}
  // Save judged claim labels without changing the overall saved result. Claims that
  // were not checked keep their "NOT VERIFIED" status.
  updateClaims(id,checked){const video=this.get(id);if(!video?.result)throw Error('Saved result is unavailable.');this.transaction(()=>{const list=Array.isArray(video.result.claims)?video.result.claims:[];for(const entry of Array.isArray(checked)?checked:[]){const index=list.findIndex(item=>(typeof item==='string'?item:item?.claim)===entry.claim);const merged={...(typeof list[index]==='object'?list[index]:{}),claim:entry.claim,status:entry.status,reason:entry.reason,sources:entry.sources,checkedAt:entry.checkedAt,method:entry.method};if(index>=0)list[index]=merged;else list.push(merged);}video.result.claims=list;video.result.claimsCheckedAt=Date.now();video.result.verification='NOT VERIFIED';this.db.prepare('UPDATE videos SET result_json=?,updated_at=? WHERE id=?').run(JSON.stringify(video.result),Date.now(),id);});}
  applyManual(id,result){const choice=this.db.prepare('SELECT * FROM manual_projects WHERE video_id=?').get(id);const project=choice&&this.projects().find(p=>p.id===choice.project_id);if(!project||!result)return result;/* The owner's choice settles a post that needed review. */const {needsReview,...settled}=result;return {...settled,recommendations:[...(result.recommendations||[]).filter(r=>r.project!=='New ideas'&&r.projectId!==project.id&&r.project!==project.name),{projectId:project.id,project:project.name,application:choice.application,manual:true}]};}
  setExportPresence(september,october){return this.transaction(()=>{for(const v of this.list())this.db.prepare('INSERT OR REPLACE INTO export_presence VALUES(?,?,?)').run(v.id,Number(september.has(v.id)),Number(october.has(v.id)));});}
  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const value = fn(); this.db.exec('COMMIT'); return value; }
    catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }
  import(items, { hash, filename = 'export', now = Date.now() } = {}) {
    return this.transaction(() => {
      const previous = hash && this.db.prepare('SELECT * FROM imports WHERE hash=?').get(hash);
      if (previous) return { added: 0, existing: items.length, repeatedExport: true };
      let added = 0, existing = 0;
      for (const item of items) {
        const got = this.db.prepare('INSERT OR IGNORE INTO videos(id,url,title,created_at,updated_at) VALUES(?,?,?,?,?)')
          .run(item.shortcode, item.url, repairText(item.title) || 'Instagram video', now, now);
        if (got.changes) added++; else existing++;
        for (const name of item.collections || []) {
          this.db.prepare('INSERT OR IGNORE INTO memberships(video_id,name) VALUES(?,?)').run(item.shortcode, name);
        }
      }
      if (hash) this.db.prepare('INSERT INTO imports VALUES(?,?,?,?,?)').run(hash, filename, now, added, existing);
      return { added, existing, repeatedExport: false };
    });
  }
  // Posts that left this tool: sent to CoachLab, copied to Personafy, or hidden by the owner. A choice in "sent-choices" wins.
  sentMap(){
    const map=new Map(),add=(id,to,at)=>{const old=map.get(id);map.set(id,{to:old?old.to+' and '+to:to,at:Math.max(at||0,old?.at||0)});};
    for(const row of this.db.prepare("SELECT code,json_extract(record_json,'$.savedAt') AS saved FROM reference_handoffs WHERE json_extract(record_json,'$.status')='Done'").all())add(row.code,'Personafy',Date.parse(row.saved));
    for(const row of this.db.prepare("SELECT video_id,at FROM coachlab_sends WHERE status='sent'").all())add(row.video_id,'CoachLab',row.at);
    for(const [id,choice] of Object.entries(this.setting('sent-choices',{})))if(choice.action==='hide')map.set(id,{to:'hidden',at:choice.at});else map.delete(id);
    return map;
  }
  // 'back' shows a sent post here again, 'hide' removes one without sending it, null forgets the choice.
  setSentChoice(id,action,at=Date.now()){const choices=this.setting('sent-choices',{});if(action)choices[id]={action,at};else if(!choices[id])return;else delete choices[id];this.setSetting('sent-choices',choices);}
  // Trash hides the post without changing its files, results or previous queue state.
  postChecks() {
    return this.db.prepare(`WITH flagged AS (
      SELECT id FROM videos WHERE title LIKE 'Page not found%Instagram' OR error='POST_UNAVAILABLE' OR error LIKE '%no longer on Instagram%'
      UNION SELECT code FROM reference_handoffs WHERE json_extract(record_json,'$.reason') LIKE '%no longer on Instagram%'
        OR json_extract(record_json,'$.reason') LIKE '%Instagram redirected%'
        OR json_extract(record_json,'$.reason') LIKE '%Instagram shows an unavailable page%'
        OR json_extract(record_json,'$.reason') LIKE '%Instagram shows a private account%'
        OR json_extract(record_json,'$.reason') LIKE '%explicitly reported this post removed%'
      UNION SELECT id FROM post_checks
    )
    SELECT f.id,coalesce(v.title,json_extract(h.record_json,'$.caption'),f.id) title,
      coalesce(c.state,'review') state,c.checked,a.since,a.step,a.next,a.reason
      FROM flagged f LEFT JOIN videos v ON v.id=f.id LEFT JOIN post_checks c ON c.id=f.id
      LEFT JOIN reference_handoffs h ON h.code=f.id
      LEFT JOIN availability a ON a.id=f.id
      WHERE f.id NOT IN (SELECT id FROM verified_personafy)
      ORDER BY coalesce(c.checked,0),f.id`).all();
  }
  // Check one row before saving so a manual decision always wins a race.
  checkStamp(id){
    return this.db.prepare('SELECT state,checked FROM post_checks WHERE id=?').get(id);
  }
  setPostCheck(id,state,now=Date.now()) {
    this.db.prepare('DELETE FROM availability WHERE id=?').run(id);
    this.db.prepare('INSERT OR REPLACE INTO post_checks VALUES(?,?,?)').run(id,state,now);
  }
  // Save links independently of analysis. Never remove an exclusion or invent a summary.
  organize(ids,destination){
    if(!Array.isArray(ids)||!ids.length||ids.length>100||ids.some(id=>typeof id!=='string'||!/^[A-Za-z0-9_-]+$/.test(id)))throw Error('Choose 1 to 100 posts.');
    const chosen=[...new Set(ids)];
    const options=['trash','clear','food','coachlab',...this.activeProjects().map(p=>'project:'+p.id)];
    if(!options.includes(destination))throw Error('Choose an active destination.');
    this.transaction(()=>{
      const files=new Map(Object.entries(this.setting('library-files',{})));
      for(const id of chosen){
        const video=this.get(id);
        if(!video||video.status==='running'||isTestFixture(video))throw Error('Selection changed. Refresh and try again.');
        if(destination==='trash')this.setPostCheck(id,'trash');
        else if(destination==='clear')files.delete(id);
        else files.set(id,destination);
      }
      this.setSetting('library-files',Object.fromEntries(files));
      this.setSetting('personafy-waiting',this.setting('personafy-waiting',[]).filter(id=>!chosen.includes(id)));
    });
    return chosen.length;
  }
  // Only an explicit owner choice can hide an unconfirmed handoff. Keep files for Restore.
  trashHandoffs(ids) {
    if(!Array.isArray(ids)||!ids.length||ids.some(id=>typeof id!=='string'||!/^[A-Za-z0-9_-]{1,64}$/.test(id)))
      throw Error('Select unsent handoff posts first.');
    const chosen=[...new Set(ids)];
    this.transaction(()=>{
      const eligible=this.db.prepare(`SELECT 1 FROM reference_handoffs h LEFT JOIN videos v ON v.id=h.code
        WHERE h.code=? AND json_extract(h.record_json,'$.status') IN ('Failed','Incomplete')
        AND coalesce(v.status,'')!='running' AND h.code NOT IN (SELECT id FROM post_checks WHERE state IN ('trash','private','archived'))`);
      if(chosen.some(id=>!eligible.get(id)))throw Error('The handoff list changed. Refresh and choose unsent posts again.');
      for(const id of chosen)this.setPostCheck(id,'trash');
      // Restoring a post must not silently restart an old send.
      this.setSetting('personafy-waiting',this.setting('personafy-waiting',[]).filter(id=>!chosen.includes(id)));
    });
    return chosen.length;
  }
  restorePost(id) {
    // Restored posts stay visible until another deliberate verification.
    if(!this.db.prepare("UPDATE post_checks SET state='restored',checked=? WHERE id=? AND state IN ('trash','private','archived')").run(Date.now(),id).changes)throw Error('Choose a hidden post to restore.');
    this.db.prepare('DELETE FROM availability WHERE id=?').run(id);
  }
  // Verification can revisit hidden rows without putting them back into active queues.
  checkVideo(id){
    return this.db.prepare("SELECT id,status,title,url FROM videos WHERE id=? AND id NOT IN (SELECT id FROM verified_personafy)").get(id);
  }
  list() {
    const sent=this.sentMap();
    const memberships = this.db.prepare('SELECT video_id,name FROM memberships ORDER BY name').all();
    const grouped = new Map();
    for (const item of memberships) { if (!grouped.has(item.video_id)) grouped.set(item.video_id,[]); grouped.get(item.video_id).push(item.name); }
    // Fetch the per-video flags once instead of running two queries for every row.
    const overrides = new Set(this.db.prepare('SELECT video_id FROM research_overrides').all().map(row => row.video_id));
    const september = new Set(this.db.prepare('SELECT video_id FROM export_presence WHERE september=1 AND october=0').all().map(row => row.video_id));
    return this.db.prepare("SELECT * FROM videos WHERE id NOT IN (SELECT id FROM post_checks WHERE state IN ('trash','private','archived')) AND id NOT IN (SELECT id FROM verified_personafy) ORDER BY created_at DESC,id").all().map(row => ({
      ...row, title: repairText(row.title)||'Instagram video', sentTo: sent.get(row.id)||null, researchOverride: overrides.has(row.id), septemberOnly: september.has(row.id), result: row.result_json ? this.applyManual(row.id,JSON.parse(row.result_json)) : null, result_json: undefined,
      collections: grouped.get(row.id) || []
    }));
  }
  get(id) {
    const row=this.db.prepare("SELECT * FROM videos WHERE id=? AND id NOT IN (SELECT id FROM post_checks WHERE state IN ('trash','private','archived')) AND id NOT IN (SELECT id FROM verified_personafy)").get(id);
    return row && {...row,title:repairText(row.title)||'Instagram video',sentTo:this.sentMap().get(row.id)||null,researchOverride:Boolean(this.db.prepare('SELECT 1 FROM research_overrides WHERE video_id=?').get(row.id)),result:row.result_json?this.applyManual(row.id,JSON.parse(row.result_json)):null,result_json:undefined,
      collections:this.db.prepare('SELECT name FROM memberships WHERE video_id=? ORDER BY name').all(id).map(x=>x.name)};
  }
  claim(now = Date.now(), allowedIds = undefined) {
    return this.transaction(() => {
      const candidates = this.db.prepare("SELECT * FROM videos WHERE id NOT IN (SELECT id FROM post_checks WHERE state IN ('trash','private','archived')) AND id NOT IN (SELECT id FROM verified_personafy) AND status IN ('pending','retry_wait') AND available_at <= ? ORDER BY created_at,id").all(now);
      const row = candidates.find(x => !allowedIds || allowedIds.has(x.id));
      if (!row) return undefined;
      this.db.prepare("UPDATE videos SET status='running',attempts=attempts+1,updated_at=?,error=NULL WHERE id=?").run(now, row.id);
      return this.get(row.id);
    });
  }
  finish(id, { status, result }, now = Date.now()) {
    if(result?.skipReason==='visual_reference')this.db.prepare('INSERT OR IGNORE INTO reference_history VALUES(?,?,?)').run(id,this.db.prepare('SELECT result_json FROM videos WHERE id=?').get(id)?.result_json||null,now);
    // A failed second look must not wipe the good result from the first one.
    if (status === 'failed') {
      const before = JSON.parse(this.db.prepare('SELECT result_json FROM videos WHERE id=?').get(id)?.result_json || 'null');
      // keptResult marks a good result that already survived an earlier failure, so a second failure cannot wipe it either.
      if (before?.summary && (!before.analysisFailure || before.keptResult) && !before.skipReason) result = { ...before, keptResult: true, analysisFailure: result?.analysisFailure, ...(result?.videoNotes ? { videoNotes: result.videoNotes } : {}) };
    }
    if (!['needs_analysis', 'completed', 'skipped', 'failed'].includes(status)) throw new Error('Invalid processing result');
    if (status === 'completed' && (!result?.summary || !result?.provenance)) throw new Error('Completed research requires summary and provenance');
    this.db.prepare("UPDATE videos SET status=?,result_json=?,updated_at=?,error=?,review_status='New' WHERE id=?")
      .run(status, JSON.stringify(result), now, status==='failed'?'ANALYSIS_FAILED':null, id);
    // Tells the hand-off about a post that turned out to be a picture or pose to copy. A problem there must never undo the saved result.
    if (result?.skipReason === 'visual_reference') try { this.onVisualReference?.(id); } catch { /* the older-posts button still finds it */ }
    if (result?.extraction?.mediaFreedBytes > 0) this.recordCleanup(id, result.extraction.mediaFreedBytes, now);
  }
  fail(id, error, now = Date.now()) {
    const row = this.get(id);
    const retry = error.retryable === true && row.attempts < 3;
    const delay = Math.max(1000, Math.min(3600000, error.retryAfterMs || 15000 * 2 ** Math.max(0, row.attempts - 1)));
    // Never persist arbitrary exception bodies: they can contain signed URLs or provider responses.
    const code = /^[a-zA-Z0-9_ -]{1,80}$/.test(error.code || '') ? error.code : 'processing_failed';
    this.db.prepare('UPDATE videos SET status=?,error=?,available_at=?,updated_at=? WHERE id=?')
      .run(retry ? 'retry_wait' : 'failed', code, retry ? now + delay : 0, now, id);
  }
  recover(now = Date.now()) {
    // Interrupted jobs get one fresh attempt. Completed research is untouched.
    const changes = this.db.prepare("UPDATE videos SET status='pending',attempts=MAX(0,attempts-1),available_at=0,error='interrupted',updated_at=? WHERE status='running'").run(now).changes;
    this.restoreUnfinished();
    return changes;
  }
  interrupt(id, now = Date.now()) {
    this.db.prepare("UPDATE videos SET status='pending',attempts=MAX(0,attempts-1),available_at=0,error='interrupted',updated_at=? WHERE id=? AND status='running'").run(now,id);
  }
  retry(id) {
    const row = this.get(id);
    if (!row || !['failed', 'needs_analysis', 'skipped'].includes(row.status)) throw new Error('Only failed, skipped, or incomplete items can be retried');
    this.db.prepare("UPDATE videos SET status='pending',attempts=0,available_at=0,error=NULL,updated_at=? WHERE id=?").run(Date.now(), id);
  }
  // Saves owner corrections and sends as short examples for future analyses.
  recordDestinationFeedback({videoId,destination,action,reason='',example='',at=Date.now()}={}){
    if(typeof videoId!=='string'||!videoId)throw Error('Choose a post first.');
    if(!['personafy_reference','coachlab'].includes(destination))throw Error('Unknown destination.');
    if(!['not_reference','not_coachlab','sent'].includes(action))throw Error('Unknown correction.');
    this.db.prepare('INSERT INTO destination_feedback VALUES(?,?,?,?,?,?) ON CONFLICT(video_id,destination) DO UPDATE SET action=excluded.action,reason=excluded.reason,example=excluded.example,at=excluded.at').run(videoId,destination,action,String(reason||'').slice(0,300),String(example||'').slice(0,500),at);
  }
  destinationFeedback(){return this.db.prepare('SELECT video_id,destination,action,reason,example,at FROM destination_feedback ORDER BY at DESC').all().map(row=>({videoId:row.video_id,destination:row.destination,action:row.action,reason:row.reason,example:row.example,at:row.at}));}
  destinationExamples(limit=8){return this.destinationFeedback().filter(row=>['sent','not_reference','not_coachlab'].includes(row.action)).slice(0,Math.max(1,Math.min(20,limit))).map(row=>({destination:row.destination,action:row.action,reason:row.reason,example:row.example}));}
  // Records the result of a CoachLab send so the dashboard can show Retry or Sent.
  // Stores the first caption line and full caption after the browser reads a post.
  updateVideoMetadata(id,{title,caption}={}){
    const row=this.db.prepare('SELECT result_json FROM videos WHERE id=?').get(id);
    if(!row)throw Error('Post not found.');
    const cleanTitle=String(title||'').trim().slice(0,200),cleanCaption=String(caption||'').trim().slice(0,12000);
    let resultJson=row.result_json;
    if(resultJson){const result=JSON.parse(resultJson);result.title=cleanTitle;result.caption=cleanCaption;resultJson=JSON.stringify(result);}
    this.db.prepare('UPDATE videos SET title=?,result_json=?,updated_at=? WHERE id=?').run(cleanTitle,resultJson,Date.now(),id);
  }
  // One saved apply plan per project idea; the dashboard shows this instead of paying again.
  applyPlans(){return this.db.prepare('SELECT project_id,video_id,plan_json,usage_json,created_at FROM project_apply_plans ORDER BY created_at DESC').all().map(row=>({projectId:row.project_id,videoId:row.video_id,plan:JSON.parse(row.plan_json),usage:row.usage_json?JSON.parse(row.usage_json):null,createdAt:row.created_at}));}
  getApplyPlan(projectId,videoId){const row=this.db.prepare('SELECT plan_json,usage_json,created_at FROM project_apply_plans WHERE project_id=? AND video_id=?').get(projectId,videoId);return row?{projectId,videoId,plan:JSON.parse(row.plan_json),usage:row.usage_json?JSON.parse(row.usage_json):null,createdAt:row.created_at}:null;}
  saveApplyPlan({projectId,videoId,plan,usage=null,at=Date.now()}){this.db.prepare('INSERT INTO project_apply_plans VALUES(?,?,?,?,?) ON CONFLICT(project_id,video_id) DO UPDATE SET plan_json=excluded.plan_json,usage_json=excluded.usage_json,created_at=excluded.created_at').run(projectId,videoId,JSON.stringify(plan),usage?JSON.stringify(usage):null,at);}
  // Remembers how much temporary media was deleted after a successful analysis.
  recordCleanup(videoId,bytes,at=Date.now()){if(!Number.isFinite(bytes)||bytes<0)return;this.db.prepare('INSERT INTO media_cleanup VALUES(?,?,?) ON CONFLICT(video_id) DO UPDATE SET freed_bytes=excluded.freed_bytes,at=excluded.at').run(videoId,Math.round(bytes),at);}
  cleanupStats(){const row=this.db.prepare('SELECT COUNT(*) AS posts,COALESCE(SUM(freed_bytes),0) AS bytes FROM media_cleanup').get();return {posts:row?.posts||0,bytes:row?.bytes||0};}
  recordCoachlabSend(videoId,url,status,reason='',at=Date.now()){this.db.prepare('INSERT INTO coachlab_sends VALUES(?,?,?,?,?) ON CONFLICT(video_id) DO UPDATE SET url=excluded.url,status=excluded.status,reason=excluded.reason,at=excluded.at').run(videoId,url,status,reason,at);}
  coachlabSends(){return this.db.prepare('SELECT * FROM coachlab_sends').all();}
  review(id, status) {
    if (!REVIEW_STATES.includes(status)) throw new Error('Invalid review status');
    const row = this.get(id);
    if (!row?.result?.recommendations?.length) throw new Error('This item has no research recommendation to review');
    this.transaction(() => {
      this.db.prepare('UPDATE videos SET review_status=?,updated_at=? WHERE id=?').run(status, Date.now(), id);
      this.db.prepare('INSERT INTO events(video_id,action,detail,at) VALUES(?,?,?,?)').run(id, 'review', status, Date.now());
    });
  }
  hasReady(ids, now = Date.now()) { return [...ids].some(id => this.db.prepare("SELECT 1 FROM videos WHERE id=? AND id NOT IN (SELECT id FROM post_checks WHERE state IN ('trash','private','archived')) AND id NOT IN (SELECT id FROM verified_personafy) AND status IN ('pending','retry_wait') AND available_at<=?").get(id,now)); }
  hasWaiting(ids) { return [...ids].some(id => this.db.prepare("SELECT 1 FROM videos WHERE id=? AND id NOT IN (SELECT id FROM post_checks WHERE state IN ('trash','private','archived')) AND id NOT IN (SELECT id FROM verified_personafy) AND status='retry_wait'").get(id)); }
  close() { this.db.close(); }
}
