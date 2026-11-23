// Simulates a server refusing an input proposal; no device/network access.
globalThis.fetch=async (url,options)=>{
 if(String(url)!=='https://mel.example.test/api/computer/v1/proposals/submit'||options.method!=='POST')throw Error('UNEXPECTED_REQUEST');
 return Response.json({ok:false,code:'COMPANION_DEVICE_NOT_READY'},{status:409});
};
