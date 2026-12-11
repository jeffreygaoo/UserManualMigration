"""FastAPI routes for PRD V1.1.0 (Standard Requirement Library, DOCX Import, Project Authoring, Review & Frozen Delivery)."""
from typing import Annotated, Any, Literal
from urllib.parse import quote

from fastapi import APIRouter, Path as ApiPath, Query, Request
from fastapi.responses import Response
from pydantic import BaseModel, ConfigDict, Field, field_validator

from .errors import FactoryError
from .prd_ai import PrdAi
from .prd_library import PrdLibrary
from .prd_project import PrdProjectService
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


class StrictModel(BaseModel):
    model_config = ConfigDict(extra='forbid')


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
    submodule_name: str = Field(default='', max_length=120)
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
    submodule_name: str = Field(default='', max_length=120)
    title: str = Field(min_length=1, max_length=200)
    preconditions: Any = None
    description: Any = None
    constraints: Any = None
    applicable_versions: list[str] = Field(default_factory=list)
    dependencies: list[str] = Field(default_factory=list)
    pending_items: list[str] = Field(default_factory=list)
    implementation_status: Literal['implemented', 'pending_confirmation', 'not_developed'] = 'implemented'
    publish: bool = False


class RequirementDraftUpdate(StrictModel):
    title: str | None = None
    module_name: str | None = None
    submodule_name: str | None = None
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


class CandidatePublish(StrictModel):
    candidate_ids: list[str] = Field(min_length=1, max_length=200)
    publish_immediately: bool = True


class PrdProjectCreate(StrictModel):
    name: str = Field(min_length=1, max_length=200)
    customer: str = Field(default='', max_length=200)
    platform_name: str = Field(default='', max_length=200)
    document_title: str = Field(default='', max_length=200)
    requirement_ids: list[str] = Field(default_factory=list, max_length=500)


class WorkspaceSettingsUpdate(StrictModel):
    document_title: str | None = None
    word_template_id: str | None = None


class AdoptPreviewRequest(StrictModel):
    requirement_ids: list[str] = Field(default_factory=list, max_length=500)


class AdoptCommitRequest(StrictModel):
    requirement_ids: list[str] = Field(default_factory=list, max_length=500)
    confirmed_dependency_ids: list[str] = Field(default_factory=list, max_length=500)
    parent_toc_id: str | None = None


