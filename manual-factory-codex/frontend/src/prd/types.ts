export type RichDoc = {
    type: 'doc';
    content?: Array<Record<string, unknown>>;
};

export type ImplementationStatus = 'implemented' | 'pending_confirmation' | 'not_developed';
export type EditStatus = 'draft' | 'published' | 'archived';

export type PrdProductLine = {
    id: string;
    name: string;
    code_prefix: string;
    position: number;
    requirement_count: number;
};

export type PrdCatalogNode = {
    id: string;
    product_line_id: string;
    parent_id: string | null;
    name: string;
    node_kind: 'module' | 'submodule';
    position: number;
};

export type PrdRequirementSummary = {
    id: string;
    req_code: string;
    product_line_id: string;
    product_line_name: string;
    module_name: string;
    submodule_name: string;
    title: string;
    edit_status: EditStatus;
    implementation_status: ImplementationStatus;
    latest_version_id: string | null;
    latest_version_no: number;
    draft_count: number;
    pending_items: string[];
    dependencies: string[];
    applicable_versions: string[];
    source_filename?: string;
    source_path?: string;
    updated_at: string;
};

export type PrdRequirementVersion = {
    id: string;
    requirement_id: string;
    version_no: number;
    status: 'draft' | 'published';
    title: string;
    module_name: string;
    submodule_name: string;
    preconditions: RichDoc;
    description: RichDoc;
    constraints: RichDoc;
    applicable_versions: string[];
    dependencies: string[];
    pending_items: string[];
    implementation_status: ImplementationStatus;
    source_batch_id: string | null;
    source_filename: string;
    source_path: string;
    source_locator: Record<string, unknown>;
    published_by: string | null;
    published_at: string | null;
    created_by: string;
    created_at: string;
    updated_at: string;
};

export type PrdRequirementDetail = PrdRequirementSummary & {
    versions: PrdRequirementVersion[];
};

export type PrdOutlineItem = {
    index: number;
    level: number;
    title: string;
    raw_title: string;
    path: string;
    locator: Record<string, unknown>;
    block_count: number;
    preview: string;
};

export type PrdDiagnostic = {
    code: string;
    severity: string;
    message: string;
    locator?: Record<string, unknown>;
};

export type PrdExistingRequirementRef = {
    id: string;
    req_code: string;
    title: string;
    module_name: string;
    submodule_name: string;
    latest_version_no: number;
    edit_status: EditStatus;
};

export type PrdImportCandidate = {
    id: string;
    batch_id: string;
    position: number;
    title: string;
    module_name: string;
    submodule_name: string;
    source_path: string;
    source_locator: Record<string, unknown>;
    mapping_mode: string;
    implementation_status: ImplementationStatus;
    target_req_id: string | null;
    matched_requirement?: PrdExistingRequirementRef | null;
    preconditions: RichDoc;
    description: RichDoc;
    constraints: RichDoc;
    pending_items: string[];
    diagnostics: PrdDiagnostic[];
    status: 'pending' | 'published' | 'ignored';
    published_req_id: string | null;
    published_version_id: string | null;
    updated_at: string;
};

export type PrdImportBatch = {
    id: string;
    product_line_id: string;
    filename: string;
    sha256: string;
    bytes: number;
    parser_version: string;
    state: 'queued' | 'running' | 'succeeded' | 'partial' | 'failed';
    attempts: number;
    error_code: string | null;
    error_message: string | null;
    created_by: string;
    created_at: string;
    updated_at: string;
    candidate_count?: number;
    published_count?: number;
    outline?: PrdOutlineItem[];
    diagnostics?: PrdDiagnostic[];
    candidates?: PrdImportCandidate[];
    existing_requirements?: PrdExistingRequirementRef[];
};

export type PrdProjectItem = {
    id: string;
    project_id: string;
    source_requirement_id: string | null;
    source_version_id: string | null;
    source_version_no: number | null;
    source_product_line_id: string;
    source_req_code: string;
    title: string;
    module_name: string;
    submodule_name: string;
    preconditions: RichDoc;
    description: RichDoc;
    constraints: RichDoc;
    pending_items: string[];
    implementation_status: ImplementationStatus;
    customized_fields: string[];
    revision: number;
    upgrade_available?: boolean;
    latest_standard_version_no?: number | null;
    updated_at: string;
};

export type PrdTocNode = {
    id: string;
    project_id: string;
    parent_id: string | null;
    position: number;
    node_kind: 'section' | 'requirement';
    title: string;
    item_id: string | null;
    free_content: RichDoc;
    enabled: boolean;
    preset_key: string;
    updated_at: string;
};

export type PrdReview = {
    id: string;
    project_id: string;
    reviewed_revision: number;
    status: 'approved' | 'rejected';
    comment: string;
    reviewer_id: string;
    created_at: string;
};

export type PrdWorkspaceData = {
    project: { id: string; name: string; customer: string; platform_name: string };
    workspace: {
        project_id: string;
        document_title: string;
        word_template_id: string;
        draft_revision: number;
        updated_at: string;
    };
    can_edit: boolean;
    items: PrdProjectItem[];
    toc: PrdTocNode[];
    latest_review: PrdReview | null;
};

export type PrdValidationIssue = {
    code: string;
    severity: 'BLOCKER' | 'WARNING';
    scope: string;
    message: string;
    item_id?: string;
    toc_node_id?: string;
    section?: string;
};

export type PrdValidationResult = {
    project_id: string;
    draft_revision: number;
    valid_for_draft: boolean;
    valid_for_formal: boolean;
    review_matches_revision: boolean;
    latest_review: PrdReview | null;
    issues: PrdValidationIssue[];
};

