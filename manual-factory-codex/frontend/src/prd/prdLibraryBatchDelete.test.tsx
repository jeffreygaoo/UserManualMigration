// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Api } from '../api';
import type { Actor } from '../types';
import { DialogProvider } from '../ui';
import PrdLibrary from './PrdLibrary';
import {
    EMPTY_RICH_DOC,
    type PrdRequirementBatchDeleteResult,
    type PrdRequirementDetail,
    type PrdRequirementSummary,
} from './types';

vi.mock('./PrdRichEditor', () => ({ default: () => null }));

const first: PrdRequirementSummary = {
    id: 'first',
    req_code: 'REQ-01',
    title: '创建环境',
    product_line_id: 'line',
    product_line_name: '开发平台',
    module_name: '开发',
    submodule_name: '',
    edit_status: 'published',
    implementation_status: 'implemented',
    latest_version_id: 'v1',
    latest_version_no: 1,
    draft_count: 0,
    pending_items: [],
    dependencies: [],
    applicable_versions: [],
    updated_at: '2026-12-18',
};
const second = { ...first, id: 'second', req_code: 'REQ-02', title: '提交任务', referenced_project_count: 0 };
const referenced = { ...first, id: 'referenced', req_code: 'REQ-03', title: '查看结果', referenced_project_count: 2 };
const success: PrdRequirementBatchDeleteResult = {
    deleted_ids: [first.id],
    deleted_count: 1,
    removed_versions: 1,
    removed_assets: 0,
    skipped_in_use: [],
    not_found_ids: [],
    cleanup_pending: false,
};
const skippedSecond = { id: second.id, req_code: second.req_code, title: second.title, project_count: 1 };

function makeDetail(requirement: PrdRequirementSummary): PrdRequirementDetail {
    return {
        ...requirement,
        versions: [{
            ...requirement,
            id: 'v1',
            requirement_id: requirement.id,
            version_no: 1,
            status: 'published',
            preconditions: EMPTY_RICH_DOC,
            description: EMPTY_RICH_DOC,
            constraints: EMPTY_RICH_DOC,
            source_batch_id: null,
            source_filename: '',
            source_path: '',
            source_locator: {},
            published_by: null,
            published_at: null,
            created_by: 'admin',
            created_at: requirement.updated_at,
        }],
    };
}

