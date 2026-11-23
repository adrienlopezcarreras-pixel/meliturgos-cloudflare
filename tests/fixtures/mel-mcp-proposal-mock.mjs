// Offline mock for owner-consented input proposal. No network or Windows input.
globalThis.fetch=async (url,options)=>{
 if(String(url)!=='https://mel.example.test/api/computer/v1/proposals/submit')throw Error('WRONG_PROPOSAL_URL');
 if(options.method!=='POST'||options.redirect!=='error'||options.headers.authorization!=='Bearer fixture-owner-token')throw Error('PROPOSAL_AUTH_OR_METHOD_INVALID');
 const body=JSON.parse(options.body);
 if(body.computer_id!=='win-1'||body.action!=='windows.input.click'||body.payload.x!==42||body.payload.y!==87)throw Error('PROPOSAL_BODY_INVALID');
 return Response.json({ok:true,request_id:'0123456789abcdef0123456789abcdef',status:'pending_native_confirmation'});
};
