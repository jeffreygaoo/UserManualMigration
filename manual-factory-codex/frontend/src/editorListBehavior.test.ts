// @vitest-environment jsdom
// 列表行为测试：阶段1固化复现（it.fails 为当前已知缺陷的期望行为），
// 阶段2修复后应将 it.fails 恢复为 it 并全部通过。
// 覆盖 docs/EDITOR_LIST_DESIGN.md §2 用户操作规则与 §3 编号及列表边界。
import { describe, expect, it } from 'vitest';
import { Editor, type JSONContent } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Markdown } from '@tiptap/markdown';
import Image from '@tiptap/extension-image';
import { Table, TableRow, TableHeader, TableCell } from '@tiptap/extension-table';
import { EditorListBehavior } from './editorListBehavior';

function makeEditor(markdown: string): Editor {
    return new Editor({
        extensions: [EditorListBehavior, StarterKit, Markdown, Image, Table.configure({ resizable: false }), TableRow, TableHeader, TableCell],
        content: markdown,
        contentType: 'markdown' as never,
    });
}

/** 以 JSON 文档为初始内容（初始 doc 不进入撤销历史）。 */
function makeEditorFromJSON(content: JSONContent): Editor {
    return new Editor({
        extensions: [EditorListBehavior, StarterKit, Markdown, Image, Table.configure({ resizable: false }), TableRow, TableHeader, TableCell],
        content,
    });
}

/** 查找文本在 doc 中的绝对位置。 */
function findText(editor: Editor, text: string): { start: number; end: number } | null {
    let found: { start: number; end: number } | null = null;
    editor.state.doc.descendants((node, pos) => {
        if (found || !node.isText || !node.text || !node.text.includes(text)) return true;
        const offset = node.text.indexOf(text);
        found = { start: pos + offset, end: pos + offset + text.length };
        return false;
    });
    return found;
}

function cursorAfter(editor: Editor, text: string) {
    const hit = findText(editor, text);
    if (!hit) throw new Error(`未找到文本: ${text}`);
    editor.commands.setTextSelection(hit.end);
}

function cursorBefore(editor: Editor, text: string) {
    const hit = findText(editor, text);
    if (!hit) throw new Error(`未找到文本: ${text}`);
    editor.commands.setTextSelection(hit.start);
}

/** 派发 keydown 走真实快捷键链路，返回事件以检查 preventDefault。 */
function press(editor: Editor, key: string, opts: { shift?: boolean } = {}) {
    const event = new KeyboardEvent('keydown', { key, shiftKey: !!opts.shift, bubbles: true, cancelable: true });
    editor.view.dom.dispatchEvent(event);
    return event;
}

function typeText(editor: Editor, text: string) {
    editor.commands.insertContent(text);
}

/** DOM 中每个 ol 的 start 与项目文本。 */
function domLists(editor: Editor) {
    return Array.from(editor.view.dom.querySelectorAll('ol')).map(ol => ({
        start: Number(ol.getAttribute('start') ?? 1),
        items: Array.from(ol.children).filter(el => el.tagName === 'LI').map(li => li.textContent?.trim() ?? ''),
    }));
}

/** 从 JSON 提取列表结构签名。 */
function listSignature(node: JSONContent): unknown[] {
    const out: unknown[] = [];
    const walk = (n: JSONContent) => {
        if (n.type === 'orderedList' || n.type === 'bulletList') {
            out.push({
                type: n.type,
                start: n.attrs?.start ?? 1,
                items: (n.content ?? []).map(item => ({
                    text: (item.content ?? []).map(c => c.type === 'paragraph' ? (c.content ?? []).map(t => t.text ?? '').join('') : `[${c.type}]`).join('|'),
                    children: (item.content ?? []).filter(c => c.type === 'orderedList' || c.type === 'bulletList').map(c => ({ type: c.type, start: c.attrs?.start ?? 1, count: (c.content ?? []).length })),
                })),
            });
        }
        for (const child of n.content ?? []) walk(child);
    };
    walk(node);
    return out;
}

/** 模拟保存→重新加载：getMarkdown 后新编辑器解析。 */
function reload(editor: Editor): Editor {
    const reloaded = makeEditor(editor.getMarkdown());
    editor.destroy();
    return reloaded;
}

