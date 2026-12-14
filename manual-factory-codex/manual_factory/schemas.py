from typing import Annotated, Any, Literal, Union
import unicodedata
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
DocId = Annotated[str, StringConstraints(pattern=r"^(doc|new)_[0-9a-f]{32}$")]
BaselineId = Annotated[str, StringConstraints(pattern=r"^base_[0-9a-f]{32}$")]


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)


class Input(StrictModel):
    pass


class LocalImport(Input):
    display_name: Name
    directory: Annotated[str, Field(min_length=1, max_length=2048)]


class GitImport(Input):
    display_name: Name
    repository_url: Annotated[str, Field(min_length=1, max_length=2048)]
    ref: Annotated[str, Field(min_length=1, max_length=200)] = "HEAD"


class GitAccess(Input):
    repository_url: Annotated[str,Field(min_length=1,max_length=2048)]
    ref: Annotated[str,Field(min_length=1,max_length=200)] = 'HEAD'


class GitCredential(Input):
    repository_url: Annotated[str,Field(min_length=1,max_length=2048)]
    username: Annotated[str,StringConstraints(strip_whitespace=True,min_length=1,max_length=200)] = 'oauth2'
    token: Annotated[str,Field(min_length=8,max_length=512,repr=False)]


class GitServerSave(Input):
    host: Annotated[str,Field(min_length=1,max_length=253)]
    port: Annotated[int,Field(ge=1,le=65535)] = 443
    name: Name
    enabled: bool = True
    ca_pem: Annotated[str,Field(max_length=65536)] = ''
    expected_version: Annotated[int,Field(ge=0)] = 0


class DeliveryDeletionPreview(Input):
    job_ids: Annotated[list[Annotated[str,StringConstraints(pattern=r'^job_[0-9a-f]{32}$')]],Field(min_length=1,max_length=100)]


class DeliveryDeletionApply(DeliveryDeletionPreview):
    confirmation: Annotated[str,Field(max_length=100)]
    plan_token: Annotated[str,StringConstraints(pattern=r'^[0-9a-f]{64}$')]


class CreateProject(Input):
    name: Name
    baseline_id: BaselineId
    customer: Annotated[str, Field(max_length=200)] = ""
    platform_name: Annotated[str, Field(max_length=200)] = ""
    remove_modules: Annotated[list[Name], Field(max_length=500)] = []
    excluded_document_ids: Annotated[list[DocId], Field(max_length=10000)] = []


class Versioned(Input):
    expected_revision: Annotated[int, Field(ge=1)]


NavigationId=Annotated[str,StringConstraints(pattern=r'^nav_[a-z0-9_]{1,90}$')]


class NavigationMove(Versioned):
    node_id: NavigationId
    target_parent_id: NavigationId | None = None
    placement: Literal['first','last','before','after'] = 'last'
    anchor_id: NavigationId | None = None


class EditDocument(Versioned):
    content: Annotated[str, Field(max_length=1024*1024)]
    mutation_id: Annotated[str, StringConstraints(pattern=r'^mut_[0-9a-f]{32}$')] | None = None


class AIConfig(Input):
    api_key: Annotated[str, Field(max_length=512, repr=False)] = ''
    model: Annotated[str, StringConstraints(pattern=r'^[A-Za-z0-9_./:-]{1,100}$')] = 'deepseek-flash'
    provider: Literal['deepseek','qwen','custom'] = 'deepseek'
    base_url: Annotated[str,Field(max_length=2048)] = ''

AIConnectionId = Annotated[str,StringConstraints(pattern=r'^aisvc_[0-9a-f]{32}$')]
AIModelId = Annotated[str,StringConstraints(pattern=r'^[A-Za-z0-9_./:-]{1,100}$')]

class AIConnectionProbe(Input):
    connection_id: AIConnectionId | None = None
    expected_version: Annotated[int,Field(ge=0)] = 0
    provider: Literal['deepseek','qwen','custom'] = 'custom'
    base_url: Annotated[str,Field(max_length=2048)] = ''
    api_key: Annotated[str,Field(max_length=512,repr=False)] = ''
    allow_private: bool = False
    allow_http: bool = False

