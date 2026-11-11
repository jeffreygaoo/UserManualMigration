import {afterEach,describe,expect,it,vi} from 'vitest';
import {Api,type DownloadProgress} from './api';
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();});
function browser(){
 vi.useFakeTimers();const click=vi.fn(),remove=vi.fn(),anchor={click,remove,href:'',download:'',hidden:false};
 vi.stubGlobal('document',{createElement:()=>anchor,body:{appendChild:vi.fn()}});
 const create=vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:test'),revoke=vi.spyOn(URL,'revokeObjectURL').mockImplementation(()=>{});
 return {anchor,click,create,revoke};
}
describe('download transfer',()=>{
 it('reports real byte progress, preserves content, and hands off once',async()=>{
  const b=browser(),updates:DownloadProgress[]=[];
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(new ReadableStream({start(c){c.enqueue(new Uint8Array([1,2]));c.enqueue(new Uint8Array([3,4]));c.close();}}),{headers:{'Content-Length':'4'}})));
  await new Api().downloadFile('/download','manual.docx',p=>updates.push(p));
  expect(updates).toEqual([{loaded:0,total:4},{loaded:2,total:4},{loaded:4,total:4}]);expect(b.click).toHaveBeenCalledTimes(1);expect(b.anchor.download).toBe('manual.docx');
  expect(Array.from(new Uint8Array(await (b.create.mock.calls[0][0] as Blob).arrayBuffer()))).toEqual([1,2,3,4]);
  expect(b.revoke).not.toHaveBeenCalled();vi.runAllTimers();expect(b.revoke).toHaveBeenCalledWith('blob:test');
 });
 const unknownLengths:Record<string,string>[]=[{}, {'Content-Encoding':'gzip','Content-Length':'1'}];
 it.each(unknownLengths)('does not invent a percentage for unknown/decompressed lengths %j',async headers=>{
  browser();vi.stubGlobal('fetch',vi.fn(async()=>new Response('data',{headers})));const updates:DownloadProgress[]=[];
  await new Api().downloadFile('/download','manual.zip',p=>updates.push(p));expect(updates.at(-1)).toEqual({loaded:4,total:undefined});
 });
 it('does not save a partial file after a stream failure',async()=>{
  const b=browser();let count=0;
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(new ReadableStream({pull(c){if(count++===0)c.enqueue(new Uint8Array([1]));else c.error(new Error('connection lost'));}}))));
  await expect(new Api().downloadFile('/download','manual.zip',()=>{})).rejects.toThrow('connection lost');expect(b.click).not.toHaveBeenCalled();
 });
 it('surfaces server errors and rejects empty files without a browser handoff',async()=>{
  const b=browser(),fetch=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({error:{code:'NOT_FOUND'}}),{status:404})).mockResolvedValueOnce(new Response(''));
  vi.stubGlobal('fetch',fetch);const api=new Api();
  await expect(api.downloadFile('/missing','manual.docx',()=>{})).rejects.toMatchObject({code:'NOT_FOUND'});
  await expect(api.downloadFile('/empty','manual.docx',()=>{})).rejects.toMatchObject({code:'DOWNLOAD_EMPTY'});expect(b.click).not.toHaveBeenCalled();
 });
 it('does not save after navigation aborts the request',async()=>{
  const b=browser(),controller=new AbortController();vi.stubGlobal('fetch',vi.fn(async()=>new Response('data')));
  await expect(new Api().downloadFile('/download','manual.docx',()=>controller.abort(),{signal:controller.signal})).rejects.toMatchObject({name:'AbortError'});expect(b.click).not.toHaveBeenCalled();
 });
});
