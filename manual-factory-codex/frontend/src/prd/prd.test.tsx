import { describe, expect, it } from 'vitest';
import { EDIT_LABELS, EMPTY_RICH_DOC, IMPL_LABELS } from './types';

describe('PRD V1.1.0 frontend model helpers', () => {
    it('defines all edit and implementation status labels', () => {
        expect(EDIT_LABELS.draft).toBe('草稿');
        expect(EDIT_LABELS.published).toBe('已发布');
        expect(EDIT_LABELS.archived).toBe('已归档');
        expect(IMPL_LABELS.implemented).toBe('已实现');
        expect(IMPL_LABELS.pending_confirmation).toBe('待确认');
        expect(IMPL_LABELS.not_developed).toBe('未开发');
    });

    it('provides a valid empty Tiptap JSON document', () => {
        expect(EMPTY_RICH_DOC.type).toBe('doc');
        expect(Array.isArray(EMPTY_RICH_DOC.content)).toBe(true);
    });
});