class AIConnectionSave(AIConnectionProbe):
    name: Annotated[str,StringConstraints(strip_whitespace=True,min_length=1,max_length=200)]
    models: Annotated[list[AIModelId],Field(min_length=1,max_length=1000)]
    default_model: AIModelId
    enabled: bool = False

class AIConnectionVersion(Input):
    expected_version: Annotated[int,Field(ge=1)]

class AIConnectionAvailability(AIConnectionVersion):
    enabled: bool

class AIConnectionDelete(AIConnectionVersion):
    confirmation: Annotated[str,Field(max_length=200)]

class AIPreference(Input):
    expected_version: Annotated[int,Field(ge=0)] = 0
    connection_id: AIConnectionId
    model: AIModelId


class AIGenerate(Versioned):
    connection_id: Annotated[str,StringConstraints(pattern=r'^aisvc_[0-9a-f]{32}$')] | None = None
    model: Annotated[str,StringConstraints(pattern=r'^[A-Za-z0-9_./:-]{1,100}$')] | None = None
    mode: Literal['new','rewrite']
    prompt: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=8000)]
    title: Annotated[str, Field(max_length=200)] = ''
    doc_id: DocId | None = None
    reference_ids: Annotated[list[DocId],Field(max_length=5)] = []
    screenshot_ids: Annotated[list[Annotated[str,StringConstraints(pattern=r'^shot_[0-9a-f]{32}$')]],Field(max_length=10)] = []


class AICandidate(Input):
    connection_id: Annotated[str,StringConstraints(pattern=r'^aisvc_[0-9a-f]{32}$')] | None = None
    service_name: Annotated[str,Field(max_length=200)] = ''
    generated_at: Annotated[str,Field(max_length=50)] = ''
    doc_id: DocId | None = None
    content: Annotated[str,Field(min_length=1,max_length=1024*1024)]
    expected_revision: Annotated[int,Field(ge=1)]
    model: Annotated[str,Field(max_length=100)] = ''
    provider: Annotated[str,Field(max_length=40)] = ''
    segments: Annotated[int,Field(ge=1,le=20)] = 1
    original_content: Annotated[str,Field(max_length=1024*1024)] = ''


class AIBatchApply(Versioned):
    candidates: Annotated[list[AICandidate],Field(min_length=1,max_length=10)]


class AIDraftSave(Input):
    connection_id: Annotated[str,StringConstraints(pattern=r'^aisvc_[0-9a-f]{32}$')] | None = None
    model: Annotated[str,Field(max_length=100)] = ''
    draft_id: Annotated[str,StringConstraints(pattern=r'^aid_[0-9a-f]{32}$')] | None = None
    draft_version: Annotated[int,Field(ge=1)] | None = None
    mode: Literal['new','rewrite','batch']
    title: Annotated[str,Field(max_length=200)] = ''
    module: Annotated[str,Field(max_length=500)] = 'custom'
    prompt: Annotated[str,Field(max_length=8000)] = ''
    doc_id: DocId | None = None
    reference_ids: Annotated[list[DocId],Field(max_length=5)] = []
    screenshot_ids: Annotated[list[Annotated[str,StringConstraints(pattern=r'^shot_[0-9a-f]{32}$')]],Field(max_length=10)] = []
    document_ids: Annotated[list[DocId],Field(max_length=10)] = []
    candidates: Annotated[list[AICandidate],Field(max_length=10)] = []


class AIDraftDelete(Input):
    draft_version: Annotated[int,Field(ge=1)]


TemplateId = Annotated[str,StringConstraints(pattern=r'^(manual-zh-v[1-9][0-9]*|wt_[0-9a-f]{32})$')]
FontName = Annotated[str,StringConstraints(pattern=r'^[^\x00-\x1f<>]{1,80}$')]


class WordStyle(Input):
    font: FontName
    latin_font: FontName
    size: Annotated[float,Field(ge=8,le=36)]
    bold: bool
    color: Annotated[str,StringConstraints(pattern=r'^[0-9A-Fa-f]{6}$')]
    space_after: Annotated[float,Field(ge=0,le=36)]
    line_spacing: Annotated[float,Field(ge=1,le=2.5)]