const SEED = '# 标题\n\n1. 第一项\n2. 第二项\n3. 第三项\n\n正文段落。';

describe('回归: 当前正确行为（阶段2不得破坏）', () => {
    it('Enter 在非空项拆分同级项目', () => {
        const editor = makeEditor(SEED);
        cursorAfter(editor, '第二项');
        press(editor, 'Enter');
        expect(listSignature(editor.getJSON())).toEqual([{ type: 'orderedList', start: 1, items: [
            { text: '第一项', children: [] }, { text: '第二项', children: [] }, { text: '', children: [] }, { text: '第三项', children: [] },
        ] }]);
        editor.destroy();
    });

    it('Shift+Enter 软换行不产生新编号', () => {
        const editor = makeEditor(SEED);
        cursorAfter(editor, '第二项');
        press(editor, 'Enter', { shift: true });
        typeText(editor, '续行');
        expect(listSignature(editor.getJSON())).toEqual([{ type: 'orderedList', start: 1, items: [
            { text: '第一项', children: [] }, { text: '第二项续行', children: [] }, { text: '第三项', children: [] },
        ] }]);
        editor.destroy();
    });

    it('Tab 下沉为前项子列表，子列表独立从 1 编号', () => {
        const editor = makeEditor(SEED);
        cursorAfter(editor, '第三项');
        press(editor, 'Tab');
        // 签名遍历包含嵌套列表：外层列表 + 子列表各一条
        expect(listSignature(editor.getJSON())).toEqual([
            { type: 'orderedList', start: 1, items: [
                { text: '第一项', children: [] },
                { text: '第二项|[orderedList]', children: [{ type: 'orderedList', start: 1, count: 1 }] },
            ] },
            { type: 'orderedList', start: 1, items: [{ text: '第三项', children: [] }] },
        ]);
        expect(domLists(editor).filter(l => l.items.length)).toHaveLength(2);
        editor.destroy();
    });

    it('首项 Tab 无合法前项时不修改正文', () => {
        const editor = makeEditor(SEED);
        cursorAfter(editor, '第一项');
        const before = JSON.stringify(listSignature(editor.getJSON()));
        press(editor, 'Tab');
        expect(JSON.stringify(listSignature(editor.getJSON()))).toBe(before);
        editor.destroy();
    });

    it('首项起点 Backspace 退出列表', () => {
        const editor = makeEditor(SEED);
        cursorBefore(editor, '第一项');
        press(editor, 'Backspace');
        expect(listSignature(editor.getJSON())).toEqual([{ type: 'orderedList', start: 1, items: [
            { text: '第二项', children: [] }, { text: '第三项', children: [] },
        ] }]);
        expect(editor.getMarkdown()).toContain('第一项');
        editor.destroy();
    });

    it('子项起点 Backspace 提升一级为父列表同级项目', () => {
        const editor = makeEditor('# 标题\n\n1. 第一项\n2. 第二项\n   1. 子项\n3. 第三项');
        cursorBefore(editor, '子项');
        press(editor, 'Backspace');
        expect(listSignature(editor.getJSON())).toEqual([{ type: 'orderedList', start: 1, items: [
            { text: '第一项', children: [] }, { text: '第二项', children: [] }, { text: '子项', children: [] }, { text: '第三项', children: [] },
        ] }]);
        editor.destroy();
    });

    it('非 1 起始编号经编辑与往返保留', () => {
        const editor = makeEditor('# 标题\n\n5. 甲项\n6. 乙项\n7. 丙项');
        expect(domLists(editor)).toEqual([{ start: 5, items: ['甲项', '乙项', '丙项'] }]);
        const reloaded = reload(editor);
        expect(domLists(reloaded)).toEqual([{ start: 5, items: ['甲项', '乙项', '丙项'] }]);
        reloaded.destroy();
    });

    it('软换行行首 Backspace 不触发层级操作（非项目起点）', () => {
        const editor = makeEditor(SEED);
        cursorAfter(editor, '第二项');
        press(editor, 'Enter', { shift: true }); // 光标此时位于软换行行首
        const before = JSON.stringify(listSignature(editor.getJSON()));
        press(editor, 'Backspace');
        expect(JSON.stringify(listSignature(editor.getJSON()))).toBe(before);
        editor.destroy();
    });

    it('段落分隔的相邻有序列表保持独立并保留各自起始编号（往返）', () => {
        const editor = makeEditor('# 标题\n\n1. 甲项\n2. 乙项\n\n过渡段落\n\n2. 丙项\n3. 丁项');
        const expected = [
            { type: 'orderedList', start: 1, items: [{ text: '甲项', children: [] }, { text: '乙项', children: [] }] },
            { type: 'orderedList', start: 2, items: [{ text: '丙项', children: [] }, { text: '丁项', children: [] }] },
        ];
        expect(listSignature(editor.getJSON())).toEqual(expected);
        const reloaded = reload(editor);
        expect(listSignature(reloaded.getJSON())).toEqual(expected);
        reloaded.destroy();
    });
});

