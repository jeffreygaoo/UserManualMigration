export async function copyTextToClipboard(text: string): Promise<void> {
    if (navigator.clipboard?.writeText) {
        try { await navigator.clipboard.writeText(text); return; } catch { /* Try the HTTP-compatible path. */ }
    }
    const previous = document.activeElement;
    const field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true;
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.append(field);
    try {
        field.focus();
        field.select();
        if (!document.execCommand('copy')) throw new Error('Clipboard copy was refused');
    } finally {
        field.remove();
        if (previous instanceof HTMLElement) previous.focus();
    }
}
