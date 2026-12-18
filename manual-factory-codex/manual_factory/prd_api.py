"""FastAPI routes for PRD V1.1.0 (Standard Requirement Library, DOCX Import, Project Authoring, Review & Frozen Delivery)."""
from typing import Annotated, Any, Literal
from urllib.parse import quote

from fastapi import APIRouter, Path as ApiPath, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, field_validator

from .errors import FactoryError
from .prd_ai import PrdAi
from .prd_library import PrdLibrary
from .prd_project import PrdProjectService
from .prd_schema import DEFAULT_IMPORT_RULE_ID
from .prd_word import PRD_BUILTIN_TEMPLATE_ID

ProjectId = Annotated[str, ApiPath(pattern=r'^prj_[0-9a-f]{32}$')]
ReqId = Annotated[str, ApiPath(pattern=r'^req_[0-9a-f]{32}$')]
ReqVerId = Annotated[str, ApiPath(pattern=r'^rqv_[0-9a-f]{32}$')]
BatchId = Annotated[str, ApiPath(pattern=r'^pimp_[0-9a-f]{32}$')]
CandId = Annotated[str, ApiPath(pattern=r'^pcnd_[0-9a-f]{32}$')]
AssetId = Annotated[str, ApiPath(pattern=r'^pas_[0-9a-f]{32}$')]
ItemId = Annotated[str, ApiPath(pattern=r'^pri_[0-9a-f]{32}$')]
TocId = Annotated[str, ApiPath(pattern=r'^ptn_[0-9a-f]{32}$')]
DeliveryId = Annotated[str, ApiPath(pattern=r'^pdl_[0-9a-f]{32}$')]
CatId = Annotated[str, ApiPath(pattern=r'^pcat_[0-9a-f]{32}$')]
ProductLineId = Annotated[str, ApiPath(pattern=r'^[a-z0-9_]{2,64}$')]
ImportRuleId = Annotated[str, ApiPath(pattern=r'^pir_[a-z0-9_]{4,64}$')]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra='forbid')


ProductLineName = Annotated[str, Field(min_length=1, max_length=60)]
RuleName = Annotated[str, Field(min_length=1, max_length=80)]
RuleDescription = Annotated[str, Field(max_length=300)]
RuleWord = Annotated[str, Field(min_length=1, max_length=40)]
LinePosition = Annotated[StrictInt, Field(ge=0, le=100000)]


class ProductLineCreateRequest(StrictModel):
    name: ProductLineName
    code_prefix: Annotated[str, Field(pattern=r'^[A-Z][A-Z0-9]{1,11}$')]
    position: LinePosition | None = None
    enabled: StrictBool = True


class ProductLineUpdateRequest(StrictModel):
    name: ProductLineName | None = None
    code_prefix: str | None = None
    position: LinePosition | None = None
    enabled: StrictBool | None = None


class ImportRuleConfig(StrictModel):
    preconditions_headings: list[RuleWord] = Field(min_length=1, max_length=50)
    description_headings: list[RuleWord] = Field(min_length=1, max_length=50)
    constraints_headings: list[RuleWord] = Field(min_length=1, max_length=50)
    historical_description_headings: list[RuleWord] = Field(max_length=80)
    container_ignore_headings: list[RuleWord] = Field(max_length=50)
    not_developed_keywords: list[RuleWord] = Field(max_length=30)
    pending_confirmation_keywords: list[RuleWord] = Field(max_length=30)


class ImportRuleTemplateCreateRequest(StrictModel):
    name: RuleName
    description: RuleDescription = ''
    rules: ImportRuleConfig
    enabled: StrictBool = True


class ImportRuleTemplateUpdateRequest(StrictModel):
    name: RuleName | None = None
    description: RuleDescription | None = None
    rules: ImportRuleConfig | None = None
    enabled: StrictBool | None = None


class TocReorderRequest(StrictModel):
    parent_id: str | None = None
    ordered_node_ids: list[str] = Field(min_length=1, max_length=500)


class TocMoveRequest(StrictModel):
    node_id: str
    target_parent_id: str | None = None
    target_position: int = 0


class ProductLineItem(StrictModel):
    id: str
    name: str
    code_prefix: str
    position: int
    enabled: bool
    requirement_count: int
    batch_count: int
    can_delete: bool
    created_at: str


class ImportRuleTemplateItem(StrictModel):
    id: str
    name: str
    description: str
    rules: ImportRuleConfig
    is_builtin: bool
    enabled: bool
    batch_count: int
    can_delete: bool
    created_by: str
    created_at: str
    updated_at: str


class PublishedVersionSummary(StrictModel):
    submodule_path: list[str] | None = None
    id: str
    version_no: int
    published_at: str | None = None


class RequirementSummaryItem(BaseModel):
    model_config = ConfigDict(extra='allow')
    id: str
    req_code: str
    product_line_id: str
    product_line_name: str
    module_name: str
    submodule_name: str
    submodule_path: list[str] | None = None
    submodule_path_needs_review: bool = False
    title: str
    edit_status: str
    implementation_status: str
    latest_version_id: str | None = None
    latest_version_no: int
    referenced_project_count: int = 0
    published_versions: list[PublishedVersionSummary] = Field(default_factory=list)


class PrdAssetUploadResponse(BaseModel):
    model_config = ConfigDict(extra='allow')
    id: str
    url: str
    src: str
    mime: str
    width: int
    height: int
    caption: str = ''


class DictionaryDeleteResponse(StrictModel):
    deleted: bool
    id: str


class TocReorderResponse(StrictModel):
    toc: list[dict[str, Any]]
    draft_revision: int


class TocUnwrapResponse(TocReorderResponse):
    unwrapped_id: str
    promoted_count: int


class TocNormalizeDecision(StrictModel):
    action: Literal['apply', 'keep_single', 'skip'] = 'apply'
    segments: list[str] | None = Field(default=None, min_length=2)


class TocNormalizeApplyRequest(StrictModel):
    expected_revision: StrictInt = Field(ge=1)
    plan_digest: str = Field(min_length=1)
    selected_group_ids: list[str]
    decisions: dict[str, TocNormalizeDecision] | None = None
    request_id: str | None = Field(default=None, min_length=1, max_length=200)


