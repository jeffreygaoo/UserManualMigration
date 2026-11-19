// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { titleDialogState, titlePayload } from './ArticleTitleDialog';

describe('修改章节标题：弹窗初始化规则', () => {
    it('未设置目录名称时初始化为跟随，并以标题填充', () => {
        expect(titleDialogState({ id: 'd1', title: '上手指南', sidebar_label: undefined })).toEqual({ follow: true, label: '上手指南' });
        expect(titleDialogState({ id: 'd1', title: '上手指南', sidebar_label: null })).toEqual({ follow: true, label: '上手指南' });
    });
    it('目录名称与标题相同视为跟随', () => {
        expect(titleDialogState({ id: 'd1', title: '上手指南', sidebar_label: '上手指南' })).toEqual({ follow: true, label: '上手指南' });
    });
    it('独立目录名称初始化为不跟随并保留该名称', () => {
        expect(titleDialogState({ id: 'd1', title: '上手指南', sidebar_label: '快速开始' })).toEqual({ follow: false, label: '快速开始' });
    });
});

describe('修改章节标题：提交载荷', () => {
    it('跟随时提交 null（目录跟随标题）', () => {
        expect(titlePayload(' 上手指南 ', true, '忽略此输入')).toEqual({ title: '上手指南', sidebar_label: null });
    });
    it('独立目录名称时提交修剪后的名称', () => {
        expect(titlePayload('上手指南', false, ' 快速开始 ')).toEqual({ title: '上手指南', sidebar_label: '快速开始' });
    });
    it('空白输入保留为空串，由弹窗校验拦截', () => {
        expect(titlePayload('   ', true, '')).toEqual({ title: '', sidebar_label: null });
    });
});