export type PrdDelivery = {
    id: string;
    project_id: string;
    delivery_kind: 'draft' | 'formal';
    draft_revision: number;
    review_id: string | null;
    word_template: { id: string; sha256?: string };
    version_label: string;
    release_date: string;
    snapshot_sha256: string;
    state: 'queued' | 'running' | 'succeeded' | 'failed';
    attempts: number;
    artifact_sha256: string | null;
    artifact_bytes: number | null;
    error_code: string | null;
    error_message: string | null;
    created_by: string;
    created_at: string;
    finished_at: string | null;
};

export type PrdDeliveryDiff = {
    base_delivery_id: string;
    target_delivery_id: string;
    base_revision: number;
    target_revision: number;
    added: Array<{ key: string; title: string; req_code: string; version_no: number | null }>;
    removed: Array<{ key: string; title: string; req_code: string; version_no: number | null }>;
    modified: Array<{
        key: string;
        title: string;
        req_code: string;
        from_version_no: number | null;
        to_version_no: number | null;
        changed_sections: string[];
    }>;
};

export type PrdTemplateOption = {
    id: string;
    name: string;
    builtin: boolean;
    version: number;
};

export const EMPTY_RICH_DOC: RichDoc = { type: 'doc', content: [{ type: 'paragraph' }] };

export const IMPL_LABELS: Record<ImplementationStatus, string> = {
    implemented: '已实现',
    pending_confirmation: '待确认',
    not_developed: '未开发',
};

export const EDIT_LABELS: Record<EditStatus, string> = {
    draft: '草稿',
    published: '已发布',
    archived: '已归档',
};

export type PrdAiServiceItem = {
    id: string;
    name: string;
    provider: string;
    default_model: string;
    models: string[];
};

export type PrdAiServicesResponse = {
    configured: boolean;
    services: PrdAiServiceItem[];
};

export type PrdAiSelection = {
    connection_id: string;
    model: string;
};

export type AiUsageMeta = {
    service_name: string;
    model: string;
    duration_ms: number;
    input_tokens?: number | null;
    output_tokens?: number | null;
};

export type AiSplitBlockPreview = {
    index: number;
    type: string;
    summary: string;
};

export type AiSplitSegment = {
    title: string;
    module_name?: string;
    submodule_name?: string;
    start_block: number;
    end_block: number;
    reason?: string;
    block_preview?: AiSplitBlockPreview[];
};

export type AiSplitPreviewRequest = {
    connection_id: string;
    model: string;
    instruction?: string;
};

export type AiSplitPreviewResponse = {
    generation_id: string;
    candidate_id: string;
    total_blocks: number;
    blocks_sha256: string;
    segments: AiSplitSegment[];
    usage: AiUsageMeta;
};

export type AiSplitApplySegment = {
    title: string;
    module_name?: string;
    submodule_name?: string;
    start_block: number;
    end_block: number;
};

export type AiSplitApplyRequest = {
    generation_id: string;
    blocks_sha256: string;
    segments: AiSplitApplySegment[];
};

export type AiSplitApplyResponse = {
    generation_id: string;
    primary_candidate_id: string;
    created_candidate_ids: string[];
    candidates: PrdImportCandidate[];
};

export type PrdAiScopeKind = 'candidate' | 'standard_draft' | 'project_item';
export type PrdAiCompleteMode = 'fill_missing' | 'expand' | 'rewrite';
export type PrdAiSectionKey = 'preconditions' | 'description' | 'constraints';

export type AiCompleteDraftOverrides = {
    title?: string;
    preconditions?: RichDoc;
    description?: RichDoc;
    constraints?: RichDoc;
};

export type AiCompleteRequest = {
    scope_kind: PrdAiScopeKind;
    scope_id: string;
    batch_id?: string | null;
    requirement_id?: string | null;
    project_id?: string | null;
    connection_id: string;
    model: string;
    mode: PrdAiCompleteMode;
    target_sections: PrdAiSectionKey[];
    instruction?: string;
    draft_overrides?: AiCompleteDraftOverrides | null;
};

export type AiCompleteResponse = {
    generation_id: string;
    scope_kind: PrdAiScopeKind;
    scope_id: string;
    mode: PrdAiCompleteMode;
    sections: Partial<Record<PrdAiSectionKey, RichDoc>>;
    plain_preview: Partial<Record<PrdAiSectionKey, string>>;
    original_plain: Partial<Record<PrdAiSectionKey, string>>;
    pending_items: string[];
    warnings: string[];
    usage: AiUsageMeta;
};

export type PrdAiGenerationFeedbackStatus = 'applied' | 'discarded';

export type PrdAiGenerationSummary = {
    id: string;
    kind: 'split' | 'complete';
    scope_kind: PrdAiScopeKind;
    scope_id: string;
    actor_id: string;
    service_name: string;
    model: string;
    mode: string;
    status: 'previewed' | 'applied' | 'discarded' | 'failed';
    error_code?: string | null;
    applied_at?: string | null;
    created_at: string;
    updated_at: string;
};

export const AI_COMPLETE_MODE_LABELS: Record<PrdAiCompleteMode, string> = {
    fill_missing: '仅补缺失',
    expand: '扩写细化',
    rewrite: '按指令改写',
};

export const AI_SECTION_LABELS: Record<PrdAiSectionKey, string> = {
    preconditions: '前提条件',
    description: '需求说明',
    constraints: '约束及异常管理',
};
