/** Actual Codex app-server ACK probe. The only Responses receiver is a private local stub. */
export function nativeProbe(binary: string) {
  return `
const fs=require('fs'),cp=require('child_process'),http=require('http'),rl=require('readline');
const reader=rl.createInterface({input:process.stdin});let child,server,stopped=false;
reader.on('line',async line=>{try{
 if(line==='go'){stopped=true;reader.close();process.stdin.destroy();child?.stdin.end();server?.close();return;}
 if(!fs.readFileSync('src/run/swarm.ts','utf8').includes('planSwarm'))throw Error('project read');
 console.log('project-ready');
 server=http.createServer((req,res)=>{req.resume();req.once('end',()=>{res.writeHead(200,{'content-type':'text/event-stream'});res.end('data: '+JSON.stringify({type:'response.completed',response:{id:'protocol-only',status:'completed',output:[],usage:{input_tokens:0,output_tokens:0}}})+'\\n\\n');});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const home=process.env.HOME+'/protocol-codex';fs.mkdirSync(home,{mode:0o700});
 fs.writeFileSync(home+'/config.toml','model_provider="probe"\\nmodel="protocol-only"\\nproject_doc_max_bytes=0\\n[model_providers.probe]\\nname="Local protocol probe"\\nbase_url="http://127.0.0.1:'+server.address().port+'/v1"\\nwire_api="responses"\\nenv_key="LOCAL_PROBE_KEY"\\nrequest_max_retries=0\\nstream_max_retries=0\\n');
 child=cp.spawn(${JSON.stringify(binary)},['app-server'],{env:{PATH:process.env.PATH,HOME:home,CODEX_HOME:home,TMPDIR:process.env.TMPDIR,LOCAL_PROBE_KEY:'nonsecret-local-probe'},stdio:['pipe','pipe','pipe']});child.stderr.resume();
 let serial=0;const pending=new Map();rl.createInterface({input:child.stdout}).on('line',line=>{const frame=JSON.parse(line);if(frame.id&&pending.has(frame.id)){const resolve=pending.get(frame.id);pending.delete(frame.id);resolve(frame);}});
 const request=(method,params)=>new Promise((resolve,reject)=>{const id=++serial;const timer=setTimeout(()=>reject(Error('RPC timeout')),15000);pending.set(id,frame=>{clearTimeout(timer);frame.error?reject(Error('RPC rejected')):resolve(frame.result)});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\\n');});
 await request('initialize',{clientInfo:{name:'workspace-protocol-only',version:'1'}});child.stdin.write(JSON.stringify({method:'initialized',params:{}})+'\\n');
 const session=await request('thread/start',{cwd:process.cwd(),model:'protocol-only',modelProvider:'probe',approvalPolicy:'never',sandbox:'read-only',ephemeral:true,config:{'mcp_servers':{},'features.plugins':false,'features.multi_agent':false}});
 const reply=await request('turn/start',{threadId:session.thread.id,input:[{type:'text',text:'Protocol-only acknowledgement probe.',text_elements:[]}]});
 if(!reply.turn?.id)throw Error('no turn acknowledgement');console.log('ready');
}catch{process.exitCode=1;reader.close();process.stdin.destroy();child?.kill('SIGKILL');server?.close();}});
`;
}
