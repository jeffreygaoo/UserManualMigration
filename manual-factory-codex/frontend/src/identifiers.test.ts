// @vitest-environment jsdom
import {afterEach,describe,expect,it,vi} from 'vitest';
import {newDocumentId} from './identifiers';

afterEach(()=>vi.unstubAllGlobals());
describe('document IDs in HTTP browsers',()=>{
    it('creates valid distinct IDs without randomUUID',()=>{
        const getRandomValues=globalThis.crypto.getRandomValues.bind(globalThis.crypto);
        vi.stubGlobal('crypto',{getRandomValues});
        const ids=Array.from({length:200},()=>newDocumentId());
        expect(new Set(ids).size).toBe(ids.length);
        for(const id of ids)expect(id).toMatch(/^new_[0-9a-f]{12}4[0-9a-f]{3}[89ab][0-9a-f]{15}$/);
    });
    it('reports unavailable secure randomness instead of using a weak fallback',()=>{
        vi.stubGlobal('crypto',undefined);
        expect(()=>newDocumentId()).toThrow('候选内容仍保留');
        vi.stubGlobal('crypto',{});
        expect(()=>newDocumentId()).toThrow('当前浏览器不支持安全随机数');
    });
});