class WordPage(Input):
    width: Annotated[float,Field(ge=18,le=32)]
    height: Annotated[float,Field(ge=18,le=45)]
    top: Annotated[float,Field(ge=.5,le=5)]
    bottom: Annotated[float,Field(ge=.5,le=5)]
    left: Annotated[float,Field(ge=.5,le=5)]
    right: Annotated[float,Field(ge=.5,le=5)]


class WordSettings(Input):
    page: WordPage
    styles: dict[str,WordStyle]


class CreateWordTemplate(Input):
    name: Name
    parent_id: TemplateId | None = None
    settings: WordSettings | None = None
    data_base64: Annotated[str,Field(max_length=2796204)] | None = None


class WordTemplateSelection(Versioned):
    template_id: TemplateId


class TemplateAvailability(Input):
    active: bool

class TemplateDeletion(Input):
    scope: Literal['version','family'] = 'version'
    confirmation: Annotated[str,Field(max_length=200)]
    plan_token: Annotated[str,StringConstraints(pattern=r'^[0-9a-f]{64}$')]


class Delivery(Versioned):
    manual_version: Annotated[str, Field(max_length=80)] = ''
    release_date: Annotated[str, StringConstraints(pattern=r'^(|[0-9]{4}-[0-9]{2}-[0-9]{2})$')] = ''
    platform_version: Annotated[str, Field(max_length=80)] = ''


class Remove(Input):
    op: Literal["REMOVE", "RESTORE"]
    doc_id: DocId


class Override(Input):
    op: Literal["OVERRIDE"]
    doc_id: DocId
    content: Annotated[str, Field(max_length=1024*1024)]
    # Field-level deletions applied after merge; only sidebar_label may be cleared.
    clear_meta: list[str] | None = None


class Add(Input):
    op: Literal["ADD"]
    doc_id: Annotated[str, StringConstraints(pattern=r"^new_[0-9a-f]{32}$")]
    file: Annotated[str, Field(min_length=1, max_length=500)]
    content: Annotated[str, Field(max_length=1024*1024)]
    parent_node_id: NavigationId | None = None


class Reorder(Input):
    op: Literal["REORDER"]
    doc_id: DocId
    position: Annotated[int, Field(ge=0, le=9999)]


Operation = Annotated[Union[Remove, Override, Add, Reorder], Field(discriminator="op")]


class Operations(Versioned):
    operations: Annotated[list[Operation], Field(min_length=1, max_length=500)]



class Modules(Versioned):
    remove_modules: Annotated[list[Name], Field(max_length=500)]


class Scope(Versioned):
    excluded_document_ids: Annotated[list[DocId], Field(max_length=10000)]


class ArticleRoute(Versioned):
    slug: Annotated[str, Field(min_length=1,max_length=300)]

# Titles must be single-line text: control characters would corrupt front matter.
CleanName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]

class ArticleTitle(Versioned):
    title: CleanName
    # Explicitly required nullable field: null clears the label so the sidebar follows title.
    sidebar_label: CleanName | None

    @field_validator('title','sidebar_label')
    @classmethod
    def reject_control_characters(cls,value):
        if value is not None and any(unicodedata.category(character) == 'Cc' for character in value):
            raise ValueError('title fields must not contain control characters')
        return value


class ReplacementPreview(Versioned):
    ignore_case: bool = True
    include_attributes: bool = False
    find: Annotated[str, Field(min_length=1,max_length=200)]
    replacement: Annotated[str, Field(max_length=2000)]
    document_ids: Annotated[list[DocId], Field(max_length=10000)] | None = None


class ReplacementApply(ReplacementPreview):
    match_ids: Annotated[list[str], Field(min_length=1,max_length=2000)]


class ProjectImageUpload(Versioned):
    data_base64: Annotated[str, Field(min_length=1, max_length=14*1024*1024)]


class ImageReference(Versioned):
    image_id: Annotated[str,StringConstraints(pattern=r'^image_[0-9a-f]{32}$')]
    doc_id: DocId


class ImageCleanup(Versioned):
    resources: Annotated[list[Annotated[str,Field(max_length=500)]],Field(min_length=1,max_length=5000)]


class AssetUpload(ProjectImageUpload):
    resource: Annotated[str, Field(min_length=1, max_length=500)]


class UserLogin(Input):
    username: Annotated[str,Field(min_length=1,max_length=64)]
    password: Annotated[str,Field(min_length=1,max_length=256,repr=False)]