class TocNormalizeUndoRequest(StrictModel):
    history_id: str = Field(min_length=1)
    expected_revision: StrictInt = Field(ge=1)


class TocNormalizeSummary(StrictModel):
    split_section_count: int
    reused_parent_count: int
    affected_requirement_count: int
    needs_confirmation_count: int
    max_depth: int


class TocNormalizeGroup(StrictModel):
    group_id: str
    node_id: str
    parent_id: str | None
    original_title: str
    suggested_segments: list[str]
    source_kind: Literal['structured', 'legacy_text']
    default_selected: bool
    status: Literal['ready', 'needs_confirmation', 'conflict']
    reason: str
    has_free_content: bool
    free_content_excerpt: str
    conflict_node_id: str | None
    conflict_excerpt: str
    affected_requirement_count: int
    resulting_depth: int


class TocNormalizeDepthWarning(StrictModel):
    node_id: str
    depth: int
    path: list[str]
    excess_levels: int


class TocNormalizeHistory(StrictModel):
    history_id: str
    applied_revision: int
    created_by: str
    created_at: str
    can_undo: bool


class TocNormalizePreviewResponse(StrictModel):
    project_revision: int
    plan_digest: str
    summary: TocNormalizeSummary
    current_toc: list[dict[str, Any]]
    suggested_toc: list[dict[str, Any]]
    groups: list[TocNormalizeGroup]
    depth_warnings: list[TocNormalizeDepthWarning]
    latest_undo: TocNormalizeHistory | None


class TocNormalizeApplyResponse(TocReorderResponse):
    history_id: str | None
    applied_count: int


class TocNormalizeUndoResponse(TocReorderResponse):
    undone: Literal[True]


GenerationId = Annotated[str, ApiPath(pattern=r'^pai_[0-9a-f]{32}$')]
AiScope = Literal['candidate', 'standard_draft', 'project_item']
AiMode = Literal['fill_missing', 'expand', 'rewrite']
AiSection = Literal['preconditions', 'description', 'constraints']
AiFeedbackStatus = Literal['applied', 'discarded']


class AiSelection(StrictModel):
    connection_id: str = Field(min_length=1, max_length=64)
    model: str = Field(min_length=1, max_length=120)


class AiSplitPreviewRequest(AiSelection):
    instruction: str = Field(default='', max_length=1000)


class AiSplitSegmentEdit(StrictModel):
    title: str = Field(min_length=1, max_length=200)
    module_name: str = Field(default='', max_length=120)
    submodule_name: str = ''
    submodule_path: list[str] | None = None
    start_block: int = Field(ge=0, strict=True)
    end_block: int = Field(ge=0, strict=True)


class AiSplitApplyRequest(StrictModel):
    generation_id: str = Field(pattern=r'^pai_[0-9a-f]{32}$')
    blocks_sha256: str = Field(min_length=16, max_length=128)
    segments: list[AiSplitSegmentEdit] = Field(min_length=2, max_length=20)


class RichDoc(BaseModel):
    model_config = ConfigDict(extra='allow')
    type: Literal['doc']
    content: list[dict[str, Any]] = Field(default_factory=list)


class DraftOverrides(StrictModel):
    title: str = Field(default='', max_length=200)
    preconditions: RichDoc = Field(default_factory=lambda: RichDoc(type='doc'))
    description: RichDoc = Field(default_factory=lambda: RichDoc(type='doc'))
    constraints: RichDoc = Field(default_factory=lambda: RichDoc(type='doc'))


class AiCompleteRequest(AiSelection):
    scope_kind: AiScope
    scope_id: str = Field(min_length=1, max_length=64)
    batch_id: str | None = None
    requirement_id: str | None = None
    project_id: str | None = None
    mode: AiMode
    target_sections: list[AiSection] = Field(min_length=1, max_length=3, json_schema_extra={'uniqueItems': True})
    instruction: str = Field(default='', max_length=2000)
    draft_overrides: DraftOverrides | None = None

    @field_validator('target_sections')
    @classmethod
    def unique_sections(cls, value):
        if len(value) != len(set(value)):
            raise ValueError('target_sections must be unique')
        return value


class AiFeedbackRequest(StrictModel):
    status: AiFeedbackStatus


class PrdAiServiceItem(StrictModel):
    id: str
    name: str
    provider: str
    default_model: str
    models: list[str]


class PrdAiServicesResponse(StrictModel):
    configured: bool
    services: list[PrdAiServiceItem]


class AiUsageMeta(StrictModel):
    service_name: str
    model: str
    duration_ms: int
    input_tokens: int | None = None
    output_tokens: int | None = None


class BlockPreview(StrictModel):
    index: int
    type: str
    summary: str


class AiSplitSegment(AiSplitSegmentEdit):
    reason: str = Field(default='', max_length=500)
    block_preview: list[BlockPreview]


class AiSplitPreviewResponse(StrictModel):
    generation_id: str
    candidate_id: str
    total_blocks: int
    blocks_sha256: str
    segments: list[AiSplitSegment] = Field(min_length=2, max_length=20)
    usage: AiUsageMeta


class AiSplitApplyResponse(StrictModel):
    generation_id: str
    primary_candidate_id: str
    created_candidate_ids: list[str]
    candidates: list[dict[str, Any]]


class AiCompleteResponse(StrictModel):
    generation_id: str
    scope_kind: AiScope
    scope_id: str
    mode: AiMode
    sections: dict[AiSection, RichDoc]
    plain_preview: dict[str, str]
    original_plain: dict[str, str]
    pending_items: list[str]
    warnings: list[str]
    usage: AiUsageMeta


class PrdAiGenerationSummary(StrictModel):
    id: str
    kind: Literal['split', 'complete']
    scope_kind: AiScope
    scope_id: str
    actor_id: str
    service_name: str
    model: str
    mode: str
    status: Literal['previewed', 'applied', 'discarded', 'failed']
    error_code: str | None = None
    applied_at: str | None = None
    created_at: str
    updated_at: str


class CatalogCreate(StrictModel):
    product_line_id: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=120)
    node_kind: Literal['module', 'submodule'] = 'module'
    parent_id: str | None = None


