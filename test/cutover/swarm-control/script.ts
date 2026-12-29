import {sessionProfile} from '../../../src/sessions/index.js';
import type {ExecutionEnvironment} from '../../../src/contracts/session.js';
import type {Workspace} from '../../../src/environments/workspace.js';
export function profile({environment,project,observe}:{environment:ExecutionEnvironment;project:Workspace;observe:(e:unknown)=>void}){
 return sessionProfile({environment,workspaces:{project},command:{command:process.execPath,args:['-e',`
 const fs=require('fs'),r=require('readline').createInterface({input:process.stdin});
 r.once('line',async line=>{r.close();process.stdin.destroy();const x=JSON.parse(line);
 console.log(JSON.stringify({type:'session',backend:'script',sessionId:x.self.id,resumed:fs.existsSync(process.env.HOME+'/seen')}));
 fs.writeFileSync(process.env.HOME+'/seen','yes');
 if(x.prompt.includes('BLOCK'))await new Promise(r=>setTimeout(r,30000));
 fs.appendFileSync('proof',x.self.id+'\\n');
 console.log(JSON.stringify({type:'final',text:'verified'}));
 });`],env:{ANYSWARM_MEMBER:'1'}},settings:{backend:'script',model:'none',effort:'none',workspace:'writable',baseUrl:'http://localhost',apiKey:'none'},observe});
}
