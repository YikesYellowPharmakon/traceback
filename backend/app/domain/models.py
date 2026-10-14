"""Version 0.4 contracts. Goal, Evidence, agent grants, memory and activity are persisted."""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictBool, StrictInt, StringConstraints, field_validator

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]
Scope = Annotated[list[Text], Field(min_length=1, max_length=20)]


class Contract(BaseModel):
    model_config = ConfigDict(extra="forbid")


class GoalCreate(Contract):
    company: Text
    account_ref: Text
    stop_scope: Scope
    preserve_scope: Scope
    allowed_sources: Annotated[list[Literal["manual_import"]], Field(max_length=1)]


class Goal(GoalCreate):
    id: UUID
    version: Literal[1] = 1
    created_at: datetime


class Evidence(Contract):
    id: UUID
    goal_id: UUID
    source: Literal["eml", "txt"]
    provenance: Literal["synthetic", "user_provided"]
    locator: Text
    content_sha256: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
    observed_at: datetime | None
    time_basis: Literal["unverified_header", "user_confirmed", "unknown"]
    subject_ref: Text | None


class EvidenceDetail(Evidence):
    filename: str
    imported_at: datetime
    raw_size: int
    text: str
    line_count: int
    sender: str | None
    recipient: str | None
    subject: str | None
    warnings: list[str]
    extractor_version: Literal["plain-text-0.1"] = "plain-text-0.1"


class EvidenceImportResult(Contract):
    evidence: EvidenceDetail
    duplicate: bool


class EvidenceExcerpt(Contract):
    evidence_id: UUID
    start_line: int
    end_line: int
    text: str
    locator: str
    content_sha256: str


class Commitment(Contract):
    id: UUID
    goal_id: UUID
    goal_version: Annotated[int, Field(ge=1)]
    evidence_ids: Annotated[list[UUID], Field(min_length=1)]
    scope: list[Text]
    effective_at: datetime | None
    missing_fields: list[Text]
    status: Literal["explicit", "partial", "unclear"]


class Observation(Contract):
    id: UUID
    goal_id: UUID
    evidence_id: UUID
    category: Literal["marketing", "service", "mixed", "unknown"]
    subject_match: Literal["confirmed", "candidate", "unknown"]


class CheckResult(Contract):
    id: UUID
    goal_id: UUID
    goal_version: Annotated[int, Field(ge=1)]
    status: Literal["company_confirmed", "no_conflict_observed", "possible_conflict", "cannot_check"]
    reason: Text
    evidence_ids: list[UUID]
    rule_version: Text
    model_id: Text | None


class Draft(Contract):
    id: UUID
    goal_id: UUID
    version: Annotated[int, Field(ge=1)]
    recipient_url: Text | None
    body: Annotated[str, Field(min_length=1, max_length=20000)]
    evidence_ids: list[UUID]
    status: Literal["draft", "approved", "exported"]
    approved_content_sha256: str | None
    generated_by: Literal["template", "nemotron"] = "template"
    generation_plan_id: UUID | None = None


class OutboundPlan(Contract):
    id: UUID
    goal_id: UUID
    goal_version: Annotated[int, Field(ge=1)]
    purpose: Literal["analyze", "public_company_search", "draft_followup", "select_contact"]
    provider: Literal["nebius", "tavily"]
    payload_sha256: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
    authorization_version: Annotated[int, Field(ge=1)]
    status: Literal["pending", "approved", "revoked", "consumed"]


class Job(Contract):
    id: UUID
    goal_id: UUID
    input_version: Annotated[int, Field(ge=1)]
    idempotency_key: Text
    status: Literal["queued", "running", "succeeded", "failed", "cancelled"]
    attempts: Annotated[int, Field(ge=0)]
    lease_until: datetime | None


class ClipSelection(Contract):
    evidence_id: UUID
    start_line: Annotated[StrictInt, Field(ge=1)]
    end_line: Annotated[StrictInt, Field(ge=1)]


class PlanCreate(Contract):
    purpose: Literal["analyze", "public_company_search"]
    clips: Annotated[list[ClipSelection], Field(max_length=6)] = Field(default_factory=list)
    public_company: Text | None = None


class PlanDecision(Contract):
    payload_sha256: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
    authorization_version: Annotated[StrictInt, Field(ge=1)]


