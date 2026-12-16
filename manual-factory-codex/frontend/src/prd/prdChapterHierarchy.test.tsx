// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Api, ApiError } from '../api';
import { DialogProvider } from '../ui';
import PrdImportReview from './PrdImportReview';
import PrdLibrary from './PrdLibrary';
import PrdPathEditor from './PrdPathEditor';
import { buildRequirementTree } from './PrdRequirementTreeSelect';
import PrdWorkspace from './PrdWorkspace';
import { EMPTY_RICH_DOC, type PrdImportBatch, type PrdImportCandidate, type PrdProductLine, type PrdRequirementSummary, type PrdWorkspaceData } from './types';

vi.mock('./PrdRichEditor', () => ({ default: () => null }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const line: PrdProductLine = { id: 'ai', name: '智算', code_prefix: 'AI', position: 0, requirement_count: 1 };
const requirement: PrdRequirementSummary = {
    id: 'req', req_code: 'REQ-AI-001', title: '操作日志', product_line_id: line.id,
    product_line_name: line.name, module_name: '用户功能', submodule_name: '业务管理 / 公共服务',
    submodule_path: ['业务管理', '公共服务'], edit_status: 'published', implementation_status: 'implemented',
    latest_version_id: 'version', latest_version_no: 1, draft_count: 0, pending_items: [],
    applicable_versions: [], dependencies: [], updated_at: '',
};

function changeInput(input: HTMLInputElement, value: string) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('PRD chapter hierarchy', () => {
    let root: Root;
    let container: HTMLDivElement;

    beforeEach(() => {
        vi.stubGlobal('innerWidth', 1440);
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
    });

    function button(text: string, parent: ParentNode = document) {
        const found = [...parent.querySelectorAll('button')].find((node) =>
            node.textContent?.trim() === text || node.getAttribute('aria-label') === text);
        expect(found).toBeDefined();
        return found!;
    }

    async function click(text: string, parent?: ParentNode) {
        await act(async () => button(text, parent).click());
    }

    async function input(label: string, value: string) {
        const field = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
        expect(field).toBeTruthy();
        await act(async () => changeInput(field, value));
    }

    it('groups structured paths recursively and preserves legacy strings as one segment', () => {
        const [product] = buildRequirementTree([
            requirement,
            { ...requirement, id: 'deeper', submodule_path: ['业务管理', '公共服务', 'API/SDK'] },
            { ...requirement, id: 'legacy', submodule_path: null },
            { ...requirement, id: 'empty', submodule_path: [] },
        ]);
        const [module] = product.children;
        expect(module.leaves.map((leaf) => leaf.id)).toEqual(['empty']);
        expect(module.children.map((branch) => branch.label)).toEqual(['业务管理', '业务管理 / 公共服务']);
        const [service] = module.children[0].children;
        expect(service.leafIds).toEqual(['req', 'deeper']);
        expect(service.leaves[0].id).toBe('req');
        expect(service.children[0]).toMatchObject({ label: 'API/SDK', leafIds: ['deeper'] });
        expect(module.children[1].leaves[0].id).toBe('legacy');
    });

    it('selects existing child segments and edits, reorders, merges and deletes segments without splitting slashes', async () => {
        let result: string[] = [];
        function Editor() {
            const [path, setPath] = useState<string[]>([]);
            return <PrdPathEditor path={path} existingPaths={[['输入 / 输出', 'API/SDK'], ['其他', '设置']]}
                onChange={(next) => { result = next; setPath(next); }} />;
        }
        await act(async () => root.render(<Editor />));
        await click('新增子级');
        await input('子模块', '输入 / 输出');
        await click('新增子级');
        const child = document.querySelector<HTMLInputElement>('input[aria-label="第 2 级子模块"]')!;
        expect([...child.list!.options].map((option) => option.value)).toEqual(['API/SDK']);
        await input('第 2 级子模块', 'API/SDK');
        expect(result).toEqual(['输入 / 输出', 'API/SDK']);
        await click('上移第 2 级');
        expect(result).toEqual(['API/SDK', '输入 / 输出']);
        await click('合并第 1 级与下一级');
        expect(result).toEqual(['API/SDK / 输入 / 输出']);
        await click('新增子级');
        await input('第 2 级子模块', '字'.repeat(121));
        expect(document.querySelector('input[aria-label="第 2 级子模块"]')?.getAttribute('aria-invalid')).toBe('true');
        await click('删除第 2 级');
        expect(result).toEqual(['API/SDK / 输入 / 输出']);
    });

    function makeWorkspace(): PrdWorkspaceData {
        return {
            project: { id: 'p', name: '项目', customer: '', platform_name: '' },
            workspace: { project_id: 'p', document_title: 'PRD', word_template_id: '', draft_revision: 1, updated_at: '' },
            can_edit: true, items: [], latest_review: null,
            toc: ['功能需求', '智算', '用户功能', '业务管理', '公共服务', '操作日志'].map((title, index) => ({
                id: String(index), parent_id: index ? String(index - 1) : null, project_id: 'p', title,
                position: 0, node_kind: 'section', preset_key: '', item_id: null, free_content: EMPTY_RICH_DOC,
                enabled: true, updated_at: '',
            })),
        };
    }

    it('shows full paths on TOC rows, matching parent paths, and guards breadcrumb navigation', async () => {
        const ws = makeWorkspace();
        const api = { get: vi.fn().mockResolvedValue(ws) } as unknown as Api;
        await act(async () => root.render(<DialogProvider><PrdWorkspace api={api} projectId="p" onBack={() => {}} /></DialogProvider>));

        await input('搜索目录标题', '操作日志');
        const row = container.querySelector('[data-testid="toc-node-5"]')!;
        const parents = '功能需求 / 智算 / 用户功能 / 业务管理 / 公共服务';
        expect(row.querySelector('.prd-toc-parent-path')?.textContent).toBe(parents);
        expect(row.querySelector('button.prd-toc-title')?.getAttribute('title')).toBe(`${parents} / 操作日志`);
        await act(async () => (row as HTMLElement).click());
        expect(document.querySelector('input[aria-label="章节标题"]')).toHaveProperty('value', '操作日志');

        const heading = container.querySelector('.prd-req-heading')!;
        const compact = heading.querySelector('.prd-breadcrumb-compact.is-deep')!;
        expect(heading.firstElementChild?.getAttribute('aria-label')).toBe('当前条目的父级路径');
        await act(async () => compact.querySelector('summary')!.click());
        expect(compact.querySelector('details')?.open).toBe(true);

        await input('章节标题', '修改后');
        await click('用户功能', compact.querySelector('details')!);
        const dialog = document.querySelector('[data-testid="prd-unsaved-leave-dialog"]')!;
        expect(dialog).toBeTruthy();
        await click('取消', dialog);
        expect(document.querySelector('input[aria-label="章节标题"]')).toHaveProperty('value', '修改后');
        await click('用户功能', compact.querySelector('details')!);
        const discard = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="prd-unsaved-leave-dialog"] button')]
            .find((node) => node.textContent?.includes('放弃'))!;
        await act(async () => discard.click());
        expect(document.querySelector('input[aria-label="章节标题"]')).toHaveProperty('value', '用户功能');
    });

    it('keeps the selection on a stale adopt preview and requires a second confirmation', async () => {
        const ws = makeWorkspace();
        let revision = 1;
        const send = vi.fn(async (path: string) => {
            if (path.endsWith('/preview')) return {
                to_adopt: [requirement], duplicates: [], suggested_dependencies: [], pending_summary: [],
                project_revision: revision, plan_digest: `digest-${revision}`,
                planned_nodes: [{ temp_id: 'new', parent_id: '5', title: '需求示例', node_kind: 'requirement', action: 'create', depth: 7 }],
                depth_warnings: [{ path: ['测试叶节点'], depth: 9, overflow: 1, title: '测试叶节点' }],
                scope_expansions: [{ toc_node_id: '5', title: '操作日志' }],
            };
            revision++;
            throw new ApiError('REVISION_CONFLICT', 409, '预览已过期');
        });
        const get = vi.fn(async (path: string) => path.includes('/requirements') ? [requirement] :
            path.endsWith('/product-lines') ? [line] : ws);
        await act(async () => root.render(<DialogProvider><PrdWorkspace api={{ get, send } as unknown as Api} projectId="p" onBack={() => {}} /></DialogProvider>));
        await click('选配需求');
        const modal = document.querySelector('.modal')!;
        await act(async () => [...modal.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].at(-1)!.click());
        await click('预览纳入范围 (1)', modal);
        expect(modal.textContent).toContain('公共服务 / 操作日志 / 需求示例');
        expect(modal.textContent).toContain('超出 1 级');
        expect(modal.textContent).toContain('自动启用以下祖先章节');
        await click('确认纳入项目', modal);
        expect(send).toHaveBeenCalledTimes(3);
        expect(send.mock.calls.map(([path]) => path.split('/').at(-1))).toEqual(['preview', 'commit', 'preview']);
        expect(send).toHaveBeenNthCalledWith(2, '/prd/projects/p/adopt/commit', 'POST',
            expect.objectContaining({ requirement_ids: ['req'], expected_revision: 1, plan_digest: 'digest-1' }));
        expect(modal.textContent).toContain('请核对最新预览后再次确认');
        expect(button('预览纳入范围 (1)', modal)).toBeTruthy();
    });

    it('saves a new standard requirement with a structured path longer than 120 characters', async () => {
        const send = vi.fn().mockResolvedValue({ ...requirement, versions: [] });
        const api = { get: vi.fn(async (path: string) => path === '/prd/product-lines' ? [line] :
            path === '/prd/requirements/req' ? { ...requirement, versions: [] } : [requirement]), send } as unknown as Api;
        await act(async () => root.render(
            <DialogProvider><PrdLibrary api={api} actor={{ id: 'admin', username: 'admin', role: 'admin' }} /></DialogProvider>,
        ));
        await click('新增标准子功能');
        await input('子功能名称', '新的功能');
        await input('模块名称', '用户功能');
        await click('新增子级');
        const first = '输入 / 输出'.repeat(16);
        const second = 'API/SDK'.repeat(12);
        await input('子模块', ` ${first} `);
        await click('新增子级');
        await input('第 2 级子模块', second);
        await click('暂存草稿');
        expect(send).toHaveBeenCalledWith('/prd/requirements', 'POST',
            expect.objectContaining({ submodule_path: [first, second] }));
    });

    it('saves adjusted Word candidate paths as arrays', async () => {
        const candidate: PrdImportCandidate = {
            id: 'c', batch_id: 'b', title: '待审核功能', module_name: '用户功能',
            submodule_name: '旧名称', submodule_path: ['输入 / 输出', '公共服务'],
            source_path: '源标题', status: 'pending', implementation_status: 'implemented',
            pending_items: [], diagnostics: [], source_locator: {}, position: 0, mapping_mode: 'heading',
            preconditions: EMPTY_RICH_DOC, description: EMPTY_RICH_DOC, constraints: EMPTY_RICH_DOC,
            target_req_id: null, published_req_id: null, published_version_id: null, updated_at: '',
        };
        const batch: PrdImportBatch = {
            id: 'b', product_line_id: 'ai', state: 'succeeded', filename: '需求.docx',
            candidate_count: 1, candidates: [candidate], diagnostics: [], outline: [], existing_requirements: [],
            sha256: '', bytes: 0, parser_version: '', attempts: 1, error_code: null, error_message: null,
            created_by: '', created_at: '', updated_at: '', published_count: 0,
        };
        const send = vi.fn().mockResolvedValue(candidate);
        const api = { get: vi.fn(async (path: string) => path === '/prd/imports' ? [batch] :
            path === '/prd/imports/b' ? batch : []), send } as unknown as Api;
        await act(async () => root.render(<DialogProvider><PrdImportReview api={api} productLines={[line]} selectedLine="ai" /></DialogProvider>));
        await click('编辑 待审核功能');
        expect(document.querySelector('.prd-import-path-details')).toBeTruthy();
        await act(async () => document.querySelector<HTMLElement>('.prd-import-path-details summary')!.click());
        await input('第 2 级子模块', 'API/SDK');
        await click('保存修改');
        expect(send).toHaveBeenCalledWith('/prd/imports/b/candidates/c', 'PUT',
            expect.objectContaining({ submodule_path: ['输入 / 输出', 'API/SDK'] }));
    });
});
