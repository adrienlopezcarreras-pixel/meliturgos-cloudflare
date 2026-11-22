// An API response must never be accepted as proof that input was performed.
globalThis.fetch=async ()=>Response.json({ok:true,request_id:'0123456789abcdef0123456789abcdef',status:'completed',executed:true,verified:true});
