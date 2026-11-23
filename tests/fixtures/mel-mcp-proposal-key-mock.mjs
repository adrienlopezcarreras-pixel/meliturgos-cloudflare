// Offline mock for a single allowed navigation key; no keyboard input is sent.
globalThis.fetch=async (url,options)=>{
 if(String(url)!=='https://mel.example.test/api/computer/v1/proposals/submit'||options.method!=='POST')throw Error('UNEXPECTED_REQUEST');
 if(options.headers.authorization!=='Bearer fixture-owner-token')throw Error('INVALID_AUTH');
 const body=JSON.parse(options.body);
 if(body.computer_id!=='win-1'||body.action!=='windows.input.key'||body.payload.key!=='ENTER'||Object.keys(body.payload).length!==1)throw Error('INVALID_KEY_PROPOSAL');
 return Response.json({ok:true,request_id:'fedcba9876543210fedcba9876543210',status:'pending_native_confirmation'});
};
