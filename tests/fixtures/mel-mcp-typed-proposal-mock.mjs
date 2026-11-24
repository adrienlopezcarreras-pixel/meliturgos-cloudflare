// Offline mock for a Unicode text-entry proposal; no network and no Windows input.
globalThis.fetch=async (url,options)=>{
 if(String(url)!=='https://mel.example.test/api/computer/v1/proposals/submit')throw Error('WRONG_PROPOSAL_URL');
 if(options.method!=='POST'||options.redirect!=='error'||options.headers.authorization!=='Bearer fixture-owner-token')throw Error('PROPOSAL_AUTH_OR_METHOD_INVALID');
 const body=JSON.parse(options.body);
 const expected='Bonjour, Jérusalem !\nVérité interdite — 2026';
 if(body.computer_id!=='win-1'||body.action!=='windows.input.type'||body.payload.text!==expected)throw Error('TYPED_PROPOSAL_BODY_INVALID');
 return Response.json({ok:true,request_id:'fedcba9876543210fedcba9876543210',status:'pending_native_confirmation'});
};
