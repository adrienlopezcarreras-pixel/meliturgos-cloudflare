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
