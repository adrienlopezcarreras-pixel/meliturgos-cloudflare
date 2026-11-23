// Server error body is untrusted and must never be reflected verbatim.
globalThis.fetch=async (url,options)=>{
 if(String(url)!=='https://mel.example.test/api/computer/v1/proposals/submit'||options.method!=='POST')throw Error('UNEXPECTED_REQUEST');
 return Response.json({ok:false,code:'INVALID\nSECRET_LEAK',detail:'SECRET_LEAK'},{status:409});
};