class OutboundDetail(OutboundPlan):
    endpoint: str
    payload_json: str
    clips: list[ClipSelection]
    created_at: datetime
    warning: str
    dispatch_started_at: datetime | None = None
    completed_at: datetime | None = None
    outcome: Literal["not_started", "started", "succeeded", "failed"] = "not_started"
    error_code: str | None = None
    approved_by: Literal["user", "standing_grant"] | None = None
    grant_id: UUID | None = None


class OutboundReceipt(Contract):
    plan: OutboundDetail
    result: dict | None


class CandidateItem(Contract):
    ref: Annotated[str, Field(pattern=r"^clip-[1-6]$")]
    category: Literal["marketing", "service", "mixed", "unknown"]
    commitment: Literal["explicit", "partial", "unclear", "none"]
    quotes: Annotated[list[Annotated[str, Field(min_length=1, max_length=1000)]], Field(max_length=5)]
    stop_scope_indices: Annotated[list[Annotated[StrictInt, Field(ge=0, le=19)]], Field(max_length=20)]
    # Entries this message itself is an instance of; separate from what a promise covers (2026-10-12 eval).
    message_scope_indices: Annotated[list[Annotated[StrictInt, Field(ge=0, le=19)]], Field(max_length=20)] = Field(
        default_factory=list)


class AnalysisCandidates(Contract):
    items: Annotated[list[CandidateItem], Field(min_length=1, max_length=6)]


class CheckCreate(Contract):
    plan_id: UUID
    commitment_ref: Annotated[str, Field(pattern=r"^clip-[1-6]$")]
    observation_ref: Annotated[str, Field(pattern=r"^clip-[1-6]$")]
    same_account_confirmed: StrictBool = False
    chronology_confirmed: StrictBool = False


class CheckedCitation(Contract):
    ref: str
    evidence_id: UUID
    locator: str
    source_text: str
    reviewed_text: str
    quotes: list[str]
    redacted: bool


class AnalysisCheck(Contract):
    commitment_ref: str
    observation_ref: str
    id: UUID
    goal_id: UUID
    goal_version: int
    plan_id: UUID
    status: Literal["possible_conflict", "no_conflict_observed", "cannot_check"]
    reason: str
    candidates: AnalysisCandidates
    citations: list[CheckedCitation]
    same_account_confirmed: bool
    chronology_confirmed: bool
    confirmation_basis: Literal["user", "header_rule"] = "user"
    model_id: str
    rule_version: Literal["comparison-0.1", "comparison-0.2"] = "comparison-0.2"
    created_at: datetime
    warning: str = "Model candidates and user-confirmed assumptions are not a legal determination."


class ContactVerify(Contract):
    search_plan_id: UUID
    url: Annotated[str, Field(min_length=1, max_length=2000)]
    official_domain: Annotated[str, Field(min_length=1, max_length=253)]
    user_confirmed_official: Literal[True]

    @field_validator('user_confirmed_official', mode='before')
    @classmethod
    def explicit_boolean(cls, value):
        if type(value) is not bool:
            raise ValueError('Explicit boolean confirmation required')
        return value


class VerifiedContact(Contract):
    id: UUID
    goal_id: UUID
    search_plan_id: UUID
    url: str
    official_domain: str
    verified_at: datetime
    verification_basis: Literal["user_confirmed_search_result"] = "user_confirmed_search_result"


class DraftCreate(Contract):
    check_id: UUID
    contact_id: UUID | None = None


class DraftDetail(Draft):
    check_id: UUID
    contact_id: UUID | None
    content_sha256: str
    created_at: datetime
    warning: str = "Draft only. Export is not sending; company confirmation is not proof of deletion."


class DraftApproval(Contract):
    version: Annotated[StrictInt, Field(ge=1)]
    content_sha256: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]


class JobCreate(Contract):
    plan_id: UUID


class DispatchJob(Job):
    plan_id: UUID
    created_at: datetime
    error_code: str | None = None


class OutboundAudit(Contract):
    sequence: int
    plan_id: UUID
    goal_id: UUID
    event: Literal["created", "approved", "approved_by_grant", "revoked", "dispatch_started", "dispatch_succeeded",
                   "dispatch_failed"]
    authorization_version: int
    payload_sha256: str
    created_at: datetime
    error_code: str | None


