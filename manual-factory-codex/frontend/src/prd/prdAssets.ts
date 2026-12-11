export type PrdUploadScope = { kind: 'standard' | 'project'; id: string };

export async function uploadPrdImageFile(
    file: File,
    uploadScope: PrdUploadScope,
): Promise<{ id: string; src: string; caption: string }> {
    const rawName = (file.name || 'pasted-image').replace(/\.[^.]+$/, '').slice(0, 120) || 'pasted-image';
    const url = `/api/v1/prd/assets/upload?scope_kind=${encodeURIComponent(uploadScope.kind)}&scope_id=${encodeURIComponent(uploadScope.id)}&caption=${encodeURIComponent(rawName)}`;
    const body = typeof file.arrayBuffer === 'function' ? await file.arrayBuffer() : file;
    const resp = await fetch(url, {
        method: 'POST',
        headers: { 'X-Requested-With': 'ManualFactory', 'Content-Type': file.type || 'application/octet-stream' },
        credentials: 'same-origin',
        body,
    });
    if (!resp.ok) {
        const payload = await resp.json().catch(() => null);
        throw new Error(payload?.error?.message || '图片上传失败');
    }
    const uploaded = (await resp.json()) as { id: string; src: string; caption?: string };
    return {
        id: uploaded.id,
        src: uploaded.src,
        caption: uploaded.caption || rawName,
    };
}

export function extractClipboardImageFiles(clipboardData: DataTransfer | null | undefined): File[] {
    if (!clipboardData) return [];
    const files: File[] = [];
    if (clipboardData.files && clipboardData.files.length) {
        for (const f of Array.from(clipboardData.files)) {
            if (f && typeof f.type === 'string' && f.type.startsWith('image/')) {
                files.push(f);
            }
        }
    }
    if (!files.length && clipboardData.items && clipboardData.items.length) {
        for (const item of Array.from(clipboardData.items)) {
            if (item.kind === 'file' && item.type.startsWith('image/')) {
                const f = item.getAsFile();
                if (f) files.push(f);
            }
        }
    }
    return files;
}
