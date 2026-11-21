// Test-only preload for the signed-proposal MCP tool. Never accesses the network.
globalThis.fetch=async (url,options)=>{
 const u=new URL(String(url));
 if(u.origin!=='https://mel.example.test')throw Error('WRONG_ORIGIN');
 if(options.headers.authorization!=='Bearer '+(process.env.MEL_MCP_OWNER_TOKEN||''))throw Error('MISSING_AUTH');
 if(options.redirect!=='error')throw Error('REDIRECT_NOT_DISABLED');
 if(u.pathname==='/api/computer/v1/status'){
  if(process.env.MEL_MCP_FIXTURE_AUTO_SELECT!=='1')throw Error('UNEXPECTED_STATUS_LOOKUP');
  if(options.method&&options.method!=='GET')throw Error('STATUS_METHOD_INVALID');
  return Response.json({ok:true,selected_id:'selected-win',devices:[{
   id:'selected-win',name:'Selected PC',platform:'windows',online:true,halted:false,
   last_seen_at:1720000000000,metadata:{remote_access_enabled:true}
  }],commands:[]});
 }
 if(u.pathname!=='/api/computer/v1/proposals'||options.method!=='POST')throw Error('WRONG_PROPOSAL_REQUEST');
 const body=JSON.parse(options.body);
 if(JSON.stringify(body)!==process.env.MEL_MCP_FIXTURE_EXPECTED_BODY)throw Error('PROPOSAL_BODY_MISMATCH');
 if(process.env.MEL_MCP_FIXTURE_RESPONSE_STATUS==='503')
  return Response.json({ok:false,code:'COMPANION_PROPOSAL_SIGNING_SECRET_UNAVAILABLE'},{status:503});
 return Response.json({ok:true,request_id:'c'.repeat(32),status:'PENDING',expires_at:1800000000000},{status:202});
};
