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
    documents?: number;
    project_count?: number;
    created_at: string;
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