class UserCreate(UserLogin):
    role: Literal['admin','editor','viewer'] = 'editor'

class UserUpdate(Input):
    expected_version: Annotated[int,Field(ge=1)]
    role: Literal['admin','editor','viewer']
    active: bool

class UserPassword(Input):
    password: Annotated[str,Field(min_length=10,max_length=256,repr=False)]

class UserDeletion(Input):
    confirmation: Annotated[str,Field(max_length=150)]
    plan_token: Annotated[str,StringConstraints(pattern=r'^[0-9a-f]{64}$')]

class MemberBatch(Input):
    user_ids: Annotated[list[Annotated[str,Field(min_length=1,max_length=100)]],Field(min_length=1,max_length=100)]
    action: Literal['add','remove']
    access: Literal['read','write'] = 'read'

class OwnPassword(UserPassword):
    current_password: Annotated[str,Field(min_length=1,max_length=256,repr=False)]

class PlatformAsset(Input):
    format: Literal['png','svg','ico']
    data: Annotated[str,Field(max_length=1400000)]


class PlatformSettings(Versioned):
    platform_name: Annotated[str,Field(max_length=200)] = ''
    logo_href: Annotated[str,Field(max_length=2000)] = ''
    logo: PlatformAsset | None = None
    logo_dark: PlatformAsset | None = None
    favicon: PlatformAsset | None = None


class ExportRequest(Versioned):
    outputs: Annotated[list[Literal["zip", "docx"]], Field(min_length=1, max_length=2)] = ["zip", "docx"]
    reference_confirmation: Annotated[str,StringConstraints(pattern=r'^[0-9a-f]{64}$')] | None = None


class RetryRequest(Input):
    outputs: Annotated[list[Literal["zip", "docx"]], Field(min_length=1, max_length=2)] | None = None


class Grant(Input):
    actor_id: Name
    access: Literal["read", "write"]


class Archive(Versioned):
    archived: bool


class ErrorDetail(BaseModel):
    code: str
    message: str
    details: dict[str, Any] | None = None


class ErrorResponse(BaseModel):
    error: ErrorDetail


class ProjectConfig(BaseModel):
    platform_settings: dict[str,Any] | None = None
    word_template: dict[str,Any] | None = None
    routes: dict[str,str] = Field(default_factory=dict)
    route_aliases: dict[str,str] = Field(default_factory=dict)
    replacement_undo: dict[str,Any] | None = None
    name: str
    baseline_id: str | None
    remove_modules: list[str]
    excluded_document_ids: list[str] = []
    project_assets: list[str] = []
    variables: dict[str,str]
    operations: list[Operation]
    manual_title: str = ""
    audience: str = ""
    purpose: str = ""
    delivery: dict[str,str] = Field(default_factory=dict)


class SaveReceipt(BaseModel):
    doc_id: str
    mutation_id: str|None = None
    saved_at: str


ProjectKind = Literal["standard", "material", "prd", "container"]
MetadataText = Annotated[str, StringConstraints(max_length=200)]
ProjectName = Annotated[str, StringConstraints(min_length=1, max_length=200)]


class EnablePrdWorkspaceRequest(StrictModel):
    document_title: MetadataText = ''
    requirement_ids: list[str] = Field(default_factory=list, max_length=500)
    version_overrides: dict[str, str] | None = None


class ProjectContainerCreateRequest(EnablePrdWorkspaceRequest):
    name: ProjectName
    customer: MetadataText = ''
    platform_name: MetadataText = ''
    enable_manual: bool = False
    baseline_id: str | None = None
    enable_prd: bool = False
    prd: EnablePrdWorkspaceRequest | None = None


class ProjectMetadataUpdateRequest(StrictModel):
    name: ProjectName | None = None
    customer: MetadataText | None = None
    platform_name: MetadataText | None = None


class EnableManualWorkspaceRequest(StrictModel):
    baseline_id: BaselineId


class ManualWorkspaceSummary(BaseModel):
    enabled: bool
    baseline_id: str | None
    edit_version: int | None


class PrdWorkspaceSummary(BaseModel):
    enabled: bool
    document_title: str
    draft_revision: int | None
    item_count: int
    delivery_count: int


