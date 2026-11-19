import {it,expect,vi} from 'vitest';
import {loadMemberProjects} from './memberProjects';
import type {Api} from './api';
const standard=[{id:'p1',name:'标准项目',owner:'u1'}];
it('does not request disabled material projects',async()=>{
    const get=vi.fn().mockResolvedValue(standard);
    expect((await loadMemberProjects({get} as unknown as Api,false)).projects).toEqual(standard);
    expect(get.mock.calls).toEqual([['/projects']]);
});
it('preserves standard projects when optional material request fails',async()=>{
    const get=vi.fn().mockImplementation(path=>path==='/projects'?Promise.resolve(standard):Promise.reject(Error('FEATURE_DISABLED')));
    const result=await loadMemberProjects({get} as unknown as Api,true);
    expect(result.projects).toEqual(standard);expect(result.warning).toContain('仍可使用');
});
it('includes enabled material projects and reports genuine standard errors',async()=>{
    const material=[{id:'m1',name:'素材项目',owner:'u1'}];
    const get=vi.fn().mockImplementation(path=>Promise.resolve(path==='/projects'?standard:material));
    expect((await loadMemberProjects({get} as unknown as Api,true)).projects).toEqual([...standard,...material]);
    await expect(loadMemberProjects({get:vi.fn().mockRejectedValue(Error('standard failed'))} as unknown as Api,false)).rejects.toThrow('standard failed');
});
