// A registry/roadmap read is not proof of actual capability execution.
export function roadmapDiagnosticLabel(summary){
 const by=summary?.by_status,total=summary?.total;
 if(!Number.isSafeInteger(total)||total<=0||!by||typeof by!=='object'||Array.isArray(by)||
  Object.values(by).some(n=>!Number.isSafeInteger(n)||n<0)||Object.values(by).reduce((a,b)=>a+b,0)!==total)
  return 'NON PROUVÉ · métriques roadmap incomplètes';
 const blocked=['BLOCKED_HUMAN','BLOCKED_EXTERNAL','FAILED','ERROR'].reduce((n,key)=>n+(by[key]||0),0);
 const declaredDone=by.DONE_VERIFIED||0;
 return 'DÉCLARÉ SEULEMENT · '+declaredDone+'/'+total+' étapes déclarées terminées · '+blocked+
  ' blocage(s)/échec(s) déclaré(s) · exécution non démontrée par ce contrôle.';
}

export function capabilityDiagnosticLabel(data,id){
 if(data?.ok===false||!Array.isArray(data?.capabilities))return 'NON PROUVÉ · registre indisponible';
 const matches=data.capabilities.filter(x=>x?.id===id);
 if(matches.length!==1)return matches.length===0?'NON ENREGISTRÉ':'NON PROUVÉ · capacité dupliquée';
 const a=matches[0],health=a.enabled===false?'DISABLED':String(a.health||'UNKNOWN').toUpperCase();
 const label=health==='PROTECTED'?'PROTÉGÉ':health==='HEALTHY'||health==='ONLINE'?'SANTÉ OK':health==='DISABLED'?'DÉSACTIVÉ':'À VÉRIFIER';
 return label+' · '+health+' · exécution non démontrée par ce contrôle.';
}


// Never turn absent or degraded persistence into an observed zero.
export function memoryStatusPresentation(data){
 const verified=data?.ok===true&&data?.db_bound===true&&data?.counts_verified===true&&data?.status==='ONLINE'&&
  ['memory_count','archive_count','conversation_count'].every(key=>Number.isSafeInteger(data[key])&&data[key]>=0);
 return {...data,counts_verified:verified,memory_count:verified?data.memory_count:null,
  archive_count:verified?data.archive_count:null,conversation_count:verified?data.conversation_count:null};
}

// A successful HTTP/JSON read is not proof of a recoverable backup.
// Missing inventory is unknown, not an observed zero, and configuration alone
// cannot confer a positive health badge.
export function shardVaultStatusPresentation(data){
 const unavailable={available:false,kind:'warn',label:'NON VÉRIFIÉ',selectedCount:null,externalCount:null,healthVerified:false,recoverable:null};
 if(data?.ok===true&&data?.enabled===false&&data?.status==='DISABLED')return {...unavailable,label:'DÉSACTIVÉ'};
 if(data?.ok!==true||data?.enabled!==true){
  const label=data?.status==='CONFIG_MISSING'?'CONFIGURATION MANQUANTE':data?.status==='CONFIG_INVALID'?'CONFIGURATION INVALIDE':data?.status==='ERROR'?'ERREUR':'NON VÉRIFIÉ';
  return {...unavailable,label,kind:label==='ERREUR'?'bad':'warn'};
 }
 if(!['NO_SNAPSHOT','ONLINE'].includes(data.status)||!Array.isArray(data.selected_endpoints))return unavailable;
 const selected=data.selected_endpoints;
 if(selected.some(e=>!e||typeof e.id!=='string'||!e.id||typeof e.backend!=='string')||new Set(selected.map(e=>e.id)).size!==selected.length)return unavailable;
 const present={...unavailable,available:true,selectedCount:selected.length};
 if(data.status==='NO_SNAPSHOT')return {...present,label:'AUCUN SNAPSHOT'};
 const externalCount=selected.filter(e=>e.backend==='http'&&e.active===true).length;
 const h=data.health,counts=[h?.healthy_shards,h?.total_shards,h?.data_shards];
 const healthVerified=typeof data.latest?.snapshot_id==='string'&&data.latest.snapshot_id.length>0&&
  counts.every(n=>Number.isSafeInteger(n)&&n>=0)&&h.data_shards>0&&h.data_shards<=h.total_shards&&h.healthy_shards<=h.total_shards&&
  typeof h.recoverable==='boolean'&&h.recoverable===(h.healthy_shards>=h.data_shards);
 if(!healthVerified)return {...present,label:'RÉCUPÉRATION NON VÉRIFIÉE',externalCount};
 return {...present,label:h.recoverable?'RÉCUPÉRABLE':'DÉGRADÉ',kind:h.recoverable?'good':'bad',externalCount,healthVerified,recoverable:h.recoverable};
}

export function shardVaultCoveragePresentation(incomplete){
 if(incomplete===true)return {kind:'warn',label:'couverture partielle · tables optionnelles absentes'};
 if(incomplete===false)return {kind:'ok',label:'tables exportées'};
 return {kind:'warn',label:'couverture inconnue'};
}