class ProjectWorkspacesStatus(BaseModel):
    manual: ManualWorkspaceSummary
    prd: PrdWorkspaceSummary


class UnifiedProjectSummary(BaseModel):
    id: str
    owner: str
    creator_name: str
    name: str
    customer: str
    platform_name: str
    status: Literal['draft', 'archived']
    project_kind: ProjectKind
    baseline_id: str | None
    edit_version: int
    can_write: bool
    created_at: str
    updated_at: str
    workspaces: ProjectWorkspacesStatus


class UnifiedProjectOverview(UnifiedProjectSummary):
    can_manage_members: bool
    can_delete: bool
    member_count: int


class ProjectResponse(BaseModel):
    project_kind: ProjectKind = "standard"
    id: str
    owner: str
    creator_name: str
    baseline_id: str | None
    name: str
    customer: str
    platform_name: str
    status: str
    config: ProjectConfig
    edit_version: int
    created_at: str
    updated_at: str
    can_write: bool = False
    save_receipt: SaveReceipt | None = None


class ArtifactResponse(BaseModel):
    job_id: str
    kind: Literal['zip','docx']
    state: Literal['queued','running','succeeded','failed','expired','deleted']
    checksum: str|None = None
    error: ErrorDetail|None = None


class JobResponse(BaseModel):
    id: str
    project_id: str
    revision_id: str
    outputs: list[Literal['zip','docx']]
    state: Literal['queued','running','succeeded','partial_success','failed','deleted']
    parent_id: str|None = None
    result: dict[str,Any]|None = None
    error: ErrorDetail|None = None
    created_at: str
    started_at: str|None = None
    finished_at: str|None = None
    artifacts: list[ArtifactResponse]


class DocumentResponse(BaseModel):
    edit_version: int
    baseline_content: str|None
    final_content: str|None
    removed: bool
    doc_id: str
    editing: Literal['markdown_source']
    preview_is_sanitized: bool
    draft_content: str|None = None
    last_saved_at: str|None = None

class ProjectDeletion(Input):
    confirmation: Annotated[str,Field(max_length=250)]
    plan_token: Annotated[str,StringConstraints(pattern=r'^[0-9a-f]{64}$')]

class ProjectRename(Input):
    name: Name
    expected_revision: Annotated[int,Field(ge=1)]

class ExternalLinkPreview(Versioned):
    mode: Literal['full','prefix'] = 'full'
    old_prefix: Annotated[str,Field(max_length=2000)] = ''
    occurrence_ids: Annotated[list[Annotated[str,StringConstraints(pattern=r'^[0-9a-f]{64}$')]],Field(min_length=1,max_length=2000)]
    new_url: Annotated[str,Field(min_length=1,max_length=2000)]

class ExternalLinkApply(ExternalLinkPreview):
    plan_token: Annotated[str,StringConstraints(pattern=r'^[0-9a-f]{64}$')]


class AIServiceSave(Input):
    host: Annotated[str,Field(min_length=1,max_length=253)]
    name: Name
    enabled: bool = True
    expected_version: Annotated[int,Field(ge=0)] = 0

class AIServiceDelete(Input):
    host: Annotated[str,Field(min_length=1,max_length=253)]
    expected_version: Annotated[int,Field(ge=0)]
    confirmation: Annotated[str,Field(max_length=250)]


class AIModelList(Input):
    api_key: Annotated[str,Field(max_length=512,repr=False)] = ''
    provider: Literal['deepseek','qwen','custom'] = 'deepseek'
    base_url: Annotated[str,Field(max_length=2048)] = ''


class CreateMaterialProject(Input):
    name: Name
    manual_title: Annotated[str,Field(max_length=200)] = ""
    word_template_id: Annotated[str,Field(max_length=80)] | None = None
    customer: Annotated[str,Field(max_length=200)] = ''
    platform_name: Annotated[str,Field(max_length=200)] = ''
    audience: Annotated[str,Field(max_length=2000)] = ''
    purpose: Annotated[str,Field(max_length=4000)] = ''

