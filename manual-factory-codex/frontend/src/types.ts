export type Actor = {
    protected?: boolean;
    username?: string;
    id: string;
    role: 'admin' | 'editor' | 'viewer';
};
export type Operation = {
    op: 'ADD' | 'REMOVE' | 'RESTORE' | 'OVERRIDE' | 'REORDER';
    doc_id: string;
    file?: string;
    content?: string;
    position?: number;
    parent_node_id?: string|null;
};
export type ManualWorkspaceSummary = {
    enabled: boolean;
    baseline_id: string | null;
    edit_version: number | null;
};
export type PrdWorkspaceSummary = {
    enabled: boolean;
    document_title: string;
    draft_revision: number | null;
    item_count: number;
    delivery_count: number;
};
export type ProjectWorkspacesStatus = {
    manual: ManualWorkspaceSummary;
    prd: PrdWorkspaceSummary;
};
export type ProjectKind = 'standard' | 'prd' | 'container' | 'material';
export type UnifiedProjectSummary = {
    id: string;
    owner: string;
    creator_name: string;
    name: string;
    customer: string;
    platform_name: string;
    status: 'draft' | 'archived' | string;
    project_kind: ProjectKind | string;
    baseline_id: string | null;
    edit_version: number;
    can_write: boolean;
    created_at: string;
    updated_at: string;
    workspaces: ProjectWorkspacesStatus;
};
export type UnifiedProjectOverview = UnifiedProjectSummary & {
    can_manage_members: boolean;
    can_delete: boolean;
    member_count: number;
};
export type ProjectHubTab = 'prd' | 'manual' | 'settings';
export type Project = {
    owner: string;
    creator_name: string;
    id: string;
    name: string;
    customer: string;
    platform_name: string;
    baseline_id: string;
    status: string;
    edit_version: number;
    updated_at: string;
    can_write: boolean;
    save_receipt?: { doc_id: string; mutation_id: string | null; saved_at: string } | null;
    config: {
        word_template?: {id:string;sha256:string;renderer_version:number}|null;
        name: string;
        baseline_id: string;
        variables: Record<string, string>;
        remove_modules: string[];
        route_aliases?: Record<string,string>;
        replacement_undo?: {after_revision:number} | null;
        excluded_document_ids?: string[];
        operations: Operation[];
    };
};
export type Chapter = {
    id: string;
    title: string;
    slug: string;
    file: string;
    state: 'inherited' | 'overridden' | 'added' | 'removed';
    sidebar_label?: string | null;
};
export type Tree = {
    edit_version: number;
    navigation?: NavigationNode[];
    modules: {
        name: string;
        documents: Chapter[];
    }[];
};
export type NavigationNode={id:string;kind:'article'|'group';parent_id:string|null;position:number;doc_id?:string;title:string;state:Chapter['state'];path:string[];depth:number;can_parent:boolean;file?:string;slug?:string};
export type DocumentData = {
    doc_id: string;
    baseline_content: string | null;
    final_content: string | null;
    draft_content: string | null;
    removed: boolean;
    edit_version: number;
    last_saved_at?: string | null;
};
export type Baseline = {
    id: string;
    source_id: string;
    display_name?: string;
    source_kind?: string;
    origin?: {
        type?: string;
        project_id?: string;
        project_name?: string;
        project_edit_version?: number;
        repository_url?: string;
    };
    last_push?: {
        repository_url: string;
        target_name?: string;
        branch: string;
        commit_sha?: string | null;
        finished_at?: string | null;
    } | null;
    documents?: number;
    project_count?: number;
    created_at: string;
};
export type GitPushTarget = {
    id: string;
    name: string;
    repository_url: string;
    username: string;
    token_configured: boolean;
    default_branch_prefix: string;
    preserve_paths: string[];
    is_default: boolean;
    enabled: boolean;
    version: number;
    created_at: string;
    updated_at: string;
};
export type GitPushPreflightResult = {
    repository_url: string;
    target_id: string | null;
    target_name: string;
    credential_mode: 'shared' | 'personal';
    credential_ready: boolean;
    branch: string;
    branch_exists: boolean;
    remote_sha: string | null;
    default_branch: string | null;
    is_protected_name: boolean;
    same_as_origin_source: boolean;
    requires_branch_confirmation: boolean;
    preserve_paths: string[];
};
export type GitPushJob = {
    id: string;
    baseline_id: string;
    target_id: string | null;
    target_name?: string | null;
    repository_url: string;
    credential_mode: 'shared' | 'personal';
    branch: string;
    commit_message: string;
    preserve_paths: string[];
    state: 'queued' | 'running' | 'succeeded' | 'failed';
    commit_sha: string | null;
    changed_files: number | null;
    error: { code: string; message: string } | null;
    created_by: string;
    creator_name?: string;
    created_at: string;
    started_at: string | null;
    finished_at: string | null;
};
export type Manifest = {
    id: string;
    base_url: string;
    documents: (Chapter & {
        module: string;
        body: string;
    })[];
    components: Record<string, number>;
    package: {
        docusaurus: string;
        node: string;
        package_manager: string;
    };
    provenance: {
        type: string;
        resolved_revision: string;
    };
    diagnostics: Diagnostic[];
};
export type Diagnostic = {
    source_title?: string;
    line?: number;
    target?: string;
    target_title?: string;
    link_text?: string;
    code: string;
    message: string;
    severity: 'BLOCKER' | 'WARNING' | 'INFO';
    file?: string;
    doc_id?: string;
};
export type Validation = {
    reference_risks: Diagnostic[];
    reference_confirmation: string;
    edit_version: number;
    can_export_zip: boolean;
    can_export_docx: boolean;
    diagnostics: Diagnostic[];
    word_diagnostics: Diagnostic[];
};
export type ImageAsset = {
    id: string;
    resource: string;
    checksum: string;
    standard_checksum: string | null;
    override_id: string | null;
    is_project_asset?: boolean;
    original_candidate_id?: string | null;
};
export type UploadedImage = { asset_id: string; resource: string; url: string; checksum: string; edit_version: number };
export type Artifact = {
    kind: 'zip' | 'docx';
    state: string;
    checksum: string | null;
    error?: {
        code: string;
        message: string;
    } | null;
};
export type Job = {
    result?: {deletion?: {cleanup_pending: boolean}} | null;
    id: string;
    project_id: string;
    revision_id: string;
    state: string;
    created_at: string;
    artifacts: Artifact[];
    error?: {
        code: string;
        message: string;
    } | null;
};