describe('阶段2: 修复后的列表行为', () => {
    it('非首项起点 Backspace 与前项合并，列表保持一个', () => {
        const editor = makeEditor(SEED);
        cursorBefore(editor, '第二项');
        press(editor, 'Backspace');
        expect(listSignature(editor.getJSON())).toEqual([{ type: 'orderedList', start: 1, items: [
            { text: '第一项第二项', children: [] }, { text: '第三项', children: [] },
        ] }]);
        editor.destroy();
    });

    it('空顶层项 Backspace 删除空项并保持列表连续', () => {
        const editor = makeEditor(SEED);
        cursorAfter(editor, '第二项');
        press(editor, 'Enter'); // 产生空项
        press(editor, 'Backspace');
        expect(listSignature(editor.getJSON())).toEqual([{ type: 'orderedList', start: 1, items: [
            { text: '第一项', children: [] }, { text: '第二项', children: [] }, { text: '第三项', children: [] },
        ] }]);
        editor.destroy();
    });

    it('空顶层项 Enter 退出列表，后续项目顺延重编号', () => {
        const editor = makeEditor(SEED);
        cursorAfter(editor, '第二项');
        press(editor, 'Enter'); // 空项
        press(editor, 'Enter'); // 退出列表
        // 编辑器显示：1、2 后接空段落，第三项编号顺延为 3（与刷新后一致）
        expect(domLists(editor)).toEqual([
            { start: 1, items: ['第一项', '第二项'] },
            { start: 3, items: ['第三项'] },
        ]);
        const reloaded = reload(editor);
        // 刷新后视觉编号保持 1、2、3 连续
        const items: { text: string; number: number }[] = [];
        reloaded.view.dom.querySelectorAll('ol').forEach(ol => {
            const start = Number(ol.getAttribute('start') ?? 1);
            Array.from(ol.children).filter(el => el.tagName === 'LI').forEach((li, i) => items.push({ text: li.textContent?.trim() ?? '', number: start + i }));
        });
        expect(items).toEqual([
            { text: '第一项', number: 1 }, { text: '第二项', number: 2 }, { text: '第三项', number: 3 },
        ]);
        reloaded.destroy();
    });

    it('列表无合法前项时 Tab 事件被消费（不转移焦点）', () => {
        const editor = makeEditor(SEED);
        cursorAfter(editor, '第一项');
        const event = press(editor, 'Tab');
        expect(event.defaultPrevented).toBe(true);
        editor.destroy();
    });

    it('拆分产生的相邻兼容列表片段衔接，不产生重复编号', () => {
        const editor = makeEditor('# 标题\n\n1. 第一项\n2. 第二项\n3. 第三项');
        cursorAfter(editor, '第二项');
        press(editor, 'Enter');
        typeText(editor, '新增项');
        cursorBefore(editor, '新增项');
        press(editor, 'Backspace');
        // 不论合并语义如何，正文中的有序列表编号必须无重复：单段列表或合并结果
        const dom = domLists(editor);
        const starts = dom.map(l => l.start);
        expect(starts.filter(s => s === 1)).toHaveLength(1);
        editor.destroy();
    });

    it('空子项 Enter 提升一级为父列表项目，不退出全部列表', () => {
        const editor = makeEditor('# 标题\n\n1. 第一项\n2. 第二项\n   1. 子项\n3. 第三项');
        cursorAfter(editor, '子项');
        press(editor, 'Enter'); // 空子项
        press(editor, 'Enter'); // 提升一级
        expect(listSignature(editor.getJSON())).toEqual([
            { type: 'orderedList', start: 1, items: [
                { text: '第一项', children: [] },
                { text: '第二项|[orderedList]', children: [{ type: 'orderedList', start: 1, count: 1 }] },
                { text: '', children: [] },
                { text: '第三项', children: [] },
            ] },
            { type: 'orderedList', start: 1, items: [{ text: '子项', children: [] }] },
        ]);
        editor.destroy();
    });

    it('顶层中项 Shift-Tab 转普通段落，后续项目顺延重编号', () => {
        const editor = makeEditor('# 标题\n\n1. 第一项\n2. 第二项\n3. 第三项');
        cursorAfter(editor, '第二项');
        press(editor, 'Tab', { shift: true });
        expect(domLists(editor)).toEqual([
            { start: 1, items: ['第一项'] },
            { start: 2, items: ['第三项'] },
        ]);
        expect(editor.getMarkdown()).toContain('第二项');
        const reloaded = reload(editor);
        expect(domLists(reloaded)).toEqual([
            { start: 1, items: ['第一项'] },
            { start: 2, items: ['第三项'] },
        ]);
        reloaded.destroy();
    });

    it('合并保留当前及下级内容', () => {
        const editor = makeEditor('# 标题\n\n1. 第一项\n2. 第二项\n   1. 子甲\n   2. 子乙\n3. 第三项');
        cursorBefore(editor, '第二项');
        press(editor, 'Backspace');
        expect(listSignature(editor.getJSON())).toEqual([
            { type: 'orderedList', start: 1, items: [
                { text: '第一项第二项|[orderedList]', children: [{ type: 'orderedList', start: 1, count: 2 }] },
                { text: '第三项', children: [] },
            ] },
            { type: 'orderedList', start: 1, items: [{ text: '子甲', children: [] }, { text: '子乙', children: [] }] },
        ]);
        editor.destroy();
    });

    it('撤销一次恢复完整列表结构', () => {
        const editor = makeEditor(SEED);
        cursorBefore(editor, '第二项');
        press(editor, 'Backspace'); // 合并
        expect(listSignature(editor.getJSON())).toHaveLength(1);
        editor.commands.undo();
        expect(listSignature(editor.getJSON())).toEqual([{ type: 'orderedList', start: 1, items: [
            { text: '第一项', children: [] }, { text: '第二项', children: [] }, { text: '第三项', children: [] },
        ] }]);
        editor.commands.redo();
        expect(listSignature(editor.getJSON())).toHaveLength(1);
        editor.destroy();
    });

    it('跨项选区 Tab 被消费且不改变结构', () => {
        const editor = makeEditor(SEED);
        const hit = findText(editor, '第一项')!;
        const end = findText(editor, '第二项')!;
        editor.commands.setTextSelection({ from: hit.end, to: end.end });
        const before = JSON.stringify(listSignature(editor.getJSON()));
        const event = press(editor, 'Tab');
        expect(event.defaultPrevented).toBe(true);
        expect(JSON.stringify(listSignature(editor.getJSON()))).toBe(before);
        editor.destroy();
    });

    it('表格单元格内的列表 Tab 不被拦截（保留表格导航）', () => {
        const editor = makeEditor('# 标题\n\n正文。');
        cursorAfter(editor, '正文。');
        editor.commands.insertTable({ rows: 2, cols: 2, withHeaderRow: true });
        typeText(editor, '项一');
        editor.commands.toggleOrderedList();
        const before = JSON.stringify(listSignature(editor.getJSON()));
        press(editor, 'Tab');
        expect(JSON.stringify(listSignature(editor.getJSON()))).toBe(before);
        editor.destroy();
    });

    it('子项提升一级后，随行余项子列表独立从 1 编号', () => {
        const editor = makeEditor('# 标题\n\n1. 第一项\n2. 第二项\n   3. 子甲\n   4. 子乙\n   5. 子丙\n3. 第三项');
        cursorBefore(editor, '子乙');
        press(editor, 'Backspace');
        expect(listSignature(editor.getJSON())).toEqual([
            { type: 'orderedList', start: 1, items: [
                { text: '第一项', children: [] },
                { text: '第二项|[orderedList]', children: [{ type: 'orderedList', start: 3, count: 1 }] },
                { text: '子乙|[orderedList]', children: [{ type: 'orderedList', start: 1, count: 1 }] },
                { text: '第三项', children: [] },
            ] },
            { type: 'orderedList', start: 3, items: [{ text: '子甲', children: [] }] },
            { type: 'orderedList', start: 1, items: [{ text: '子丙', children: [] }] },
        ]);
        editor.destroy();
    });

    it('无序列表同样遵守合并与衔接规则', () => {
        const editor = makeEditor('# 标题\n\n- 甲项\n- 乙项\n- 丙项');
        cursorBefore(editor, '乙项');
        press(editor, 'Backspace');
        expect(listSignature(editor.getJSON())).toEqual([{ type: 'bulletList', start: 1, items: [
            { text: '甲项乙项', children: [] }, { text: '丙项', children: [] },
        ] }]);
        editor.destroy();
    });

    it('工具栏缩进命令与 Tab 快捷键行为一致', async () => {
        const { indentSelection, outdentSelection, indentAvailability, outdentAvailability } = await import('./editorListBehavior');
        const editor = makeEditor(SEED);
        cursorAfter(editor, '第三项');
        expect(indentAvailability(editor).can).toBe(true);
        expect(indentSelection(editor)).toBe(true);
        expect(listSignature(editor.getJSON())).toEqual([
            { type: 'orderedList', start: 1, items: [
                { text: '第一项', children: [] },
                { text: '第二项|[orderedList]', children: [{ type: 'orderedList', start: 1, count: 1 }] },
            ] },
            { type: 'orderedList', start: 1, items: [{ text: '第三项', children: [] }] },
        ]);
        expect(outdentAvailability(editor).can).toBe(true);
        expect(outdentSelection(editor)).toBe(true);
        expect(listSignature(editor.getJSON())).toEqual([{ type: 'orderedList', start: 1, items: [
            { text: '第一项', children: [] }, { text: '第二项', children: [] }, { text: '第三项', children: [] },
        ] }]);
        // 首项无可下沉前项：命令不可用且不改变正文
        cursorAfter(editor, '第一项');
        expect(indentAvailability(editor).can).toBe(false);
        expect(indentAvailability(editor).reason).toContain('前一个同级项目');
        const before = JSON.stringify(listSignature(editor.getJSON()));
        expect(indentSelection(editor)).toBe(false);
        expect(JSON.stringify(listSignature(editor.getJSON()))).toBe(before);
        editor.destroy();
    });

    it('接续前一列表仅在紧邻同类型列表时可用且可撤销', async () => {
        const { continuePreviousList, continuePreviousListAvailability } = await import('./editorListBehavior');
        // 直接构造相邻但独立的两个有序列表（可由历史内容或撤销产生）；
        // toggleOrderedList 会自动合并相邻列表，无法用其构造该场景
        const editor = makeEditorFromJSON({
            type: 'doc',
            content: [
                { type: 'orderedList', content: [
                    { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '甲项' }] }] },
                    { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '乙项' }] }] },
                ] },
                { type: 'orderedList', attrs: { start: 3 }, content: [
                    { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '丙项' }] }] },
                ] },
            ],
        });
        cursorAfter(editor, '丙项');
        expect(listSignature(editor.getJSON())).toHaveLength(2);
        expect(continuePreviousListAvailability(editor).can).toBe(true);
        expect(continuePreviousList(editor)).toBe(true);
        expect(listSignature(editor.getJSON())).toEqual([{ type: 'orderedList', start: 1, items: [
            { text: '甲项', children: [] }, { text: '乙项', children: [] }, { text: '丙项', children: [] },
        ] }]);
        editor.commands.undo();
        expect(listSignature(editor.getJSON())).toHaveLength(2);
        // 段落隔开时不提供接续
        const editor2 = makeEditor('# 标题\n\n1. 甲项\n2. 乙项\n\n过渡段落\n\n2. 丙项\n3. 丁项');
        cursorAfter(editor2, '丙项');
        expect(continuePreviousListAvailability(editor2).can).toBe(false);
        expect(continuePreviousList(editor2)).toBe(false);
        editor2.destroy();
        editor.destroy();
    });
});