class CustomItemCreate(StrictModel):
    title: str = Field(min_length=1, max_length=200)
    module_name: str = Field(default='项目专属', max_length=120)
    submodule_name: str = Field(default='', max_length=120)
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
    parent_id: str | None = None
    position: int | None = None
    free_content: Any = None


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
    @router.get('/prd/product-lines')
    def prd_product_lines(actor: Actor) -> list[dict[str, Any]]:
        return lib.list_product_lines(actor)

    @router.get('/prd/catalog')
    def prd_catalog(actor: Actor, product_line_id: str | None = None) -> list[dict[str, Any]]:
        return lib.list_catalog(actor, product_line_id)

    @router.post('/prd/catalog', status_code=201)
    def prd_catalog_create(body: CatalogCreate, actor: Actor) -> dict[str, Any]:
        return lib.create_catalog_node(actor, body.product_line_id, body.name, body.node_kind, body.parent_id)

    @router.delete('/prd/catalog/{node_id}')
    def prd_catalog_delete(node_id: CatId, actor: Actor) -> dict[str, Any]:
        return lib.delete_catalog_node(actor, node_id)

    @router.get('/prd/requirements')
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

    @router.get('/prd/requirements/{req_id}')
    def prd_requirement_get(req_id: ReqId, actor: Actor) -> dict[str, Any]:
        return lib.get_requirement(actor, req_id)

    @router.post('/prd/requirements/{req_id}/drafts', status_code=201)
    def prd_requirement_draft(req_id: ReqId, actor: Actor) -> dict[str, Any]:
        return lib.create_draft_version(actor, req_id)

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

    @router.post('/prd/imports/upload', status_code=202)
    async def prd_import_upload(request: Request, actor: Actor, product_line_id: str, filename: str = 'requirements.docx') -> dict[str, Any]:
        lib.require_maintainer(actor)
        data = await request.body()
        return lib.upload_import_batch(actor, product_line_id, filename, data)

    @router.get('/prd/imports')
    def prd_imports_list(actor: Actor, product_line_id: str | None = None) -> list[dict[str, Any]]:
        return lib.list_import_batches(actor, product_line_id)

    @router.get('/prd/imports/{batch_id}')
    def prd_import_get(batch_id: BatchId, actor: Actor) -> dict[str, Any]:
        return lib.get_import_batch(actor, batch_id)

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

    @router.put('/prd/imports/{batch_id}/candidates/{cand_id}')
    def prd_candidate_update(batch_id: BatchId, cand_id: CandId, body: CandidateUpdate, actor: Actor) -> dict[str, Any]:
        return lib.update_candidate(actor, batch_id, cand_id, body.model_dump(exclude_unset=True))

    @router.post('/prd/imports/{batch_id}/candidates/{cand_id}/split', status_code=201)
    def prd_candidate_split(batch_id: BatchId, cand_id: CandId, body: CandidateSplit, actor: Actor) -> dict[str, Any]:
        return lib.split_candidate(actor, batch_id, cand_id, body.new_title, split_after=body.split_after)

    @router.post('/prd/imports/{batch_id}/candidates/merge')
    def prd_candidate_merge(batch_id: BatchId, body: CandidateMerge, actor: Actor) -> dict[str, Any]:
        return lib.merge_candidates(actor, batch_id, body.candidate_ids, body.merged_title)

    @router.post('/prd/imports/{batch_id}/publish')
    def prd_candidates_publish(batch_id: BatchId, body: CandidatePublish, actor: Actor) -> dict[str, Any]:
        return lib.publish_candidates(actor, batch_id, body.candidate_ids, publish_immediately=body.publish_immediately)

    # ---------- Protected Assets ----------
    @router.post('/prd/assets/upload', status_code=201)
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
        return prj.create_prd_project(actor, **body.model_dump())

    @router.get('/prd/projects/{project_id}')
    def prd_project_workspace(project_id: ProjectId, actor: Actor) -> dict[str, Any]:
        return prj.get_workspace(actor, project_id)

    @router.put('/prd/projects/{project_id}/settings')
    def prd_project_settings(project_id: ProjectId, body: WorkspaceSettingsUpdate, actor: Actor) -> dict[str, Any]:
        return prj.update_workspace_settings(actor, project_id, body.model_dump(exclude_unset=True))

    @router.post('/prd/projects/{project_id}/adopt/preview')
    def prd_project_adopt_preview(project_id: ProjectId, body: AdoptPreviewRequest, actor: Actor) -> dict[str, Any]:
        return prj.preview_adopt(actor, project_id, body.requirement_ids)

    @router.post('/prd/projects/{project_id}/adopt/commit', status_code=201)
    def prd_project_adopt_commit(project_id: ProjectId, body: AdoptCommitRequest, actor: Actor) -> dict[str, Any]:
        return prj.commit_adopt(
            actor,
            project_id,
            body.requirement_ids,
            confirmed_dependency_ids=body.confirmed_dependency_ids,
            parent_toc_id=body.parent_toc_id,
        )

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

    @router.post('/prd/projects/{project_id}/toc', status_code=201)
    def prd_project_toc_create(project_id: ProjectId, body: TocSectionCreate, actor: Actor) -> dict[str, Any]:
        return prj.create_toc_section(actor, project_id, body.title, body.parent_id, body.free_content)

    @router.put('/prd/projects/{project_id}/toc/{node_id}')
    def prd_project_toc_update(project_id: ProjectId, node_id: TocId, body: TocNodeUpdate, actor: Actor) -> dict[str, Any]:
        return prj.update_toc_node(actor, project_id, node_id, body.model_dump(exclude_unset=True))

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
