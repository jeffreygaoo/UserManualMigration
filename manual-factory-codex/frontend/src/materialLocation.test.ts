import {describe,it,expect} from 'vitest';
import {materialLocation} from './materialLocation';
describe('source location',()=>{it('distinguishes line and zero-based Word block from page',()=>{expect(materialLocation('{"line":12}')).toBe('原文第 12 行');expect(materialLocation({body_index:0})).toContain('第 1 个块');expect(materialLocation({body_index:3})).toContain('非页码');});it('handles missing and invalid historical data',()=>{expect(materialLocation('bad')).toContain('不可解析');expect(materialLocation(null)).toBe('未记录位置');expect(materialLocation({line:-1})).toBe('其他来源位置');});});