class ProviderCapability(Contract):
    provider: Literal["nebius", "tavily"]
    configured: bool
    preview_available: bool
    dispatch_enabled: bool
    live_validation: Literal["not_recorded"] = "not_recorded"


class RuntimeCapabilities(Contract):
    mode: Literal["local_synthetic", "public_synthetic_preview", "hosted_demo"]
    goal_writes: bool
    evidence_import: bool
    persistent_storage: bool
    cloud_enabled: bool
    providers: list[ProviderCapability]
    warning: str


class ArchiveMember(Contract):
    path: str
    bytes: Annotated[int, Field(ge=0)]
    sha256: Annotated[str, Field(pattern=r'^[a-f0-9]{64}$')]


class CaseArchiveManifest(Contract):
    format: Literal['traceback-case-archive-1'] = 'traceback-case-archive-1'
    goal_id: UUID
    exported_at: datetime
    record_counts: dict[str, Annotated[int, Field(ge=0)]]
    members: list[ArchiveMember]
    encrypted: Literal[False] = False
    snapshot_scope: Literal['selected_goal_only'] = 'selected_goal_only'
    warning: str = 'Includes original content. A snapshot is not deletion, sending, or proof of authenticity.'


# --- Agent contracts (Personal AI plan W1-W3) ---

AgentPurpose = Literal["analyze", "public_company_search", "draft_followup", "select_contact"]


class StandingGrantCreate(Contract):
    purposes: Annotated[list[AgentPurpose], Field(min_length=1, max_length=4)]
    daily_limit: Annotated[StrictInt, Field(ge=1, le=50)] = 12

    @field_validator('purposes')
    @classmethod
    def unique_purposes(cls, value):
        if len(set(value)) != len(value):
            raise ValueError('Duplicate purpose')
        return value


class StandingGrant(StandingGrantCreate):
    id: UUID
    goal_id: UUID
    status: Literal["active", "revoked"]
    created_at: datetime
    revoked_at: datetime | None = None
    used_today: int = 0
    scope_note: str = ("Each call still creates an immutable, hashed and audited plan. Message bodies are sent "
                       "after heuristic redaction; names and other identifiers may remain. Nothing is sent to the company.")


class AgentEvent(Contract):
    id: UUID
    goal_id: UUID
    kind: Literal["message", "commitment", "classified", "finding", "no_conflict", "needs_review",
                  "contact_candidate", "draft_ready", "deadline", "paused", "error", "grant"]
    title: str
    detail: str
    skill: str | None = None
    plan_ids: list[UUID] = Field(default_factory=list)
    evidence_ids: list[UUID] = Field(default_factory=list)
    check_id: UUID | None = None
    draft_id: UUID | None = None
    data: dict = Field(default_factory=dict)
    needs_action: bool = False
    resolved_at: datetime | None = None
    created_at: datetime


class MemoryCreate(Contract):
    kind: Literal["preference", "open_question"]
    text: Text
    goal_id: UUID | None = None
    company: Text | None = None


class MemoryUpdate(Contract):
    text: Text


class MemoryItem(Contract):
    id: UUID
    kind: Literal["preference", "company_fact", "open_question"]
    text: str
    goal_id: UUID | None
    company: str | None
    source: Literal["user", "agent"]
    evidence_ids: list[UUID] = Field(default_factory=list)
    plan_id: UUID | None = None
    data: dict = Field(default_factory=dict)
    created_at: datetime
    updated_at: datetime


class SkillInfo(Contract):
    name: str
    description: str
    provider: Literal["nebius", "tavily", "local"]
    purpose: AgentPurpose | None
    model_role: str


class SimulatorStart(Contract):
    scenario: Literal["stop_marketing"] = "stop_marketing"
    interval_seconds: Annotated[StrictInt, Field(ge=0, le=600)] = 20


class DraftText(Contract):
    """Strict model output for draft_followup; recipients and excerpts are added by application code."""
    subject: Annotated[str, Field(min_length=1, max_length=120)]
    paragraphs: Annotated[list[Annotated[str, Field(min_length=1, max_length=900)]], Field(min_length=1, max_length=5)]


class ContactChoice(Contract):
    """Strict model output for select_contact; a null index means no official page was found."""
    result_index: Annotated[StrictInt, Field(ge=0, le=4)] | None
    official_domain: Annotated[str, Field(max_length=253)] | None
    reason: Annotated[str, Field(min_length=1, max_length=400)]
