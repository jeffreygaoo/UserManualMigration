// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {copyTextToClipboard} from './clipboard';
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});
it('copies on HTTP without the Clipboard API and removes the temporary field',async()=>{
    vi.stubGlobal('navigator',{});
    const copy=vi.fn(()=>{expect((document.activeElement as HTMLTextAreaElement).value).toBe('https://example.test/repo.git');return true;});
    vi.stubGlobal('document',document);
    Object.defineProperty(document,'execCommand',{value:copy,configurable:true});
    await copyTextToClipboard('https://example.test/repo.git');
    expect(copy).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();
});
it('reports refused copying instead of claiming success',async()=>{
    vi.stubGlobal('navigator',{});
    Object.defineProperty(document,'execCommand',{value:()=>false,configurable:true});
    await expect(copyTextToClipboard('text')).rejects.toThrow('refused');
    expect(document.querySelector('textarea')).toBeNull();
});
