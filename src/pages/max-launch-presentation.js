// UI projection only: the server remains the sole authority for launch/stop.
export function maxLaunchPresentation(runtime,control,releasePause=false){
  const max3=runtime?.engine==='MAX3_ONLY';
  const controlKnown=typeof control?.paused==='boolean'&&typeof control?.max_autonomy==='boolean';
  const active=max3&&controlKnown&&control.paused===false&&control.max_autonomy===true;
  const disabled=!max3||(!active&&(runtime.runtime_enabled!==true||Boolean(runtime.disabled_reason)||releasePause||!controlKnown));
  const title=!max3?'MAX indisponible : moteur non confirmé.':active?'Demander l’arrêt de MAX.':disabled?'MAX non prêt ou en pause de release.':'Demander le lancement de MAX ; le serveur contrôle les autorisations.';
  return {active,disabled,label:active?'Arrêter MAX':'Lancer MAX',title};
}
