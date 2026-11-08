import { afterEach, describe, expect, it, vi } from 'vitest';
import { Api } from './api';
afterEach(()=>vi.unstubAllGlobals());
const png=()=>new Response(new Uint8Array([1,2,3]),{headers:{'Content-Type':'image/png'}});
describe('image preview loading',()=>{
    it('does not reuse thumbnails for full-resolution previews',async()=>{
        const fetch=vi.fn(async(_url:string)=>png());vi.stubGlobal('fetch',fetch);
        const api=new Api('test-credential');
        await api.image('p','i',false,'v1');await api.image('p','i',false,'v1',false,true);
        expect(fetch).toHaveBeenCalledTimes(2);expect(fetch.mock.calls[1][0]).toContain('full=true');
    });
    it('deduplicates matching requests and invalidates by content version',async()=>{
        const fetch=vi.fn(async(_url:string)=>png());vi.stubGlobal('fetch',fetch);
        const api=new Api('test-credential');
        const [a,b]=await Promise.all([api.image('p','i',false,'v1'),api.image('p','i',false,'v1')]);
        expect(a).toBe(b);expect(fetch).toHaveBeenCalledTimes(1);
        await api.image('p','i',false,'v1');expect(fetch).toHaveBeenCalledTimes(1);
        await api.image('p','i',false,'v2');expect(fetch).toHaveBeenCalledTimes(2);
        await api.image('p','i',false,'v2',true);expect(fetch).toHaveBeenCalledTimes(3);
    });
    it('limits simultaneous image fetches to four',async()=>{
        let active=0,peak=0;
        const fetch=vi.fn(async()=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,5));active--;return png();});vi.stubGlobal('fetch',fetch);
        const api=new Api('test-credential');
        await Promise.all(Array.from({length:12},(_,i)=>api.image('p',String(i),false,'v1')));
        expect(fetch).toHaveBeenCalledTimes(12);expect(peak).toBe(4);
    });
    it('allows retry after failures and keeps caches isolated by project and login',async()=>{
        const fetch=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({error:{code:'NOT_FOUND'}}),{status:404})).mockImplementation(async()=>png());vi.stubGlobal('fetch',fetch);
        const api=new Api('test-credential');
        await expect(api.image('p','i',false,'v1')).rejects.toThrow();
        await api.image('p','i',false,'v1');await api.image('other','i',false,'v1');
        await new Api('other-credential').image('p','i',false,'v1');
        expect(fetch).toHaveBeenCalledTimes(4);
    });
});