class MaterialChapter(Input):
    id: Annotated[str,StringConstraints(pattern=r'^mch_[0-9a-f]{32}$')]
    parent_id: Annotated[str,StringConstraints(pattern=r'^mch_[0-9a-f]{32}$')] | None = None
    title: Name
    node_kind: Literal['group','article'] = 'article'
    position: Annotated[int,Field(ge=0,le=10000)] = 0
    content: Annotated[str,Field(max_length=1024*1024)] = ''

class MaterialContentSave(Versioned):
    chapters: Annotated[list[MaterialChapter],Field(max_length=1000)]


class MaterialBatchCreate(Input):
    name: Name
    project_id: Annotated[str,StringConstraints(pattern=r'^prj_[0-9a-f]{32}$')] | None = None


class MaterialRename(Input):
    name: Name
    expected_name: Annotated[str,Field(min_length=1,max_length=200)]

class MaterialDelete(Input):
    confirmation: Annotated[str,Field(max_length=500)]
    plan_token: Annotated[str,StringConstraints(pattern=r'^[0-9a-f]{64}$')]

class MaterialCopy(Input):
    version_id: Annotated[str,StringConstraints(pattern=r'^mver_[0-9a-f]{32}$')]
    project_id: Annotated[str,StringConstraints(pattern=r'^prj_[0-9a-f]{32}$')]
    confirmation: Annotated[str,Field(max_length=500)]


class MaterialSettings(Versioned):
    manual_title: Name
    audience: Annotated[str,Field(max_length=2000)] = ''
    purpose: Annotated[str,Field(max_length=4000)] = ''
    word_template_id: Annotated[str,Field(min_length=1,max_length=80)]

class MaterialBinding(Versioned):
    version_id: Annotated[str,StringConstraints(pattern=r'^mver_[0-9a-f]{32}$')]
    parse_job_id: Annotated[str,StringConstraints(pattern=r'^mparse_[0-9a-f]{32}$')]

class MaterialAdoptImage(Versioned):
    version_id: Annotated[str,StringConstraints(pattern=r'^mver_[0-9a-f]{32}$')]
    image_id: Annotated[str,StringConstraints(pattern=r'^mimg_[0-9a-f]{32}$')]


class MaterialAIContext(Versioned):
    block_ids: list[str] = Field(min_length=1,max_length=40)


class PublishProjectSource(Versioned):
    display_name: Name
    accept_reference_risks: bool = False


class GitPushTargetSave(Input):
    name: Name
    repository_url: Annotated[str, Field(min_length=1, max_length=2048)]
    username: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)] = 'oauth2'
    token: Annotated[str, Field(max_length=512, repr=False)] = ''
    default_branch_prefix: Annotated[str, Field(max_length=100)] = 'manual/'
    preserve_paths: Annotated[list[Annotated[str, Field(min_length=1, max_length=200)]], Field(max_length=50)] = ['.gitlab-ci.yml', 'helm', 'k8s', 'deploy', 'charts']
    is_default: bool = False
    enabled: bool = True
    expected_version: Annotated[int, Field(ge=0)] = 0


class GitPushTargetDelete(Input):
    expected_version: Annotated[int, Field(ge=1)]
    confirmation: Annotated[str, Field(min_length=1, max_length=200)]


class GitPushPersonalCredential(Input):
    repository_url: Annotated[str, Field(min_length=1, max_length=2048)]
    username: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)] = 'oauth2'
    token: Annotated[str, Field(min_length=8, max_length=512, repr=False)]


class GitPushPreflight(Input):
    target_id: Annotated[str, StringConstraints(pattern=r'^gpt_[0-9a-f]{32}$')] | None = None
    repository_url: Annotated[str, Field(max_length=2048)] = ''
    branch: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]


class GitPushCreate(GitPushPreflight):
    commit_message: Annotated[str, Field(max_length=500)] = ''
    allow_existing_branch: bool = False
    confirm_branch_name: Annotated[str, Field(max_length=200)] = ''
    preserve_paths: Annotated[list[Annotated[str, Field(min_length=1, max_length=200)]], Field(max_length=50)] | None = None


class MaterialAIGenerate(MaterialAIContext):
    title: str = Field(min_length=1,max_length=200)
    prompt: str = Field(min_length=1,max_length=8000)
    connection_id: str = Field(max_length=80)
    model: str = Field(min_length=1,max_length=200)
    chapter_id: str | None = Field(default=None,max_length=80)
