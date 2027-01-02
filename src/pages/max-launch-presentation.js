// UI projection only: the server remains the sole authority for launch/stop.
export function maxLaunchPresentation(runtime,control,releasePause=false){
  const max3=runtime?.engine==='MAX3_ONLY';
  const controlKnown=typeof control?.paused==='boolean'&&typeof control?.max_autonomy==='boolean';
  const awaitingOwner=control?.source==='release-launch-bootstrap'&&
    control.reason==='NEW_RELEASE_AWAITING_OWNER_LAUNCH';
  // STOP must remain available while health is being verified.
  const preparing=control?.source==='release-predeploy-binder'&&control.reason==='predeploy-release-safety';
  const continuing=(awaitingOwner||preparing)&&control.max_remembered===true&&control.paused===true&&
    control.max_autonomy===false&&!control.owner_stopped&&!control.repair&&!control.repair_invalid&&
    !control.max2_cutover&&!control.max2_release_reauthorization_required;
  const active=max3&&controlKnown&&((control.paused===false&&control.max_autonomy===true)||continuing);
  const releaseBlocked=awaitingOwner
    ? control.paused!==true||control.max_autonomy!==false||control.owner_stopped||
      control.repair||control.repair_invalid||control.max2_cutover
    : releasePause;
  const disabled=!max3||(!active&&(runtime.runtime_enabled!==true||Boolean(runtime.disabled_reason)||Boolean(releaseBlocked)||!controlKnown));
  const title=!max3?'MAX indisponible : moteur non confirmé.':active?'Demander l’arrêt de MAX.':disabled?'MAX non prêt ou en pause de release.':'Demander le lancement de MAX ; le serveur contrôle les autorisations.';
  return {active,disabled,label:active?'Arrêter MAX':'Démarrer MAX',title};
}
