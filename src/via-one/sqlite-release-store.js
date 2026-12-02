// VIA ONE — local durable release journal. Développé par Adrien Lopez.
// Host opens a private SQLite database in the correct edition's data directory.
// Works with node:sqlite DatabaseSync; no automatic DB path or provisioning.
import {normalizeReleaseTarget,initialReleaseState} from './release-manager.js';
const key=t=>{const x=normalizeReleaseTarget(t);return [x.edition,x.module_id,x.channel,x.platform,x.contract];};
export function createSqliteReleaseStore(db){
 if(!db||typeof db.exec!=='function'||typeof db.prepare!=='function')throw new Error('VIA_RELEASE_DB_REQUIRED');
 db.exec(`CREATE TABLE IF NOT EXISTS via_release_state (
 edition TEXT NOT NULL,module_id TEXT NOT NULL,channel TEXT NOT NULL,
 platform TEXT NOT NULL,contract TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
 state_json TEXT NOT NULL,PRIMARY KEY(edition,module_id,channel,platform,contract)
 )`);
 const where='edition=? AND module_id=? AND channel=? AND platform=? AND contract=?';
 const select=db.prepare('SELECT revision,state_json FROM via_release_state WHERE '+where);
 const insert=db.prepare('INSERT INTO via_release_state(edition,module_id,channel,platform,contract,revision,state_json) VALUES(?,?,?,?,?,?,?) ON CONFLICT DO NOTHING');
 const update=db.prepare('UPDATE via_release_state SET revision=?,state_json=? WHERE '+where+' AND revision=?');
 return Object.freeze({
  async read(t){
   const row=select.get(...key(t));
   if(!row)return initialReleaseState();
   const s=JSON.parse(row.state_json);
   if(s.revision!==row.revision)throw new Error('VIA_RELEASE_STATE_CORRUPT');
   return s;
  },
  async compareAndSwap(t,expected,next){
   if(!Number.isSafeInteger(expected)||expected<0||next?.revision!==expected+1)throw new Error('VIA_RELEASE_CAS_INVALID');
   const k=key(t),json=JSON.stringify(next);
   const r=expected===0?insert.run(...k,next.revision,json):update.run(next.revision,json,...k,expected);
   return Number(r.changes)===1;
  }
 });
}