describe('阶段4: 保存与交付（Markdown 往返）', () => {
    it('嵌套结构与非 1 起点往返保持一致', () => {
        const editor = makeEditor('# 标题\n\n5. 第五项\n6. 第六项\n   1. 子项甲\n   2. 子项乙\n7. 第七项');
        const before = listSignature(editor.getJSON());
        // 签名遍历包含嵌套列表：外层列表 + 子列表各一条
        expect(before).toEqual([
            { type: 'orderedList', start: 5, items: [
                { text: '第五项', children: [] },
                { text: '第六项|[orderedList]', children: [{ type: 'orderedList', start: 1, count: 2 }] },
                { text: '第七项', children: [] },
            ] },
            { type: 'orderedList', start: 1, items: [
                { text: '子项甲', children: [] }, { text: '子项乙', children: [] },
            ] },
        ]);
        const markdown = editor.getMarkdown();
        const reloaded = reload(editor);
        expect(listSignature(reloaded.getJSON())).toEqual(before);
        expect(reloaded.getMarkdown()).toBe(markdown);
        reloaded.destroy();
    });

    it('项内多段落与软换行往返不丢字且收敛', () => {
        const editor = makeEditor('# 标题\n\n1. 第一项\n\n   补充段落\n\n2. 第二项\n   行一\n   行二');
        // 初始解析：续行缩进保留为文本内空格
        expect(listSignature(editor.getJSON())).toEqual([{ type: 'orderedList', start: 1, items: [
            { text: '第一项|补充段落', children: [] },
            { text: '第二项\n 行一\n 行二', children: [] },
        ] }]);
        const first = reload(editor);
        // 首次往返归一化续行缩进，但文字内容不丢
        const normalized = listSignature(first.getJSON());
        expect(JSON.stringify(normalized)).toContain('行一');
        expect(JSON.stringify(normalized)).toContain('行二');
        expect(JSON.stringify(normalized)).toContain('补充段落');
        // 再次往返结构与 Markdown 输出稳定
        const second = reload(first);
        expect(listSignature(second.getJSON())).toEqual(normalized);
        expect(second.getMarkdown()).toBe(first.getMarkdown());
        second.destroy();
    });

    it('列表内图片引用往返不变', () => {
        const editor = makeEditor('# 标题\n\n1. 第一步\n\n   ![操作截图](/assets/operation.png)\n2. 第二步');
        const srcOf = (e: Editor) => {
            const sources: string[] = [];
            e.state.doc.descendants(node => { if (node.type.name === 'image') sources.push(node.attrs.src); return true; });
            return sources;
        };
        expect(srcOf(editor)).toEqual(['/assets/operation.png']);
        const reloaded = reload(editor);
        expect(srcOf(reloaded)).toEqual(['/assets/operation.png']);
        // 首次往返图片由项内块级变为段内行内，续行空格归一化（语义等价，引用保留）
        const stable = reload(reloaded);
        expect(srcOf(stable)).toEqual(['/assets/operation.png']);
        const converged = reload(stable);
        expect(srcOf(converged)).toEqual(['/assets/operation.png']);
        expect(listSignature(converged.getJSON())).toEqual(listSignature(stable.getJSON()));
        expect(converged.getMarkdown()).toBe(stable.getMarkdown());
        converged.destroy();
    });

    it('层级命令撤销与重做各恢复一层', () => {
        const editor = makeEditor(SEED);
        cursorAfter(editor, '第二项');
        press(editor, 'Tab');
        expect(listSignature(editor.getJSON())).toEqual([
            { type: 'orderedList', start: 1, items: [
                { text: '第一项|[orderedList]', children: [{ type: 'orderedList', start: 1, count: 1 }] },
                { text: '第三项', children: [] },
            ] },
            { type: 'orderedList', start: 1, items: [{ text: '第二项', children: [] }] },
        ]);
        editor.commands.undo();
        expect(listSignature(editor.getJSON())).toEqual([{ type: 'orderedList', start: 1, items: [
            { text: '第一项', children: [] }, { text: '第二项', children: [] }, { text: '第三项', children: [] },
        ] }]);
        editor.commands.redo();
        expect(listSignature(editor.getJSON())).toEqual([
            { type: 'orderedList', start: 1, items: [
                { text: '第一项|[orderedList]', children: [{ type: 'orderedList', start: 1, count: 1 }] },
                { text: '第三项', children: [] },
            ] },
            { type: 'orderedList', start: 1, items: [{ text: '第二项', children: [] }] },
        ]);
        editor.destroy();
    });
});
