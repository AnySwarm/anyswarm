import type {ExecutionEnvironment} from '../contracts/session.js';
import type {Workspace} from '../environments/workspace.js';
import type {SessionEvent} from './turn.js';
import type {Profile} from '../run/options.js';
export function localCodexProfile(_options:{environment:ExecutionEnvironment;workspaces:Readonly<Record<string,Workspace>>;model?:string;effort:string;permission:'read-only'|'workspace-write';observe?:(event:SessionEvent)=>void}):Profile {throw Object.assign(new Error('LOCAL_LOGIN_UNAVAILABLE'),{code:'LOCAL_LOGIN_UNAVAILABLE'});}
