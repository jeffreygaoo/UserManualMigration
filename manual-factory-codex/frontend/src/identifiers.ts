/** Project document UUIDv4 in the existing new_<32 hex> API format. */
export function newDocumentId():string {
    if(typeof globalThis.crypto?.getRandomValues!=='function') {
        throw new Error('当前浏览器不支持安全随机数，请使用较新版本的浏览器创建文章。候选内容仍保留。');
    }
    // Unlike randomUUID, getRandomValues also works when accessing an HTTP server.
    const bytes=globalThis.crypto.getRandomValues(new Uint8Array(16));
    bytes[6]=(bytes[6]&0x0f)|0x40;
    bytes[8]=(bytes[8]&0x3f)|0x80;
    return 'new_'+Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
}