class RequirementCreate(StrictModel):
    product_line_id: str = Field(min_length=1, max_length=64)
    module_name: str = Field(min_length=1, max_length=120)
    submodule_name: str = ''
    submodule_path: list[str] | None = None
    title: str = Field(min_length=1, max_length=200)
    preconditions: Any = None
    description: Any = None
    constraints: Any = None
    applicable_versions: list[str] = Field(default_factory=list)
    dependencies: list[str] = Field(default_factory=list)
    pending_items: list[str] = Field(default_factory=list)
    implementation_status: Literal['implemented', 'pending_confirmation', 'not_developed'] = 'implemented'
    publish: bool = Field(default=False, description='Publish version 1 immediately after validating its title and description.')


class RequirementSavePublish(StrictModel):
    expected_latest_version_no: int = Field(ge=0)
    draft_version_id: str | None = None
    title: str = Field(min_length=1, max_length=200)
    module_name: str = Field(min_length=1, max_length=120)
    submodule_name: str = ''
    submodule_path: list[str] | None = None
    preconditions: dict[str, Any] | str | None = None
    description: dict[str, Any] | str | None = None
    constraints: dict[str, Any] | str | None = None
    applicable_versions: list[str] = Field(default_factory=list)
    dependencies: list[str] = Field(default_factory=list)
    pending_items: list[str] = Field(default_factory=list)
    implementation_status: Literal['implemented', 'pending_confirmation', 'not_developed'] = 'implemented'


class RequirementDraftUpdate(StrictModel):
    title: str | None = None
    module_name: str | None = None
    submodule_name: str | None = None
    submodule_path: list[str] | None = None
    preconditions: Any = None
    description: Any = None
    constraints: Any = None
    applicable_versions: list[str] | None = None
    dependencies: list[str] | None = None
    pending_items: list[str] | None = None
    implementation_status: Literal['implemented', 'pending_confirmation', 'not_developed'] | None = None


class CandidateUpdate(StrictModel):
    title: str | None = None
    module_name: str | None = None
    submodule_name: str | None = None
    submodule_path: list[str] | None = None
    source_path: str | None = None
    implementation_status: Literal['implemented', 'pending_confirmation', 'not_developed'] | None = None
    target_req_id: str | None = None
    preconditions: Any = None
    description: Any = None
    constraints: Any = None
    pending_items: list[str] | None = None
    status: Literal['pending', 'ignored'] | None = None


class CandidateSplit(StrictModel):
    new_title: str = Field(min_length=1, max_length=200)
    split_after: int = Field(ge=1)


class CandidateMerge(StrictModel):
    candidate_ids: list[str] = Field(min_length=2, max_length=50)
    merged_title: str | None = None


class ExpectedImportTarget(StrictModel):
    target_req_id: str | None = None
    expected_version_no: int | None = None


class CandidatePublish(StrictModel):
    candidate_ids: list[str] = Field(min_length=1, max_length=200)
    publish_immediately: bool = True
    idempotency_key: str | None = Field(default=None, max_length=64)
    expected_targets: dict[str, ExpectedImportTarget] | None = Field(
        default=None, description='For every selected update, include its confirmed target ID and latest version number.'
    )


class PrdResponseModel(BaseModel):
    model_config = ConfigDict(extra='allow')


class ImportSimilarRequirement(PrdResponseModel):
    id: str
    req_code: str
    title: str
    module_name: str
    submodule_name: str
    submodule_path: list[str] | None = None
    submodule_path_needs_review: bool = False
    latest_version_no: int


class ImportRequirementRef(ImportSimilarRequirement):
    edit_status: Literal['draft', 'published', 'archived']


class ImportCandidateDetail(PrdResponseModel):
    id: str
    batch_id: str
    position: int
    title: str
    module_name: str
    submodule_name: str
    submodule_path: list[str] | None = None
    submodule_path_needs_review: bool = False
    source_path: str
    source_locator: dict[str, Any]
    mapping_mode: str
    implementation_status: str
    target_req_id: str | None
    matched_requirement: ImportRequirementRef | None
    similar_matches: list[ImportSimilarRequirement]
    preconditions: dict[str, Any]
    description: dict[str, Any]
    constraints: dict[str, Any]
    pending_items: list[str]
    diagnostics: list[dict[str, Any]]
    status: Literal['pending', 'published', 'ignored']
    published_req_id: str | None
    published_version_id: str | None
    readiness_state: Literal['ready', 'ready_with_pending', 'conflict', 'blocked', 'published']
    missing_sections: list[Literal['title', 'preconditions', 'description', 'constraints']]
    default_selected: bool
    blocking_reasons: list[str]
    published_req_code: str | None
    published_version_no: int | None
    updated_at: str


class ImportBatchDeleteResponse(BaseModel):
    deleted: Literal[True]
    batch_id: str
    discarded_pending_count: int
    preserved_published_count: int
    removed_files: int
    cleanup_pending: bool


class ImportBatchDetail(PrdResponseModel):
    id: str
    product_line_id: str
    filename: str
    sha256: str
    bytes: int
    parser_version: str
    state: str
    attempts: int
    error_code: str | None
    error_message: str | None
    created_by: str
    created_at: str
    updated_at: str
    rule_template_id: str | None
    rule_template_name: str | None
    outline: list[dict[str, Any]]
    diagnostics: list[dict[str, Any]]
    candidates: list[ImportCandidateDetail]
    existing_requirements: list[ImportRequirementRef]


class ImportPublishedCandidate(BaseModel):
    candidate_id: str
    requirement_id: str
    req_code: str
    version_id: str
    version_no: int
    action: Literal['created', 'updated']


class ImportPublishResult(BaseModel):
    batch_id: str
    idempotent_replay: bool
    published: list[ImportPublishedCandidate]


class RequirementVersionDetail(PrdResponseModel):
    id: str
    requirement_id: str
    version_no: int
    status: Literal['draft', 'published']
    title: str
    module_name: str
    submodule_name: str
    submodule_path: list[str] | None = None
    submodule_path_needs_review: bool = False
    preconditions: dict[str, Any]
    description: dict[str, Any]
    constraints: dict[str, Any]
    applicable_versions: list[str]
    dependencies: list[str]
    pending_items: list[str]
    implementation_status: str
    source_batch_id: str | None
    source_filename: str | None
    source_path: str | None
    source_locator: dict[str, Any]
    published_by: str | None
    published_at: str | None
    created_by: str
    created_at: str
    updated_at: str


