// @vitest-environment jsdom
import {describe,it,expect} from 'vitest';
import {articleText,literalMatches} from './articleSearchIndex';

describe('article search positions',()=>{
 it('treats special characters literally and respects case',()=>{
  expect(literalMatches('a.b A.B aab','a.b').matches).toEqual([{from:0,to:3},{from:4,to:7}]);
  expect(literalMatches('a.b A.B','a.b',true).matches).toEqual([{from:0,to:3}]);
  expect(literalMatches('[] (x) + $ \\','[] (x) + $ \\').matches).toHaveLength(1);
 });
 it('preserves UTF-16 offsets for Chinese and emoji, caps dense results',()=>{
  expect(literalMatches('😀算力😀算力','算力').matches).toEqual([{from:2,to:4},{from:6,to:8}]);
  expect(literalMatches('aaaa','a',false,2)).toEqual({matches:[{from:0,to:1},{from:1,to:2}],truncated:true});
  expect(literalMatches('anything','').matches).toEqual([]);
 });
 it('finds phrases across formatting without joining separate paragraphs',()=>{
  const root=document.createElement('div');root.innerHTML='<p>算<strong>力</strong>调度</p><p>服务<br>平台</p><p hidden>秘密</p>';
  const index=articleText(root);
  expect(index.text).toBe('算力调度\n服务\n平台');
  const match=literalMatches(index.text,'力调度').matches[0],range=index.range(match)!;
  expect(range.toString()).toBe('力调度');expect(range.startContainer.textContent).toBe('力');
  expect(literalMatches(index.text,'调度服务').matches).toEqual([]);
 });
});
