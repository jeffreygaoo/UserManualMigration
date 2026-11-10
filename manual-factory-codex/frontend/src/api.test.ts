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
    it('keeps background fetches to three and reserves interactive capacity',async()=>{
        let active=0,peak=0;
        const fetch=vi.fn(async()=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,5));active--;return png();});vi.stubGlobal('fetch',fetch);
        const api=new Api('test-credential');
        await Promise.all(Array.from({length:12},(_,i)=>api.image('p',String(i),false,'v1')));
        expect(fetch).toHaveBeenCalledTimes(12);expect(peak).toBe(3);
    });
    it('reuses an unscaled cached preview but never a reduced boundary image',async()=>{
        const fetch=vi.fn(async(_url:string)=>png());vi.stubGlobal('fetch',fetch);
        const bitmap=vi.fn(async()=>({width:408,height:649,close:vi.fn()}));vi.stubGlobal('createImageBitmap',bitmap);
        const api=new Api();const preview=await api.image('p','small',false,'v1');
        expect(await api.image('p','small',false,'v1',false,true)).toBe(preview);expect(fetch).toHaveBeenCalledTimes(1);
        bitmap.mockResolvedValue({width:1600,height:700,close:vi.fn()});
        await api.image('p','large',false,'v1');await api.image('p','large',false,'v1',false,true);
        expect(fetch).toHaveBeenCalledTimes(3);
        expect(fetch.mock.calls[2]?.[0]||'').toContain('full=true&compact=true');
    });
    it('starts interactive full images without waiting behind background thumbnails',async()=>{
        const releases:(()=>void)[]=[],started:string[]=[];
        vi.stubGlobal('fetch',vi.fn((url:string)=>{started.push(url);return new Promise<Response>(resolve=>releases.push(()=>resolve(png())));}));
        const api=new Api();const background=[0,1,2,3].map(i=>api.image('p','bg'+i,false,'v1',false,false,true));
        await vi.waitFor(()=>expect(started.length).toBe(3));
        const full=api.image('p','clicked',false,'v1',false,true,false,true);
        await vi.waitFor(()=>expect(started.length).toBe(4));expect(started[3]).toContain('/clicked?');
        releases[3]();await full;expect(started.length).toBe(4);
        releases[0]();releases[1]();releases[2]();
        await vi.waitFor(()=>expect(started.length).toBe(5));releases[4]();await Promise.all(background);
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