class RequirementDetail(ImportRequirementRef):
    product_line_id: str
    product_line_name: str
    implementation_status: str
    latest_version_id: str | None
    updated_at: str
    versions: list[RequirementVersionDetail]


class PrdProjectCreate(StrictModel):
    name: str = Field(min_length=1, max_length=200)
    customer: str = Field(default='', max_length=200)
    platform_name: str = Field(default='', max_length=200)
    document_title: str = Field(default='', max_length=200)
    requirement_ids: list[str] = Field(default_factory=list, max_length=500)
    version_overrides: dict[str, str] | None = None
    initial_version_overrides: dict[str, str] | None = None


class WorkspaceSettingsUpdate(StrictModel):
    document_title: str | None = None
    word_template_id: str | None = None


class AdoptPreviewRequest(StrictModel):
    requirement_ids: list[str] = Field(default_factory=list, max_length=500)
    version_overrides: dict[str, str] | None = None
    confirmed_dependency_ids: list[str] = Field(default_factory=list, max_length=500)
    parent_toc_id: str | None = None
    section_choices: dict[str, str] | None = Field(
        default=None, description="Map each choice_id from section_conflicts to an existing node ID or 'create'.",
    )


class AdoptCommitRequest(AdoptPreviewRequest):
    expected_revision: int | None = Field(default=None, ge=1)
    request_id: str | None = Field(default=None, min_length=1, max_length=64)
    plan_digest: str | None = Field(default=None, min_length=64, max_length=64)


class PlannedAdoptNode(StrictModel):
    temp_id: str
    parent_id: str | None
    title: str
    node_kind: Literal['section', 'requirement']
    depth: int
    action: Literal['create', 'reuse']
    requirement_id: str | None
    source_path: list[str]


class AdoptDepthWarning(StrictModel):
    node_id: str
    depth: int
    path: list[str]
    excess_levels: int


class AdoptScopeExpansion(StrictModel):
    node_id: str
    title: str


class AdoptSectionConflict(StrictModel):
    choice_id: str
    parent_id: str | None
    title: str
    node_ids: list[str]


class AdoptPreviewResponse(StrictModel):
    to_adopt: list[dict[str, Any]]
    duplicates: list[dict[str, Any]]
    suggested_dependencies: list[dict[str, Any]]
    pending_summary: list[dict[str, Any]]
    project_revision: int
    plan_digest: str
    planned_nodes: list[PlannedAdoptNode]
    depth_warnings: list[AdoptDepthWarning]
    scope_expansions: list[AdoptScopeExpansion]
    max_depth: int
    section_conflicts: list[AdoptSectionConflict]


class CustomItemCreate(StrictModel):
    title: str = Field(min_length=1, max_length=200)
    module_name: str = Field(default='项目专属', max_length=120)
    submodule_name: str = ''
    submodule_path: list[str] | None = None
    implementation_status: Literal['implemented', 'pending_confirmation', 'not_developed'] = 'implemented'
    preconditions: Any = None
    description: Any = None
    constraints: Any = None
    pending_items: list[str] = Field(default_factory=list)
    parent_toc_id: str | None = None


class ProjectItemUpdate(StrictModel):
    expected_revision: int = Field(ge=1)
    title: str | None = None
    module_name: str | None = None
    submodule_name: str | None = None
    submodule_path: list[str] | None = None
    implementation_status: Literal['implemented', 'pending_confirmation', 'not_developed'] | None = None
    preconditions: Any = None
    description: Any = None
    constraints: Any = None
    pending_items: list[str] | None = None


class ProjectItemUpgrade(StrictModel):
    expected_revision: int = Field(ge=1)
    field_strategies: dict[str, Literal['keep_project', 'take_standard']] = Field(default_factory=dict)


class TocSectionCreate(StrictModel):
    title: str = Field(min_length=1, max_length=200)
    parent_id: str | None = None
    free_content: Any = None


class TocNodeUpdate(StrictModel):
    title: str | None = None
    enabled: bool | None = None
    cascade: bool = False
    parent_id: str | None = None
    position: int | None = None
    free_content: Any = None
    expected_updated_at: str | None = None


class RequirementDeleteResponse(StrictModel):
    deleted: Literal[True]
    id: str
    removed_versions: int
    removed_assets: int
    cleanup_pending: bool


class RequirementBatchDeleteRequest(StrictModel):
    requirement_ids: list[str] = Field(description='1 to 500 distinct standard requirement IDs')


class RequirementInUse(StrictModel):
    id: str
    req_code: str
    title: str
    project_count: int


class RequirementBatchDeleteResponse(StrictModel):
    deleted_ids: list[str]
    deleted_count: int
    removed_versions: int
    removed_assets: int
    skipped_in_use: list[RequirementInUse]
    not_found_ids: list[str]
    cleanup_pending: bool


class ReplacementsPreviewRequest(StrictModel):
    find: str = Field(min_length=1, max_length=200)
    replace: str = Field(max_length=500)
    case_sensitive: bool = False
    item_ids: list[str] | None = None


class ReplacementsApplyRequest(ReplacementsPreviewRequest):
    expected_revision: int | None = None


class ReplacementSample(StrictModel):
    section: Literal['preconditions', 'description', 'constraints']
    before: str
    after: str


class ReplacementMatch(StrictModel):
    item_id: str
    title: str
    match_count: int
    samples: list[ReplacementSample]


class ReplacementsPreviewResponse(StrictModel):
    total_matches: int
    matched_items: list[ReplacementMatch]
    draft_revision: int


class ReplacementsApplyResponse(StrictModel):
    replaced_items: int
    total_replacements: int
    draft_revision: int


class ReviewSubmit(StrictModel):
    expected_revision: int = Field(ge=1)
    status: Literal['approved', 'rejected'] = 'approved'
    comment: str = Field(default='', max_length=1000)


class DeliveryEnqueue(StrictModel):
    delivery_kind: Literal['draft', 'formal'] = 'draft'
    expected_revision: int | None = Field(default=None, ge=1)
    word_template_id: str | None = None
    version_label: str = Field(default='', max_length=64)
    release_date: str = Field(default='', max_length=32)


