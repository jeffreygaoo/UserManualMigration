export type MaterialProject={id:string;name:string;can_write:boolean;status:string};
export type MaterialItem={id:string;name:string;owner:string;owner_name:string;project_id:string|null;created_at:string;version_id:string;version:number;filename:string;bytes:number;state:string;error_code:string|null};
export type Catalog={items:MaterialItem[];total:number;offset:number;limit:number;can_write:boolean};
export type MaterialVersion={id:string;version:number;filename:string;bytes:number;created_at:string;job:{id:string;state:string;error_code:string|null}|null};
export type MaterialDetail={id:string;name:string;project_id:string|null;can_write:boolean;versions:MaterialVersion[]};
export type MaterialImage={id:string;block_id:string;width:number;height:number;mime:string;caption:string};
export type MaterialBlock={id:string;kind:string;position:number;locator:Record<string,number|boolean>;content:{text?:string;level?:number;rows?:string[][];image_id?:string;caption?:string};references?:{reference:string;state:string;version_id?:string;image_id?:string}[]};
export type ParseReport={job_id:string;state:string;filename:string;error_code:string|null;block_count:number;offset:number;diagnostics:string[];diagnostic_locations?:{code:string;position:number|null;locator:Record<string,number>}[];outline?:{position:number;id:string;title:string;level:number}[];blocks:MaterialBlock[];images:MaterialImage[]};
export type Batch={id:string;name:string;state:string;report:{path?:string;state:string;code?:string}[];entries:{version_id:string;relative_path:string;state:string;job_id:string}[]};
export const states:Record<string,string>={queued:'排队中',running:'解析中',succeeded:'已完成',partial:'部分完成',failed:'失败',open:'等待文件上传',deleted:'已删除'};
export const notes:Record<string,string>={
 SOURCE_LIMIT:'压缩包条目数量或解压后体积超限。',MATERIAL_IMAGE_LIMIT:'插图数量超限，请拆分资料。',MATERIAL_MACRO_UNSUPPORTED:'不支持包含宏的文档。',MATERIAL_FILE_LIMIT:'文件为空或超过大小限制。',
 ASSET_INVALID:'图片损坏或格式不支持。',ASSET_LIMIT:'图片大小或像素超限。',FORBIDDEN:'上传者已停用或不再有写权限。',NOT_FOUND:'素材或项目已移除，无法继续处理。',PROJECT_ARCHIVED:'项目已归档，解析已停止。',REVISION_CONFLICT:'任务状态已变化，请刷新。',STORAGE_QUOTA:'存储容量不足，请清理不用的素材。',DISK_SPACE_LOW:'磁盘可用空间不足。',

 TEXT_DECODED_GB18030:'已按 GB18030 编码读取。',LIST_NUMBERING_NOT_RECONSTRUCTED:'列表文字已保留，原有编号需核对。',MERGED_TABLE_FLATTENED:'合并单元格已转为普通表格，请核对。',NESTED_TABLE_FLATTENED:'嵌套表格已展开，请核对。',
 HEADER_FOOTER_OR_EMBEDDED_OBJECT_NOT_IMPORTED:'页眉、页脚或嵌入对象未导入，请参照原件。',FOOTNOTE_ENDNOTE_OR_COMMENT_NOT_IMPORTED:'脚注、尾注或批注未导入。',FLOATING_GRAPHIC_FIELD_OR_REVISION_REQUIRES_REVIEW:'浮动图形、域或修订需对照原件核对。',
 CHART_OR_SMARTART_NOT_IMPORTED:'图表或 SmartArt 未转换，请参照原件。',HYPERLINK_TARGET_REQUIRES_REVIEW:'链接文字已提取，链接地址需核对。',INLINE_IMAGE_TEXT_ORDER_APPROXIMATE:'段落中图片的位置可能与原件不同。',
 IMAGE_UNSUPPORTED_OR_INVALID:'部分插图格式不支持或内容无效。',IMAGE_FORMAT_UNSUPPORTED:'部分图片格式暂不支持。',IMAGE_REFERENCE_MISSING:'原件中部分图片引用缺失。',IMAGE_REFERENCE_UNSAFE:'部分图片路径不安全，未读取。',EXTERNAL_IMAGE_NOT_FETCHED:'未下载外链图片。',
 NO_CONTENT_EXTRACTED:'没有提取到可用内容，请检查原件。',DOCUMENT_STRUCTURE_UNSUPPORTED:'部分 Word 结构暂不支持。',MATERIAL_TYPE_UNSUPPORTED:'不支持此文件格式。',
 MATERIAL_PARSE_FAILED:'文件无法解析，请检查原件或重新上传。',MATERIAL_DOCX_INVALID:'文件不是有效的 DOCX。',MATERIAL_TYPE_MISMATCH:'文件内容与扩展名不一致。',MATERIAL_ENCODING:'无法识别文本编码，请转换为 UTF-8。',
 MATERIAL_PARSE_TIMEOUT:'解析超过时限，可缩小文件后重试。',MATERIAL_INTERRUPTED:'解析曾中断，可以重试。',MATERIAL_XML_UNSAFE:'文档包含不支持的 XML 结构。',MATERIAL_CHANGED:'文件完整性校验失败，请上传新版本。',ARCHIVE_INVALID:'压缩包损坏、加密或包含不支持的条目。',PATH_ESCAPE:'文件路径不安全。',
 MATERIAL_CONTENT_LIMIT:'提取内容过多，请拆分素材。',MATERIAL_FILE_OR_PATH_LIMIT:'文件过大或目录层级过深。',MATERIAL_DELETED:'素材已删除。',MATERIAL_WORKER_FAILED:'后台处理失败，可以重试。',MATERIAL_BATCH_LIMIT:'批次文件数量或总体积超限。',MATERIAL_DUPLICATE_PATH:'批次中已有同名路径，未覆盖原件。',
};
export const note=(code:string)=>notes[code]||`需要核对：${code}`;
export const bytes=(n:number)=>n>=1024**2?`${(n/1024**2).toFixed(2)} MB`:`${Math.ceil(n/1024)} KB`;
export const imageUrl=(version:string,image:string,full=false)=>`/api/v1/materials/versions/${version}/images/${image}${full?'?thumbnail=false':''}`;
export const supported=(name:string)=>/\.(docx|md|txt|png|jpe?g|webp)$/i.test(name);
