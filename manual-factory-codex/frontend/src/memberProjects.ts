import type {Api} from './api';
export type MemberProject={id:string;name:string;owner:string;project_kind?:string};
export async function loadMemberProjects(api:Pick<Api,'get'>,materialEnabled:boolean){
    const [standard,material]=await Promise.allSettled([
        api.get<MemberProject[]>('/projects'),
        materialEnabled?api.get<MemberProject[]>('/material-projects'):Promise.resolve([] as MemberProject[]),
    ]);
    if(standard.status==='rejected')throw standard.reason;
    return {
        projects:[...standard.value,...(material.status==='fulfilled'?material.value:[])],
        warning:material.status==='rejected'?'素材项目暂时无法读取，标准项目的成员管理仍可使用。':'',
    };
}