describe('standard requirement library batch deletion', () => {
    let container: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        container = document.createElement('div');
        document.body.append(container);
        root = createRoot(container);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        container.remove();
        vi.unstubAllGlobals();
    });

    async function mount(role: Actor['role'] = 'admin', result = success) {
        let requirements = [first, second, referenced];
        const get = vi.fn(async (path: string) => {
            if (path === '/prd/product-lines') {
                return [{ id: 'line', name: '开发平台', requirement_count: requirements.length }];
            }
            if (path === '/prd/requirements' || path === '/prd/requirements?product_line_id=line') return requirements;
            const requirement = requirements.find((item) => path === `/prd/requirements/${item.id}`);
            if (requirement) return makeDetail(requirement);
            throw new Error(`Unexpected GET ${path}`);
        });
        const send = vi.fn(async () => {
            requirements = requirements.filter((item) => !result.deleted_ids.includes(item.id)).map((item) => {
                const skipped = result.skipped_in_use.find((entry) => entry.id === item.id);
                return skipped ? { ...item, referenced_project_count: skipped.project_count } : item;
            });
            return result;
        });
        await act(async () => {
            root.render(
                <DialogProvider>
                    <PrdLibrary api={{ get, send } as unknown as Api} actor={{ id: 'user', username: 'user', role }} />
                </DialogProvider>,
            );
        });
        return { get, send };
    }

    function byTestId<T extends HTMLElement = HTMLElement>(id: string) {
        return container.querySelector<T>(`[data-testid="${id}"]`)!;
    }

    function button(label: string) {
        return [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === label)!;
    }

    async function click(element: HTMLElement) {
        expect(element).toBeTruthy();
        await act(async () => element.click());
    }

    it('hides the entry point from non-admins', async () => {
        await mount('editor');
        expect(byTestId('prd-lib-batch-toggle')).toBeNull();
    });

    it('selects only unreferenced requirements and leaves referenced rows openable', async () => {
        await mount();
        await click(byTestId('prd-lib-batch-toggle'));
        const locked = byTestId<HTMLInputElement>('prd-lib-select-referenced');
        expect(locked.disabled).toBe(true);
        expect(locked.title).toBe('已被 2 个项目引用，暂不支持物理删除，请改用归档');
        expect(byTestId('prd-library-row-referenced').textContent).toContain('已引用 2 项目');

        await click(byTestId('prd-library-row-first'));
        expect(byTestId<HTMLInputElement>('prd-lib-select-first').checked).toBe(true);
        expect(byTestId('prd-lib-drawer')).toBeNull();
        await click(byTestId('prd-lib-select-first'));
        expect(byTestId<HTMLInputElement>('prd-lib-select-first').checked).toBe(false);

        await click(button('全选当前可删 (2)'));
        expect(byTestId<HTMLInputElement>('prd-lib-select-first').checked).toBe(true);
        expect(byTestId<HTMLInputElement>('prd-lib-select-second').checked).toBe(true);
        expect(locked.checked).toBe(false);
        expect(byTestId('prd-lib-batch-bar').textContent).toContain('已选 2 条');
        await click(byTestId('prd-library-row-referenced'));
        expect(byTestId('prd-lib-drawer').getAttribute('aria-label')).toContain(referenced.title);
    });

    it('requires confirmation, closes the deleted drawer and refreshes both counts and rows', async () => {
        const { get, send } = await mount();
        await click(byTestId('prd-library-row-first'));
        expect(byTestId('prd-lib-drawer')).toBeTruthy();
        await click(byTestId('prd-lib-batch-toggle'));
        await click(byTestId('prd-lib-select-first'));
        await click(byTestId('prd-lib-batch-delete-btn'));
        expect(document.body.textContent).toContain('确认批量永久删除');
        expect(send).not.toHaveBeenCalled();
        await click(button('确认删除'));

        expect(send).toHaveBeenCalledExactlyOnceWith('/prd/requirements/batch-delete', 'POST', { requirement_ids: [first.id] });
        expect(get.mock.calls.filter(([path]) => path === '/prd/product-lines')).toHaveLength(2);
        expect(get.mock.calls.filter(([path]) => path === '/prd/requirements')).toHaveLength(2);
        expect(byTestId('prd-lib-drawer')).toBeNull();
        expect(byTestId('prd-library-row-first')).toBeNull();
        expect(container.querySelector('.prd-line-btn .badge')?.textContent).toBe('2');
        expect(byTestId<HTMLButtonElement>('prd-lib-batch-delete-btn').disabled).toBe(true);
        expect(container.querySelector('.toast-success')?.textContent).toContain('已永久删除 1 条标准需求。');
    });

    it('keeps only applicable selections after product-line and search changes', async () => {
        await mount();
        await click(byTestId('prd-lib-batch-toggle'));
        await click(button('全选当前可删 (2)'));
        await click(button('开发平台3'));
        expect(byTestId('prd-lib-batch-bar').textContent).toContain('已选 2 条');

        const input = container.querySelector<HTMLInputElement>('input[placeholder="搜索编号、名称或模块"]')!;
        await act(async () => {
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, second.title);
            input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        expect(byTestId('prd-library-row-first')).toBeNull();
        expect(byTestId<HTMLInputElement>('prd-lib-select-second').checked).toBe(true);
        expect(byTestId('prd-lib-batch-bar').textContent).toContain('已选 1 条');
    });

    it('reports the number of requirements skipped after they gained references', async () => {
        await mount('admin', { ...success, skipped_in_use: [skippedSecond] });
        await click(byTestId('prd-lib-batch-toggle'));
        await click(button('全选当前可删 (2)'));
        await click(byTestId('prd-lib-batch-delete-btn'));
        await click(button('确认删除'));
        expect(container.querySelector('.toast-success')?.textContent).toContain(
            '已永久删除 1 条标准需求，另有 1 条因已被项目引用自动跳过。',
        );
        expect(byTestId<HTMLInputElement>('prd-lib-select-second').disabled).toBe(true);
    });

    it('suggests archiving when all selected requirements are skipped', async () => {
        await mount('admin', {
            ...success,
            deleted_ids: [],
            deleted_count: 0,
            removed_versions: 0,
            skipped_in_use: [skippedSecond],
        });
        await click(byTestId('prd-lib-batch-toggle'));
        await click(byTestId('prd-lib-select-second'));
        await click(byTestId('prd-lib-batch-delete-btn'));
        await click(button('确认删除'));
        expect(container.querySelector('.toast-error')?.textContent).toContain('请改用归档');
        expect(byTestId('prd-lib-batch-bar').textContent).toContain('已选 0 条');
    });
});