def mount(router: APIRouter, service, Actor) -> None:
    lib = PrdLibrary(service)
    prj = PrdProjectService(service)
    ai = PrdAi(service)

    @router.get('/prd/ai/services', operation_id='prdAiListServices', response_model=PrdAiServicesResponse)
    def prd_ai_services(actor: Actor) -> dict[str, Any]:
        return ai.list_ai_services(actor)

    @router.post('/prd/imports/{batch_id}/candidates/{cand_id}/ai-split/preview',
                 operation_id='prdAiSplitPreview', response_model=AiSplitPreviewResponse)
    def prd_ai_split_preview(batch_id: BatchId, cand_id: CandId, body: AiSplitPreviewRequest, actor: Actor) -> dict[str, Any]:
        return ai.preview_ai_split(actor, batch_id, cand_id, **body.model_dump())

    @router.post('/prd/imports/{batch_id}/candidates/{cand_id}/ai-split/apply', status_code=201,
                 operation_id='prdAiSplitApply', response_model=AiSplitApplyResponse)
    def prd_ai_split_apply(batch_id: BatchId, cand_id: CandId, body: AiSplitApplyRequest, actor: Actor) -> dict[str, Any]:
        return ai.apply_ai_split(actor, batch_id, cand_id, **body.model_dump(exclude_unset=True))

    @router.post('/prd/ai/complete', operation_id='prdAiComplete', response_model=AiCompleteResponse)
    def prd_ai_complete(body: AiCompleteRequest, actor: Actor) -> dict[str, Any]:
        return ai.complete_requirement(actor, **body.model_dump(exclude_unset=True))

    @router.post('/prd/ai/generations/{generation_id}/feedback',
                 operation_id='prdAiGenerationFeedback', response_model=PrdAiGenerationSummary)
    def prd_ai_feedback(generation_id: GenerationId, body: AiFeedbackRequest, actor: Actor) -> dict[str, Any]:
        return ai.record_feedback(actor, generation_id, body.status)

    @router.get('/prd/ai/generations', operation_id='prdAiListGenerations', response_model=list[PrdAiGenerationSummary])
    def prd_ai_generations(actor: Actor, scope_kind: AiScope,
                           scope_id: Annotated[str, Query(min_length=1, max_length=64)],
                           limit: Annotated[int, Query(ge=1, le=50)] = 10) -> list[dict[str, Any]]:
        return ai.list_generations(actor, scope_kind, scope_id, limit)

    # ---------- P1: Product Lines, Catalog & Standard Requirements ----------
    @router.get('/prd/product-lines', operation_id='prdListProductLines', response_model=list[ProductLineItem])
    def prd_product_lines(actor: Actor, include_disabled: bool = False) -> list[dict[str, Any]]:
        return lib.list_product_lines(actor, include_disabled)

    @router.post('/prd/product-lines', status_code=201, operation_id='prdCreateProductLine', response_model=ProductLineItem)
    def prd_product_line_create(body: ProductLineCreateRequest, actor: Actor) -> dict[str, Any]:
        return lib.create_product_line(actor, **body.model_dump())

    @router.put('/prd/product-lines/{line_id}', operation_id='prdUpdateProductLine', response_model=ProductLineItem)
    def prd_product_line_update(line_id: ProductLineId, body: ProductLineUpdateRequest, actor: Actor) -> dict[str, Any]:
        return lib.update_product_line(actor, line_id, body.model_dump(exclude_unset=True))

    @router.delete('/prd/product-lines/{line_id}', operation_id='prdDeleteProductLine', response_model=DictionaryDeleteResponse)
    def prd_product_line_delete(line_id: ProductLineId, actor: Actor) -> dict[str, Any]:
        return lib.delete_product_line(actor, line_id)

    @router.get('/prd/import-rules', operation_id='prdListImportRules', response_model=list[ImportRuleTemplateItem])
    def prd_import_rules(actor: Actor, include_disabled: bool = False) -> list[dict[str, Any]]:
        return lib.list_import_rules(include_disabled)

    @router.post('/prd/import-rules', status_code=201, operation_id='prdCreateImportRule', response_model=ImportRuleTemplateItem)
    def prd_import_rule_create(body: ImportRuleTemplateCreateRequest, actor: Actor) -> dict[str, Any]:
        return lib.create_import_rule(actor, **body.model_dump())

    @router.put('/prd/import-rules/{rule_id}', operation_id='prdUpdateImportRule', response_model=ImportRuleTemplateItem)
    def prd_import_rule_update(rule_id: ImportRuleId, body: ImportRuleTemplateUpdateRequest, actor: Actor) -> dict[str, Any]:
        return lib.update_import_rule(actor, rule_id, body.model_dump(exclude_unset=True))

    @router.delete('/prd/import-rules/{rule_id}', operation_id='prdDeleteImportRule', response_model=DictionaryDeleteResponse)
    def prd_import_rule_delete(rule_id: ImportRuleId, actor: Actor) -> dict[str, Any]:
        return lib.delete_import_rule(actor, rule_id)

    @router.get('/prd/catalog')
    def prd_catalog(actor: Actor, product_line_id: str | None = None) -> list[dict[str, Any]]:
        return lib.list_catalog(actor, product_line_id)

    @router.post('/prd/catalog', status_code=201)
    def prd_catalog_create(body: CatalogCreate, actor: Actor) -> dict[str, Any]:
        return lib.create_catalog_node(actor, body.product_line_id, body.name, body.node_kind, body.parent_id)

    @router.delete('/prd/catalog/{node_id}')
    def prd_catalog_delete(node_id: CatId, actor: Actor) -> dict[str, Any]:
        return lib.delete_catalog_node(actor, node_id)

    @router.get('/prd/requirements', response_model=list[RequirementSummaryItem])
    def prd_requirements(
        actor: Actor,
        product_line_id: str | None = None,
        module_name: str | None = None,
        edit_status: str | None = None,
        implementation_status: str | None = None,
        q: str | None = None,
    ) -> list[dict[str, Any]]:
        return lib.list_requirements(
            actor,
            product_line_id=product_line_id,
            module_name=module_name,
            edit_status=edit_status,
            implementation_status=implementation_status,
            q=q,
        )

    @router.post('/prd/requirements', status_code=201)
    def prd_requirement_create(body: RequirementCreate, actor: Actor) -> dict[str, Any]:
        return lib.create_requirement(actor, **body.model_dump())

    @router.post('/prd/requirements/batch-delete', operation_id='prdRequirementsBatchDelete',
                 response_model=RequirementBatchDeleteResponse)
    def prd_requirements_batch_delete(body: RequirementBatchDeleteRequest, actor: Actor) -> dict[str, Any]:
        return lib.batch_delete_requirements(actor, body.requirement_ids)

    @router.get('/prd/requirements/{req_id}')
    def prd_requirement_get(req_id: ReqId, actor: Actor) -> dict[str, Any]:
        return lib.get_requirement(actor, req_id)

    @router.delete('/prd/requirements/{req_id}', operation_id='prdDeleteRequirement', response_model=RequirementDeleteResponse)
    def prd_requirement_delete(req_id: ReqId, actor: Actor) -> dict[str, Any]:
        return lib.delete_requirement(actor, req_id)

    @router.post('/prd/requirements/{req_id}/drafts', status_code=201)
    def prd_requirement_draft(req_id: ReqId, actor: Actor) -> dict[str, Any]:
        return lib.create_draft_version(actor, req_id)

    @router.post('/prd/requirements/{req_id}/save-and-publish', response_model=RequirementDetail)
    def prd_requirement_save_and_publish(req_id: ReqId, body: RequirementSavePublish, actor: Actor) -> dict[str, Any]:
        return lib.save_requirement_edit(
            actor, req_id,
            body.model_dump(exclude={'expected_latest_version_no', 'draft_version_id'}, exclude_unset=True),
            expected_latest_version_no=body.expected_latest_version_no, draft_version_id=body.draft_version_id,
            publish=True,
        )

    @router.put('/prd/requirements/{req_id}/draft', response_model=RequirementDetail)
    def prd_requirement_upsert_draft(req_id: ReqId, body: RequirementSavePublish, actor: Actor) -> dict[str, Any]:
        return lib.save_requirement_edit(
            actor, req_id,
            body.model_dump(exclude={'expected_latest_version_no', 'draft_version_id'}, exclude_unset=True),
            expected_latest_version_no=body.expected_latest_version_no, draft_version_id=body.draft_version_id,
            publish=False,
        )

    @router.put('/prd/requirements/{req_id}/versions/{version_id}')
    def prd_requirement_update_draft(req_id: ReqId, version_id: ReqVerId, body: RequirementDraftUpdate, actor: Actor) -> dict[str, Any]:
        return lib.update_draft_version(actor, req_id, version_id, body.model_dump(exclude_unset=True))

    @router.post('/prd/requirements/{req_id}/versions/{version_id}/publish')
    def prd_requirement_publish(req_id: ReqId, version_id: ReqVerId, actor: Actor) -> dict[str, Any]:
        return lib.publish_version(actor, req_id, version_id)

    @router.post('/prd/requirements/{req_id}/archive')
    def prd_requirement_archive(req_id: ReqId, actor: Actor) -> dict[str, Any]:
        return lib.archive_requirement(actor, req_id)

    # ---------- P1: Async DOCX Import & Candidate Review ----------
    @router.get('/prd/imports/template')
    def prd_import_template(actor: Actor):
        from .prd_import_template import build_import_template_bytes
        data = build_import_template_bytes()
        fname = '标准需求规格导入模板.docx'
        return Response(
            data,
            media_type='application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            headers={
                'Content-Disposition': f"attachment; filename*=UTF-8''{quote(fname)}",
                'X-Content-Type-Options': 'nosniff',
            },
        )

    @router.post('/prd/imports/upload', status_code=202, operation_id='prdImportUploadWithRule',
                 openapi_extra={'requestBody': {'required': True, 'content': {
                     'application/octet-stream': {'schema': {'type': 'string', 'format': 'binary'}},
                 }}})
    async def prd_import_upload(request: Request, actor: Actor, product_line_id: str,
                                filename: str = 'requirements.docx',
                                rule_template_id: str = DEFAULT_IMPORT_RULE_ID) -> dict[str, Any]:
        lib.require_maintainer(actor)
        data = await request.body()
        return lib.upload_import_batch(actor, product_line_id, filename, data, rule_template_id)

    @router.get('/prd/imports')
    def prd_imports_list(actor: Actor, product_line_id: str | None = None) -> list[dict[str, Any]]:
        return lib.list_import_batches(actor, product_line_id)

    @router.get('/prd/imports/{batch_id}', response_model=ImportBatchDetail)
    def prd_import_get(batch_id: BatchId, actor: Actor) -> dict[str, Any]:
        return lib.get_import_batch(actor, batch_id)

    @router.delete(
        '/prd/imports/{batch_id}', operation_id='prdDeleteImportBatch', response_model=ImportBatchDeleteResponse,
        responses={503: {'description': 'Compatibility read-only mode'}},
    )
    def prd_import_delete(batch_id: BatchId, actor: Actor) -> dict[str, Any]:
        return lib.delete_import_batch(actor, batch_id)

    @router.post('/prd/imports/{batch_id}/retry', status_code=202)
    def prd_import_retry(batch_id: BatchId, actor: Actor) -> dict[str, Any]:
        return lib.retry_import_batch(actor, batch_id)

    @router.get('/prd/imports/{batch_id}/original')
    def prd_import_original(batch_id: BatchId, actor: Actor):
        data, fname = lib.download_import_original(actor, batch_id)
        return Response(
            data,
            media_type='application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            headers={
                'Content-Disposition': f"attachment; filename*=UTF-8''{quote(fname)}",
                'X-Content-Type-Options': 'nosniff',
            },
        )

    @router.put('/prd/imports/{batch_id}/candidates/{cand_id}', response_model=ImportCandidateDetail)
    def prd_candidate_update(batch_id: BatchId, cand_id: CandId, body: CandidateUpdate, actor: Actor) -> dict[str, Any]:
        return lib.update_candidate(actor, batch_id, cand_id, body.model_dump(exclude_unset=True))

    @router.post('/prd/imports/{batch_id}/candidates/{cand_id}/split', status_code=201, response_model=ImportCandidateDetail)
    def prd_candidate_split(batch_id: BatchId, cand_id: CandId, body: CandidateSplit, actor: Actor) -> dict[str, Any]:
        return lib.split_candidate(actor, batch_id, cand_id, body.new_title, split_after=body.split_after)

    @router.post('/prd/imports/{batch_id}/candidates/merge', response_model=ImportCandidateDetail)
    def prd_candidate_merge(batch_id: BatchId, body: CandidateMerge, actor: Actor) -> dict[str, Any]:
        return lib.merge_candidates(actor, batch_id, body.candidate_ids, body.merged_title)

    @router.post('/prd/imports/{batch_id}/publish', response_model=ImportPublishResult)
    def prd_candidates_publish(batch_id: BatchId, body: CandidatePublish, actor: Actor) -> dict[str, Any]:
        return lib.publish_candidates(actor, batch_id, **body.model_dump(exclude_unset=True))

    # ---------- Protected Assets ----------
    @router.post(
        '/prd/assets/upload',
        status_code=201,
        response_model=PrdAssetUploadResponse,
        openapi_extra={
            'requestBody': {
                'required': True,
                'description': 'Raw image bytes (PNG/JPEG/GIF/WebP, 1B to 10 MiB).',
                'content': {
                    'application/octet-stream': {
                        'schema': {'type': 'string', 'format': 'binary'},
                    },
                    'image/*': {
                        'schema': {'type': 'string', 'format': 'binary'},
                    },
                },
            }
        },
    )
    async def prd_asset_upload(request: Request, actor: Actor, scope_kind: Literal['standard', 'project'], scope_id: str, caption: str = '') -> dict[str, Any]:
        data = await request.body()
        return lib.upload_asset(actor, scope_kind, scope_id, data, caption)

    @router.get('/prd/assets/{asset_id}')
    def prd_asset_read(asset_id: AssetId, actor: Actor, thumb: bool = False):
        data, mime = lib.read_asset(actor, asset_id, thumb=thumb)
        return Response(data, media_type=mime, headers={'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff'})

    # ---------- Word Templates available for PRD ----------
    @router.get('/prd/templates')
    def prd_templates(actor: Actor) -> list[dict[str, Any]]:
        out = [{'id': PRD_BUILTIN_TEMPLATE_ID, 'name': '内置需求规格说明书模板', 'builtin': True, 'version': 1}]
        with service.db.read() as con:
            rows = con.execute(
                """SELECT id, family, version, name, sha256, created_at
                   FROM word_template_versions
                   WHERE active=1 AND id NOT IN (SELECT template_id FROM word_template_deletions)
                   ORDER BY family, version DESC"""
            ).fetchall()
            for r in rows:
                out.append({**dict(r), 'builtin': False})
        return out

    # ---------- P2: Project PRD Workspace, Selection, Editing & TOC ----------
    @router.get('/prd/projects')
    def prd_projects_list(actor: Actor) -> list[dict[str, Any]]:
        return prj.list_projects(actor)

    @router.post('/prd/projects', status_code=201)
    def prd_projects_create(body: PrdProjectCreate, actor: Actor) -> dict[str, Any]:
        values = body.model_dump(exclude={'initial_version_overrides'})
        if body.initial_version_overrides is not None:
            values['version_overrides'] = body.initial_version_overrides
        return prj.create_prd_project(actor, **values)

    @router.get('/prd/projects/{project_id}')
    def prd_project_workspace(project_id: ProjectId, actor: Actor) -> dict[str, Any]:
        return prj.get_workspace(actor, project_id)

    @router.put('/prd/projects/{project_id}/settings')
    def prd_project_settings(project_id: ProjectId, body: WorkspaceSettingsUpdate, actor: Actor) -> dict[str, Any]:
        return prj.update_workspace_settings(actor, project_id, body.model_dump(exclude_unset=True))

    @router.post('/prd/projects/{project_id}/adopt/preview', response_model=AdoptPreviewResponse)
    def prd_project_adopt_preview(project_id: ProjectId, body: AdoptPreviewRequest, actor: Actor) -> dict[str, Any]:
        return prj.preview_adopt(actor, project_id, **body.model_dump())

    @router.post('/prd/projects/{project_id}/adopt/commit', status_code=201)
    def prd_project_adopt_commit(project_id: ProjectId, body: AdoptCommitRequest, actor: Actor) -> dict[str, Any]:
        return prj.commit_adopt(actor, project_id, **body.model_dump())

    @router.post('/prd/projects/{project_id}/items', status_code=201)
    def prd_project_custom_item(project_id: ProjectId, body: CustomItemCreate, actor: Actor) -> dict[str, Any]:
        return prj.create_custom_item(actor, project_id, body.model_dump())

    @router.get('/prd/projects/{project_id}/items/{item_id}')
    def prd_project_item_detail(project_id: ProjectId, item_id: ItemId, actor: Actor) -> dict[str, Any]:
        return prj.get_item_detail(actor, project_id, item_id)

    @router.put('/prd/projects/{project_id}/items/{item_id}')
    def prd_project_item_update(project_id: ProjectId, item_id: ItemId, body: ProjectItemUpdate, actor: Actor) -> dict[str, Any]:
        data = body.model_dump(exclude_unset=True)
        expected = data.pop('expected_revision')
        return prj.update_item(actor, project_id, item_id, expected, data)

    @router.post('/prd/projects/{project_id}/items/{item_id}/upgrade')
    def prd_project_item_upgrade(project_id: ProjectId, item_id: ItemId, body: ProjectItemUpgrade, actor: Actor) -> dict[str, Any]:
        return prj.apply_upgrade_item(actor, project_id, item_id, body.expected_revision, body.field_strategies)

    @router.post('/prd/projects/{project_id}/replacements/preview', operation_id='prdProjectReplacementsPreview',
                 response_model=ReplacementsPreviewResponse)
    def prd_project_replacements_preview(project_id: ProjectId, body: ReplacementsPreviewRequest, actor: Actor) -> dict[str, Any]:
        return prj.preview_replacements(actor, project_id, body.model_dump())

    @router.post('/prd/projects/{project_id}/replacements/apply', operation_id='prdProjectReplacementsApply',
                 response_model=ReplacementsApplyResponse)
    def prd_project_replacements_apply(project_id: ProjectId, body: ReplacementsApplyRequest, actor: Actor) -> dict[str, Any]:
        return prj.apply_replacements(actor, project_id, body.model_dump())

    @router.post('/prd/projects/{project_id}/toc', status_code=201)
    def prd_project_toc_create(project_id: ProjectId, body: TocSectionCreate, actor: Actor) -> dict[str, Any]:
        return prj.create_toc_section(actor, project_id, body.title, body.parent_id, body.free_content)

    @router.post('/prd/projects/{project_id}/toc/reorder', operation_id='prdProjectTocReorder', response_model=TocReorderResponse)
    def prd_project_toc_reorder(project_id: ProjectId, body: TocReorderRequest, actor: Actor) -> dict[str, Any]:
        return prj.reorder_toc(actor, project_id, body.parent_id, body.ordered_node_ids)

    @router.post('/prd/projects/{project_id}/toc/move', operation_id='prdProjectTocMove', response_model=TocReorderResponse)
    def prd_project_toc_move(project_id: ProjectId, body: TocMoveRequest, actor: Actor) -> dict[str, Any]:
        return prj.move_toc_node(project_id, body.node_id, body.target_parent_id, body.target_position, actor=actor)

    @router.post('/prd/projects/{project_id}/toc/normalize/preview', operation_id='prdProjectTocNormalizePreview',
                 response_model=TocNormalizePreviewResponse)
    def prd_project_toc_normalize_preview(project_id: ProjectId, actor: Actor) -> dict[str, Any]:
        return prj.preview_toc_normalization(actor, project_id)

    @router.post('/prd/projects/{project_id}/toc/normalize/apply', operation_id='prdProjectTocNormalizeApply',
                 response_model=TocNormalizeApplyResponse)
    def prd_project_toc_normalize_apply(project_id: ProjectId, body: TocNormalizeApplyRequest,
                                        actor: Actor) -> dict[str, Any]:
        return prj.apply_toc_normalization(actor, project_id, **body.model_dump())

    @router.post('/prd/projects/{project_id}/toc/normalize/undo', operation_id='prdProjectTocNormalizeUndo',
                 response_model=TocNormalizeUndoResponse)
    def prd_project_toc_normalize_undo(project_id: ProjectId, body: TocNormalizeUndoRequest,
                                       actor: Actor) -> dict[str, Any]:
        return prj.undo_toc_normalization(actor, project_id, **body.model_dump())

    @router.put('/prd/projects/{project_id}/toc/{node_id}')
    def prd_project_toc_update(project_id: ProjectId, node_id: TocId, body: TocNodeUpdate, actor: Actor) -> dict[str, Any]:
        return prj.update_toc_node(actor, project_id, node_id, body.model_dump(exclude_unset=True))

    @router.post('/prd/projects/{project_id}/toc/{node_id}/unwrap', operation_id='prdProjectTocUnwrap',
                 response_model=TocUnwrapResponse)
    def prd_project_toc_unwrap(project_id: ProjectId, node_id: TocId, actor: Actor) -> dict[str, Any]:
        return prj.unwrap_toc_node(actor, project_id, node_id)

    @router.delete('/prd/projects/{project_id}/toc/{node_id}')
    def prd_project_toc_delete(project_id: ProjectId, node_id: TocId, actor: Actor) -> dict[str, Any]:
        return prj.delete_toc_node(actor, project_id, node_id)

    # ---------- P3: Validation, Review, Frozen Delivery & Diff ----------
    @router.get('/prd/projects/{project_id}/validation')
    def prd_project_validation(project_id: ProjectId, actor: Actor) -> dict[str, Any]:
        return prj.validate_project(actor, project_id)

    @router.get('/prd/projects/{project_id}/reviews')
    def prd_project_reviews(project_id: ProjectId, actor: Actor) -> list[dict[str, Any]]:
        return prj.list_reviews(actor, project_id)

    @router.post('/prd/projects/{project_id}/reviews', status_code=201)
    def prd_project_review_submit(project_id: ProjectId, body: ReviewSubmit, actor: Actor) -> dict[str, Any]:
        return prj.submit_review(actor, project_id, body.expected_revision, body.status, body.comment)

    @router.get('/prd/projects/{project_id}/deliveries')
    def prd_project_deliveries(project_id: ProjectId, actor: Actor) -> list[dict[str, Any]]:
        return prj.list_deliveries(actor, project_id)

    @router.post('/prd/projects/{project_id}/deliveries', status_code=202)
    def prd_project_delivery_enqueue(project_id: ProjectId, body: DeliveryEnqueue, actor: Actor) -> dict[str, Any]:
        return prj.enqueue_delivery(
            actor,
            project_id,
            delivery_kind=body.delivery_kind,
            expected_revision=body.expected_revision,
            word_template_id=body.word_template_id,
            version_label=body.version_label,
            release_date=body.release_date,
        )

    @router.get('/prd/projects/{project_id}/deliveries/compare')
    def prd_project_delivery_compare(project_id: ProjectId, base: str, target: str, actor: Actor) -> dict[str, Any]:
        return prj.compare_deliveries(actor, project_id, base, target)

    @router.get('/prd/projects/{project_id}/deliveries/{delivery_id}')
    def prd_project_delivery_get(project_id: ProjectId, delivery_id: DeliveryId, actor: Actor) -> dict[str, Any]:
        return prj.get_delivery(actor, project_id, delivery_id)

    @router.post('/prd/projects/{project_id}/deliveries/{delivery_id}/retry', status_code=202)
    def prd_project_delivery_retry(project_id: ProjectId, delivery_id: DeliveryId, actor: Actor) -> dict[str, Any]:
        return prj.retry_delivery(actor, project_id, delivery_id)

    @router.get('/prd/projects/{project_id}/deliveries/{delivery_id}/download')
    def prd_project_delivery_download(project_id: ProjectId, delivery_id: DeliveryId, actor: Actor):
        data, fname, sha = prj.download_delivery(actor, project_id, delivery_id)
        return Response(
            data,
            media_type='application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            headers={
                'Content-Disposition': f"attachment; filename*=UTF-8''{quote(fname)}",
                'X-Artifact-SHA256': sha,
                'X-Content-Type-Options': 'nosniff',
            },
        )
