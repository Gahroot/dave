import type { FastifyInstance } from 'fastify';
import { WorkbenchError, createWorkbench, workbenchActionFactory } from './runtime.ts';
import { workbenchRoutes, createFastifyHandler } from './fastify.ts';

/** Dev fixture only. Replay the same HTTP guard and validation as the UI; no direct writes. */
export function registerWorkbench(app: FastifyInstance, origin: string) {
  const define = workbenchActionFactory<null>();
  const headers = {origin,host:new URL(origin).host};
  const project = {type:'string' as const,pattern:'^[A-Za-z0-9._:-]{1,128}$'};
  async function query(projectId?: string) {
    const url = projectId ? `/api/intel/projects/${encodeURIComponent(projectId)}` : '/api/intel/focus';
    const res = await app.inject({url,headers});
    if(res.statusCode !== 200) throw new WorkbenchError('not_found','No such project');
    return res.json().daily;
  }
  const actions = [
    define({name:'daily.read',kind:'query',auth:'none',description:'Read the daily recommendation and deliverables.',
      input:{jsonSchema:{type:'object',properties:{projectId:project},additionalProperties:false}}, run:(input:{projectId?:string}) => query(input.projectId)}),
    define({name:'daily.file',kind:'command',auth:'none',description:'Record one owner decision about a current brief.',
      input:{jsonSchema:{type:'object',properties:{projectId:project,revision:{type:'string'},op:{type:'string',enum:['handed','recall','combine','split','verify','return']},value:{type:'string'}},required:['projectId','revision','op'],additionalProperties:false}},
      run:async ({projectId,...payload}:{projectId:string;revision:string;op:string;value?:string}) => {
        const csrf = (await app.inject({url:'/api/security/csrf',headers})).json().token;
        const res = await app.inject({method:'POST',url:`/api/intel/projects/${encodeURIComponent(projectId)}/brief`,headers:{...headers,'x-dave-csrf':csrf},payload});
        if (res.statusCode !== 200) throw new WorkbenchError(res.statusCode===409?'conflict':'validation',res.json().error);
        return res.json().daily;
      }})
  ];
  const handler = createFastifyHandler(createWorkbench<null>({app:'dave',actions,resolveSession:()=>null}));
  for(const route of workbenchRoutes) app.all(route,(request,reply)=>handler({...request,url:request.url,method:request.method,headers:request.headers,body:request.body},reply));
}
