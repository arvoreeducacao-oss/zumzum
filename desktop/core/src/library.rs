use crate::api::AveiaClient;
use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use std::time::Duration;

const ASK_TIMEOUT: Duration = Duration::from_secs(120);
const ASK_HISTORY_TURNS: usize = 8;
const ASK_HISTORY_ANSWER_CHARS: usize = 6000;

pub fn ask_history(turns: &[(String, String)]) -> Vec<serde_json::Value> {
    turns[turns.len().saturating_sub(ASK_HISTORY_TURNS)..]
        .iter()
        .map(|(asked, answer)| serde_json::json!({ "question": asked, "answer": answer.chars().take(ASK_HISTORY_ANSWER_CHARS).collect::<String>() }))
        .collect()
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub owner: Option<String>,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub mine: bool,
    #[serde(default)]
    pub done: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskGroup {
    pub meeting_id: String,
    #[serde(default)]
    pub meeting_title: String,
    #[serde(default)]
    pub started_at: String,
    #[serde(default)]
    pub tasks: Vec<Task>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct Tasks {
    #[serde(default)]
    pub groups: Vec<TaskGroup>,
    #[serde(default)]
    pub sealed: Vec<SealedTaskMeeting>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SealedTaskMeeting {
    pub meeting_id: String,
    #[serde(default)]
    pub started_at: String,
    #[serde(default)]
    pub owned: bool,
    #[serde(default)]
    pub done_task_ids: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DictationEntry {
    pub id: String,
    #[serde(default)]
    pub app: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub created_at: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct DictationStats {
    #[serde(default)]
    pub words: i64,
    #[serde(default)]
    pub dictations: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct DictationHistory {
    #[serde(default)]
    pub dictations: Vec<DictationEntry>,
    #[serde(default)]
    pub stats: DictationStats,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgressStep {
    #[serde(default)]
    pub step: String,
    #[serde(default)]
    pub state: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SummaryFailure {
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub detail: String,
    #[serde(default)]
    pub short: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteMeeting {
    pub id: String,
    #[serde(default)]
    pub merged_into: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub summary_error: Option<String>,
    #[serde(default)]
    pub summary_failure: Option<SummaryFailure>,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub audio_sources: Vec<String>,
    #[serde(default)]
    pub visibility: String,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub folder_name: Option<String>,
    #[serde(default)]
    pub on_end_folder_id: Option<String>,
    #[serde(default)]
    pub share_transcript: bool,
    #[serde(default)]
    pub template_id: Option<String>,
    #[serde(default)]
    pub owner: String,
    #[serde(default)]
    pub mine: bool,
    #[serde(default)]
    pub started_at: String,
    #[serde(default)]
    pub ended_at: Option<String>,
    #[serde(default)]
    pub duration_seconds: i64,
    #[serde(default)]
    pub when_label: String,
    #[serde(default)]
    pub started_label: String,
    #[serde(default)]
    pub people_label: String,
    #[serde(default)]
    pub ended_reason: Option<String>,
    #[serde(default)]
    pub summary_progress: Option<Vec<ProgressStep>>,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub sealed: bool,
    #[serde(default)]
    pub resumed_at: Vec<String>,
    #[serde(default)]
    pub can_continue: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Access {
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub can_edit: bool,
    #[serde(default)]
    pub can_share: bool,
    #[serde(default)]
    pub can_read_transcript: bool,
    #[serde(default)]
    pub in_trash: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct SectionItem {
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub mine: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct Section {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub items: Vec<SectionItem>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct ThermometerSignal {
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub text: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct Thermometer {
    #[serde(default)]
    pub level: String,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub signals: Vec<ThermometerSignal>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Generated {
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub sections: Vec<Section>,
    #[serde(default)]
    pub template_name: Option<String>,
    #[serde(default)]
    pub prints: std::collections::HashMap<String, String>,
    #[serde(default)]
    pub thermometer: Option<Thermometer>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteScreenshot {
    pub id: String,
    #[serde(default)]
    pub at: String,
    #[serde(default)]
    pub app: String,
    #[serde(default)]
    pub window: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub initials: String,
    #[serde(default)]
    pub avatar_url: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct TemplateOption {
    pub id: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareFolder {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub color: Option<String>,
    #[serde(default)]
    pub member_count: i64,
    #[serde(default)]
    pub is_public: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NotePage {
    pub meeting: NoteMeeting,
    #[serde(default)]
    pub access: Access,
    #[serde(default)]
    pub my_notes: String,
    #[serde(default)]
    pub generated: Option<Generated>,
    #[serde(default)]
    pub tasks: Vec<Task>,
    #[serde(default)]
    pub audience: Vec<Person>,
    #[serde(default)]
    pub audience_extra: i64,
    #[serde(default)]
    pub templates: Vec<TemplateOption>,
    #[serde(default)]
    pub suggested_template_id: Option<String>,
    #[serde(default)]
    pub folders: Vec<ShareFolder>,
    #[serde(default)]
    pub pending_chunks: i64,
    #[serde(default)]
    pub outside_speakers: i64,
    #[serde(default)]
    pub screenshots: Vec<NoteScreenshot>,
    #[serde(default)]
    pub participants: Vec<NoteParticipant>,
    #[serde(default)]
    pub inactivity_minutes: Option<i64>,
    #[serde(default)]
    pub share_people: Vec<SharedPerson>,
    #[serde(default)]
    pub can_share_with_people: bool,
    #[serde(default)]
    pub can_edit_participants: bool,
    #[serde(default)]
    pub personal_folders: Vec<PreparedFolder>,
    #[serde(default)]
    pub done_task_ids: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedPerson {
    pub email: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default = "removable")]
    pub can_remove: bool,
}

fn removable() -> bool {
    true
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteParticipant {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub initials: String,
    #[serde(default)]
    pub photo_url: Option<String>,
    #[serde(default)]
    pub tone: String,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub recorded: bool,
    #[serde(default)]
    pub spoke: bool,
    #[serde(default)]
    pub added: bool,
    #[serde(default)]
    pub invited: bool,
    #[serde(default)]
    pub received_at: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedEvent {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub starts_at: String,
    #[serde(default)]
    pub join_url: String,
    #[serde(default)]
    pub call_name: String,
    #[serde(default)]
    pub call_address: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct PreparedTeam {
    pub id: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedOnEnd {
    #[serde(default)]
    pub chosen: bool,
    #[serde(default)]
    pub folder_id: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparedFolder {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub meeting_count: i64,
    #[serde(default)]
    pub holds_meeting: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
struct FolderChoices {
    #[serde(default)]
    folders: Vec<PreparedFolder>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
struct CreatedFolder {
    id: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamSummary {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub is_public: bool,
    #[serde(default)]
    pub is_member: bool,
    #[serde(default)]
    pub meeting_count: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamMember {
    pub user_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub email: String,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub initials: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlossaryTerm {
    pub id: String,
    #[serde(default)]
    pub term: String,
    #[serde(default)]
    pub note: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GlossaryLimits {
    #[serde(default)]
    pub term_chars: i64,
    #[serde(default)]
    pub note_chars: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamPage {
    pub team: TeamSummary,
    #[serde(default)]
    pub viewer_id: String,
    #[serde(default)]
    pub viewer_is_admin: bool,
    #[serde(default)]
    pub can_edit_glossary: bool,
    #[serde(default)]
    pub glossary_limits: GlossaryLimits,
    #[serde(default)]
    pub members: Vec<TeamMember>,
    #[serde(default)]
    pub glossary: Vec<GlossaryTerm>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdminTeam {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub is_public: bool,
    #[serde(default)]
    pub member_count: i64,
    #[serde(default)]
    pub meeting_count: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
struct AdminTeams {
    #[serde(default)]
    teams: Vec<AdminTeam>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
struct SavedTerm {
    term: GlossaryTerm,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
struct AddedMember {
    member: TeamMember,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgendaEventPage {
    pub state: String,
    #[serde(default)]
    pub meeting_id: Option<String>,
    #[serde(default)]
    pub event: Option<PreparedEvent>,
    #[serde(default)]
    pub when_label: String,
    #[serde(default)]
    pub participants: Vec<NoteParticipant>,
    #[serde(default)]
    pub teams: Vec<PreparedTeam>,
    #[serde(default)]
    pub on_end: PreparedOnEnd,
    #[serde(default)]
    pub folders: Vec<PreparedFolder>,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub auto_start: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreparationDraft {
    pub title: String,
    pub starts_at: String,
    pub on_end_chosen: bool,
    pub on_end_folder_id: Option<String>,
    pub personal_folder_ids: Vec<String>,
    pub my_notes: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveLine {
    pub key: String,
    #[serde(default)]
    pub at: String,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub speaker: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Live {
    #[serde(default)]
    pub state: String,
    #[serde(default)]
    pub started_at: String,
    #[serde(default)]
    pub now: String,
    #[serde(default)]
    pub transcript_available: bool,
    #[serde(default)]
    pub pending_chunks: i64,
    #[serde(default)]
    pub lines: Vec<LiveLine>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeetingPatch {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub template_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub on_end_folder_id: Option<Option<String>>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Share {
    pub visibility: String,
    pub folder_id: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub emails: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShareAnswer {
    #[serde(default)]
    pub pending_wraps: Option<Vec<crate::sharing::PendingMeeting>>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Speaker {
    pub speaker: String,
    #[serde(default)]
    pub anonymous: bool,
    #[serde(default)]
    pub user_id: Option<String>,
    #[serde(default)]
    pub avatar_url: Option<String>,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub origin: Option<String>,
    #[serde(default)]
    pub confirmed: bool,
    #[serde(default)]
    pub voice: Option<VoiceHint>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct VoiceHint {
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub sample: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct VoiceLine {
    #[serde(default)]
    pub speaker: String,
    #[serde(default)]
    pub text: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct VoiceExcerpt {
    pub key: String,
    #[serde(default)]
    pub at: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub before: Option<VoiceLine>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct VoiceRepeats {
    #[serde(default)]
    pub count: i64,
    #[serde(default)]
    pub speaker: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceInvitee {
    #[serde(default)]
    pub user_id: Option<String>,
    #[serde(default)]
    pub name: String,
    pub email: String,
    #[serde(default)]
    pub avatar_url: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceDetails {
    pub speaker: String,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub line_count: i64,
    #[serde(default)]
    pub first_at: Option<String>,
    #[serde(default)]
    pub last_at: Option<String>,
    #[serde(default)]
    pub first_key: Option<String>,
    #[serde(default)]
    pub excerpts: Vec<VoiceExcerpt>,
    #[serde(default)]
    pub repeats: Option<VoiceRepeats>,
    #[serde(default)]
    pub invitees: Vec<VoiceInvitee>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
struct VoiceEnvelope {
    voice: VoiceDetails,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct Speakers {
    #[serde(default)]
    pub speakers: Vec<Speaker>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonResult {
    #[serde(default)]
    pub user_id: String,
    #[serde(default)]
    pub name: String,
    pub email: String,
    #[serde(default)]
    pub avatar_url: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct People {
    #[serde(default)]
    pub people: Vec<PersonResult>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct UserAlias {
    pub alias: String,
    #[serde(default)]
    pub origin: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct Aliases {
    #[serde(default)]
    pub aliases: Vec<UserAlias>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeakerAssignment {
    pub from: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub user_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub email: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub into: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeakerSaved {
    #[serde(default)]
    pub notes_changed: bool,
    #[serde(default)]
    pub speakers: Vec<Speaker>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct FollowUp {
    #[serde(default)]
    pub subject: String,
    #[serde(default)]
    pub body: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
pub struct TemplateSection {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub instruction: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Template {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub folder_name: Option<String>,
    #[serde(default)]
    pub builtin: bool,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default)]
    pub thermometer: bool,
    #[serde(default)]
    pub sections: Vec<TemplateSection>,
    #[serde(default)]
    pub folder_id: Option<String>,
    #[serde(default)]
    pub context: String,
    #[serde(default)]
    pub title_keywords: Vec<String>,
    #[serde(default)]
    pub meeting_count: i64,
    #[serde(default)]
    pub editable: bool,
    #[serde(default)]
    pub from_granola: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct TemplateFolder {
    pub id: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct Templates {
    #[serde(default)]
    pub templates: Vec<Template>,
    #[serde(default)]
    pub folders: Vec<TemplateFolder>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TemplateDraft {
    pub name: String,
    pub context: String,
    pub sections: Vec<TemplateSection>,
    pub title_keywords: Vec<String>,
    pub folder_id: Option<String>,
    pub thermometer: bool,
}

#[derive(Deserialize)]
struct CreatedTemplate {
    id: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct Recipe {
    pub id: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub prompt: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct Recipes {
    #[serde(default)]
    pub builtin: Vec<Recipe>,
    #[serde(default)]
    pub recipes: Vec<Recipe>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct CreatedRecipe {
    pub recipe: Recipe,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SiteCapture {
    pub meeting_detection_notify: bool,
    pub muted_apps: Vec<String>,
    pub auto_start: bool,
    pub inactivity_stop_minutes: u32,
    pub consent_message: String,
    pub consent_auto_post_meet: bool,
    pub agenda_reminder: bool,
    pub recurring_same_team: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct KnownApp {
    pub id: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
pub struct SettingsTeam {
    pub id: String,
    #[serde(default)]
    pub name: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CalendarState {
    pub available: bool,
    pub google_email: Option<String>,
    pub has_photo: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SiteSettings {
    pub capture: SiteCapture,
    pub consent_message_chars: usize,
    pub known_apps: Vec<KnownApp>,
    pub default_team_id: Option<String>,
    pub teams: Vec<SettingsTeam>,
    pub calendar: CalendarState,
    pub extension_connected: bool,
}

#[derive(Deserialize)]
struct SavedCapture {
    capture: SiteCapture,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantToken {
    pub id: String,
    pub label: String,
    pub created_at: String,
    pub last_used_at: Option<String>,
    pub oauth_client: Option<String>,
    pub end_to_end: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AssistantTokens {
    pub tokens: Vec<AssistantToken>,
    pub endpoint: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CreatedAssistantToken {
    pub token: String,
    pub entry: AssistantToken,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GranolaImport {
    pub granola_email: String,
    pub connected: bool,
    pub state: String,
    pub total: u32,
    pub copied: u32,
    pub error: Option<String>,
    pub finished_at: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GranolaCounts {
    pub meetings: u32,
    pub folders: u32,
    pub templates: u32,
    pub templates_missing_instructions: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GranolaHomeNotice {
    pub kind: String,
    pub title: String,
    pub connected: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiKeyFailure {
    pub code: String,
    pub text: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AiKeyStatus {
    pub available: bool,
    pub state: String,
    pub suffix: Option<String>,
    pub saved_at: Option<String>,
    pub last_used_at: Option<String>,
    pub failed_at: Option<String>,
    pub failure: Option<AiKeyFailure>,
    pub failed_notes: u32,
    pub show_notice: bool,
    pub console_url: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UsageTile {
    pub key: String,
    pub group: String,
    pub label: String,
    pub value: String,
    pub detail: Option<String>,
    pub tip: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UsageColumn {
    pub key: String,
    pub label: String,
    pub tip: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UsageMonthRow {
    pub key: String,
    pub month: String,
    pub current: bool,
    pub notes: String,
    pub transcription: String,
    pub total: String,
    pub meetings: String,
    pub people: String,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct UsageSummary {
    pub warning: Option<String>,
    pub tiles: Vec<UsageTile>,
    pub columns: Vec<UsageColumn>,
    pub rows: Vec<UsageMonthRow>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GranolaStatus {
    pub import: Option<GranolaImport>,
    pub counts: Option<GranolaCounts>,
    pub available: bool,
    pub notice: Option<GranolaHomeNotice>,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GranolaPreviewFolder {
    pub id: String,
    pub title: String,
    pub subfolders: Vec<String>,
    pub count: u32,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GranolaPreviewMeeting {
    pub folder_ids: Vec<String>,
    pub copied: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct GranolaPreview {
    pub email: String,
    pub total: u32,
    pub folders: Vec<GranolaPreviewFolder>,
    pub unfiled: u32,
    pub templates: u32,
    pub meetings: Vec<GranolaPreviewMeeting>,
    pub range: String,
    pub plan_warning: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GranolaSelection {
    pub folder_ids: Vec<String>,
    pub include_unfiled: bool,
    pub include_templates: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GranolaAction {
    Stop,
    Continue,
    Remove,
    DismissNotice,
}

impl GranolaAction {
    fn path(self) -> &'static str {
        match self {
            GranolaAction::Stop => "/api/app/granola/stop",
            GranolaAction::Continue => "/api/app/granola/continue",
            GranolaAction::Remove => "/api/app/granola/remove",
            GranolaAction::DismissNotice => "/api/app/granola/notice",
        }
    }
}

#[derive(Deserialize)]
struct ServerError {
    #[serde(default)]
    error: String,
    #[serde(default)]
    message: Option<String>,
}

#[derive(Debug)]
pub struct ApiError {
    pub status: u16,
    pub code: String,
    pub message: String,
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}", self.message)
    }
}

impl std::error::Error for ApiError {}

fn error_message(status: u16, code: &str) -> String {
    match (status, code) {
        (401, _) => "O servidor não aceitou o token do app. Conecte de novo em Ajustes.".to_string(),
        (404, _) => "Não encontrei esta reunião. Ela pode ter sido apagada ou você não tem mais acesso.".to_string(),
        (403, _) => "Só quem é dono da reunião pode mudar isso.".to_string(),
        (503, "no-key") => "Este ZumZum não tem a chave de IA ligada.".to_string(),
        (status, _) if status >= 500 => "O servidor do ZumZum está com problema agora. Tente de novo em instantes.".to_string(),
        (status, _) => format!("O servidor respondeu {status}."),
    }
}

async fn checked(response: reqwest::Response) -> Result<reqwest::Response> {
    let status = response.status();
    if status.is_success() {
        return Ok(response);
    }
    let code = status.as_u16();
    let body = response.text().await.unwrap_or_default();
    let parsed: Option<ServerError> = serde_json::from_str(&body).ok();
    let error = parsed.as_ref().map(|found| found.error.clone()).unwrap_or_default();
    let message = parsed.and_then(|found| found.message).filter(|text| !text.trim().is_empty()).unwrap_or_else(|| error_message(code, &error));
    Err(ApiError { status: code, code: error, message }.into())
}

pub fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 64 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn checked_id(id: &str) -> Result<&str> {
    if valid_id(id) {
        Ok(id)
    } else {
        Err(anyhow!("id inválido"))
    }
}

fn checked_event(id: &str) -> Result<&str> {
    if crate::api::is_calendar_event_id(id) {
        Ok(id)
    } else {
        Err(anyhow!("evento inválido"))
    }
}

impl AveiaClient {
    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base())
    }

    pub(crate) async fn read<T: serde::de::DeserializeOwned>(&self, path: &str, query: &[(&str, String)]) -> Result<T> {
        let response = self.http().get(self.url(path)).query(query).bearer_auth(self.token()).send().await.context("não consegui falar com o servidor")?;
        checked(response).await?.json::<T>().await.context("resposta inesperada do servidor")
    }

    pub(crate) async fn write<B: Serialize + ?Sized>(&self, method: reqwest::Method, path: &str, body: Option<&B>) -> Result<reqwest::Response> {
        let mut request = self.http().request(method, self.url(path)).bearer_auth(self.token());
        if let Some(body) = body {
            request = request.json(body);
        }
        let response = request.send().await.context("não consegui falar com o servidor")?;
        checked(response).await
    }

    pub async fn tasks(&self) -> Result<Tasks> {
        self.read("/api/app/tasks", &[]).await
    }

    pub async fn dictation_history(&self) -> Result<DictationHistory> {
        self.read("/api/app/dictation/history", &[]).await
    }

    pub async fn set_task_done(&self, meeting: &str, task: &str, done: bool) -> Result<()> {
        let path = format!("/api/app/meetings/{}/tasks/{}", checked_id(meeting)?, checked_id(task)?);
        self.write(reqwest::Method::PUT, &path, Some(&serde_json::json!({ "done": done }))).await?;
        Ok(())
    }

    pub async fn note(&self, meeting: &str) -> Result<NotePage> {
        self.read(&format!("/api/app/meetings/{}/note", checked_id(meeting)?), &[]).await
    }

    pub async fn screenshot(&self, meeting: &str, screenshot: &str) -> Result<Vec<u8>> {
        if screenshot.is_empty() || screenshot.len() > 20 || !screenshot.chars().all(|c| c.is_ascii_digit()) {
            return Err(anyhow!("print inválida"));
        }
        let path = format!("/api/app/meetings/{}/screenshots/{screenshot}", checked_id(meeting)?);
        let response = self.http().get(self.url(&path)).bearer_auth(self.token()).send().await.context("não consegui falar com o servidor")?;
        Ok(checked(response).await?.bytes().await.context("a print não chegou inteira")?.to_vec())
    }

    pub async fn live(&self, meeting: &str, since: Option<&str>) -> Result<Live> {
        let query: Vec<(&str, String)> = since.filter(|text| !text.is_empty()).map(|text| vec![("since", text.to_string())]).unwrap_or_default();
        self.read(&format!("/api/app/meetings/{}/live", checked_id(meeting)?), &query).await
    }

    pub async fn save_my_notes(&self, meeting: &str, my_notes: &str) -> Result<()> {
        let path = format!("/api/app/meetings/{}/notes", checked_id(meeting)?);
        self.write(reqwest::Method::PUT, &path, Some(&serde_json::json!({ "myNotes": my_notes }))).await?;
        Ok(())
    }

    pub async fn patch_meeting(&self, meeting: &str, patch: &MeetingPatch) -> Result<()> {
        self.write(reqwest::Method::PATCH, &format!("/api/app/meetings/{}", checked_id(meeting)?), Some(patch)).await?;
        Ok(())
    }

    pub async fn trash_meeting(&self, meeting: &str) -> Result<()> {
        self.write::<()>(reqwest::Method::DELETE, &format!("/api/app/meetings/{}", checked_id(meeting)?), None).await?;
        Ok(())
    }

    pub async fn restore_meeting(&self, meeting: &str) -> Result<()> {
        self.write(reqwest::Method::POST, &format!("/api/app/meetings/{}/restore", checked_id(meeting)?), Some(&serde_json::json!({}))).await?;
        Ok(())
    }

    pub async fn share(&self, meeting: &str, share: &Share) -> Result<ShareAnswer> {
        let response = self.write(reqwest::Method::PUT, &format!("/api/app/meetings/{}/share", checked_id(meeting)?), Some(share)).await?;
        Ok(response.json::<ShareAnswer>().await.unwrap_or_default())
    }

    pub async fn regenerate(&self, meeting: &str, template_id: Option<&str>) -> Result<()> {
        let body = match template_id.filter(|id| valid_id(id)) {
            Some(id) => serde_json::json!({ "templateId": id }),
            None => serde_json::json!({}),
        };
        self.write(reqwest::Method::POST, &format!("/api/app/meetings/{}/regenerate", checked_id(meeting)?), Some(&body)).await?;
        Ok(())
    }

    pub async fn speakers(&self, meeting: &str) -> Result<Vec<Speaker>> {
        Ok(self.read::<Speakers>(&format!("/api/app/meetings/{}/speakers", checked_id(meeting)?), &[]).await?.speakers)
    }

    pub async fn people(&self, query: &str) -> Result<Vec<PersonResult>> {
        Ok(self.read::<People>("/api/app/people", &[("q", query.trim().to_string())]).await?.people)
    }

    pub async fn add_participant(&self, meeting: &str, email: &str, name: &str) -> Result<()> {
        let path = format!("/api/app/meetings/{}/participants", checked_id(meeting)?);
        self.write(reqwest::Method::POST, &path, Some(&serde_json::json!({ "email": email, "name": name }))).await?;
        Ok(())
    }

    pub async fn remove_participant(&self, meeting: &str, email: &str) -> Result<()> {
        let path = format!("/api/app/meetings/{}/participants", checked_id(meeting)?);
        self.write(reqwest::Method::DELETE, &path, Some(&serde_json::json!({ "email": email }))).await?;
        Ok(())
    }

    pub async fn agenda_event(&self, event: &str) -> Result<AgendaEventPage> {
        self.read(&format!("/api/app/agenda/{}", checked_event(event)?), &[]).await
    }

    pub async fn save_preparation(&self, event: &str, draft: &PreparationDraft) -> Result<()> {
        self.write(reqwest::Method::PUT, &format!("/api/app/agenda/{}/preparation", checked_event(event)?), Some(draft)).await?;
        Ok(())
    }

    pub async fn folder_choices(&self, meeting: &str) -> Result<Vec<PreparedFolder>> {
        Ok(self.read::<FolderChoices>("/api/app/personal-folders", &[("meetingId", checked_id(meeting)?.to_string())]).await?.folders)
    }

    pub async fn create_personal_folder(&self, name: &str, meeting: Option<&str>) -> Result<String> {
        let body = match meeting {
            Some(meeting) => serde_json::json!({ "name": name, "meetingId": checked_id(meeting)? }),
            None => serde_json::json!({ "name": name }),
        };
        let response = self.write(reqwest::Method::POST, "/api/app/personal-folders", Some(&body)).await?;
        Ok(response.json::<CreatedFolder>().await.context("resposta inesperada do servidor")?.id)
    }

    pub async fn rename_personal_folder(&self, folder: &str, name: &str) -> Result<()> {
        self.write(reqwest::Method::PATCH, &format!("/api/app/personal-folders/{}", checked_id(folder)?), Some(&serde_json::json!({ "name": name }))).await?;
        Ok(())
    }

    pub async fn delete_personal_folder(&self, folder: &str) -> Result<()> {
        self.write::<()>(reqwest::Method::DELETE, &format!("/api/app/personal-folders/{}", checked_id(folder)?), None).await?;
        Ok(())
    }

    pub async fn hold_in_personal_folder(&self, folder: &str, meeting: &str, holds: bool) -> Result<()> {
        let folder = checked_id(folder)?;
        let meeting = checked_id(meeting)?;
        if holds {
            self.write(reqwest::Method::POST, &format!("/api/app/personal-folders/{folder}/meetings"), Some(&serde_json::json!({ "meetingId": meeting }))).await?;
        } else {
            self.write::<()>(reqwest::Method::DELETE, &format!("/api/app/personal-folders/{folder}/meetings/{meeting}"), None).await?;
        }
        Ok(())
    }

    pub async fn team_page(&self, team: &str) -> Result<TeamPage> {
        self.read(&format!("/api/app/folders/{}", checked_id(team)?), &[]).await
    }

    pub async fn admin_teams(&self) -> Result<Vec<AdminTeam>> {
        Ok(self.read::<AdminTeams>("/api/app/folders", &[]).await?.teams)
    }

    pub async fn create_team(&self, name: &str, is_public: bool) -> Result<String> {
        let response = self.write(reqwest::Method::POST, "/api/app/folders", Some(&serde_json::json!({ "name": name, "isPublic": is_public }))).await?;
        Ok(response.json::<CreatedFolder>().await.context("resposta inesperada do servidor")?.id)
    }

    pub async fn rename_team(&self, team: &str, name: &str) -> Result<()> {
        self.write(reqwest::Method::PATCH, &format!("/api/app/folders/{}", checked_id(team)?), Some(&serde_json::json!({ "name": name }))).await?;
        Ok(())
    }

    pub async fn set_team_public(&self, team: &str, is_public: bool) -> Result<()> {
        self.write(reqwest::Method::PATCH, &format!("/api/app/folders/{}", checked_id(team)?), Some(&serde_json::json!({ "isPublic": is_public }))).await?;
        Ok(())
    }

    pub async fn archive_team(&self, team: &str) -> Result<()> {
        self.write::<()>(reqwest::Method::DELETE, &format!("/api/app/folders/{}", checked_id(team)?), None).await?;
        Ok(())
    }

    pub async fn add_team_member(&self, team: &str, email: &str) -> Result<TeamMember> {
        let response = self.write(reqwest::Method::POST, &format!("/api/app/folders/{}/members", checked_id(team)?), Some(&serde_json::json!({ "email": email }))).await?;
        Ok(response.json::<AddedMember>().await.context("resposta inesperada do servidor")?.member)
    }

    pub async fn remove_team_member(&self, team: &str, user: &str) -> Result<()> {
        let path = format!("/api/app/folders/{}/members", checked_id(team)?);
        self.write(reqwest::Method::DELETE, &path, Some(&serde_json::json!({ "userId": checked_id(user)? }))).await?;
        Ok(())
    }

    pub async fn add_glossary_term(&self, team: &str, term: &str, note: &str) -> Result<GlossaryTerm> {
        let path = format!("/api/app/folders/{}/glossary", checked_id(team)?);
        let response = self.write(reqwest::Method::POST, &path, Some(&serde_json::json!({ "term": term, "note": note }))).await?;
        Ok(response.json::<SavedTerm>().await.context("resposta inesperada do servidor")?.term)
    }

    pub async fn remove_glossary_term(&self, team: &str, term: &str) -> Result<()> {
        self.write::<()>(reqwest::Method::DELETE, &format!("/api/app/folders/{}/glossary/{}", checked_id(team)?, checked_id(term)?), None).await?;
        Ok(())
    }

    pub async fn site_settings(&self) -> Result<SiteSettings> {
        self.read("/api/app/settings", &[]).await
    }

    pub async fn save_capture(&self, patch: &serde_json::Value) -> Result<SiteCapture> {
        let response = self.write(reqwest::Method::POST, crate::detect::preferences::PREFERENCES_PATH, Some(patch)).await?;
        Ok(response.json::<SavedCapture>().await.context("resposta inesperada do servidor")?.capture)
    }

    pub async fn set_default_team(&self, team: Option<&str>) -> Result<()> {
        let team = team.map(checked_id).transpose()?;
        self.write(reqwest::Method::PUT, "/api/app/default-team", Some(&serde_json::json!({ "defaultFolderId": team }))).await?;
        Ok(())
    }

    pub async fn disconnect_calendar(&self) -> Result<()> {
        self.write::<()>(reqwest::Method::DELETE, "/api/app/calendar", None).await?;
        Ok(())
    }

    pub async fn assistant_tokens(&self) -> Result<AssistantTokens> {
        self.read("/api/app/assistant-tokens", &[]).await
    }

    pub async fn create_assistant_token(&self, label: &str) -> Result<CreatedAssistantToken> {
        let response = self.write(reqwest::Method::POST, "/api/app/assistant-tokens", Some(&serde_json::json!({ "label": label }))).await?;
        response.json().await.context("resposta inesperada do servidor")
    }

    pub async fn revoke_assistant_token(&self, token: &str) -> Result<()> {
        let path = format!("/api/app/assistant-tokens/{}", checked_id(token)?);
        self.write::<()>(reqwest::Method::DELETE, &path, None).await?;
        Ok(())
    }

    pub async fn ai_key(&self) -> Result<AiKeyStatus> {
        self.read("/api/app/ai-key", &[]).await
    }

    pub async fn save_ai_key(&self, key: &str) -> Result<AiKeyStatus> {
        let response = self.write(reqwest::Method::PUT, "/api/app/ai-key", Some(&serde_json::json!({ "key": key }))).await?;
        response.json().await.context("resposta inesperada do servidor")
    }

    pub async fn remove_ai_key(&self) -> Result<AiKeyStatus> {
        let response = self.write::<()>(reqwest::Method::DELETE, "/api/app/ai-key", None).await?;
        response.json().await.context("resposta inesperada do servidor")
    }

    pub async fn dismiss_ai_key_notice(&self) -> Result<()> {
        self.write::<()>(reqwest::Method::DELETE, "/api/app/ai-key/notice", None).await?;
        Ok(())
    }

    pub async fn usage(&self) -> Result<UsageSummary> {
        self.read("/api/app/usage", &[]).await
    }

    pub async fn granola_status(&self) -> Result<GranolaStatus> {
        self.read("/api/app/granola", &[]).await
    }

    pub async fn granola_preview(&self) -> Result<GranolaPreview> {
        self.read("/api/app/granola/preview", &[]).await
    }

    pub async fn start_granola_copy(&self, selection: &GranolaSelection) -> Result<()> {
        self.write(reqwest::Method::POST, "/api/app/granola/copy", Some(selection)).await?;
        Ok(())
    }

    pub async fn granola_action(&self, action: GranolaAction) -> Result<()> {
        self.write::<()>(reqwest::Method::POST, action.path(), None).await?;
        Ok(())
    }

    pub async fn aliases(&self) -> Result<Vec<UserAlias>> {
        Ok(self.read::<Aliases>("/api/app/aliases", &[]).await?.aliases)
    }

    pub async fn save_aliases(&self, aliases: &[String]) -> Result<Vec<UserAlias>> {
        let response = self.write(reqwest::Method::PUT, "/api/app/aliases", Some(&serde_json::json!({ "aliases": aliases }))).await?;
        Ok(response.json::<Aliases>().await.context("resposta inesperada do servidor")?.aliases)
    }

    pub async fn assign_speaker(&self, meeting: &str, assignment: &SpeakerAssignment) -> Result<SpeakerSaved> {
        let response = self.write(reqwest::Method::PUT, &format!("/api/app/meetings/{}/speakers", checked_id(meeting)?), Some(assignment)).await?;
        response.json::<SpeakerSaved>().await.context("resposta inesperada do servidor")
    }

    pub async fn voice(&self, meeting: &str, speaker: &str) -> Result<VoiceDetails> {
        Ok(self.read::<VoiceEnvelope>(&format!("/api/app/meetings/{}/speakers/voice", checked_id(meeting)?), &[("speaker", speaker.to_string())]).await?.voice)
    }

    pub async fn drop_repeated_lines(&self, meeting: &str, speaker: &str) -> Result<SpeakerSaved> {
        let path = format!("/api/app/meetings/{}/speakers/voice", checked_id(meeting)?);
        let response = self.http().delete(self.url(&path)).query(&[("speaker", speaker)]).bearer_auth(self.token()).send().await.context("não consegui falar com o servidor")?;
        checked(response).await?.json::<SpeakerSaved>().await.context("resposta inesperada do servidor")
    }

    pub async fn follow_up(&self, meeting: &str) -> Result<FollowUp> {
        let response = self.write(reqwest::Method::POST, &format!("/api/app/meetings/{}/follow-up", checked_id(meeting)?), Some(&serde_json::json!({}))).await?;
        response.json::<FollowUp>().await.context("resposta inesperada do servidor")
    }

    pub async fn templates(&self) -> Result<Templates> {
        self.read("/api/app/templates", &[]).await
    }

    pub async fn create_template(&self, draft: &TemplateDraft) -> Result<String> {
        let response = self.write(reqwest::Method::POST, "/api/app/templates", Some(draft)).await?;
        Ok(response.json::<CreatedTemplate>().await.context("resposta inesperada do servidor")?.id)
    }

    pub async fn update_template(&self, template: &str, draft: &TemplateDraft) -> Result<()> {
        self.write(reqwest::Method::PUT, &format!("/api/app/templates/{}", checked_id(template)?), Some(draft)).await?;
        Ok(())
    }

    pub async fn delete_template(&self, template: &str) -> Result<()> {
        self.write::<()>(reqwest::Method::DELETE, &format!("/api/app/templates/{}", checked_id(template)?), None).await?;
        Ok(())
    }

    pub async fn recipes(&self) -> Result<Recipes> {
        self.read("/api/app/recipes", &[]).await
    }

    pub async fn add_recipe(&self, title: &str, prompt: &str) -> Result<Recipe> {
        let response = self.write(reqwest::Method::POST, "/api/app/recipes", Some(&serde_json::json!({ "title": title, "prompt": prompt }))).await?;
        Ok(response.json::<CreatedRecipe>().await.context("resposta inesperada do servidor")?.recipe)
    }

    pub async fn forget_recipe(&self, recipe: &str) -> Result<()> {
        self.write::<()>(reqwest::Method::DELETE, &format!("/api/app/recipes/{}", checked_id(recipe)?), None).await?;
        Ok(())
    }

    pub async fn ask_meeting(&self, meeting: &str, question: &str, history: &[(String, String)], mut on_piece: impl FnMut(&str)) -> Result<String> {
        let path = format!("/api/app/meetings/{}/ask", checked_id(meeting)?);
        let history = ask_history(history);
        let response = self
            .http()
            .post(self.url(&path))
            .bearer_auth(self.token())
            .timeout(ASK_TIMEOUT)
            .json(&serde_json::json!({ "question": question.trim(), "history": history }))
            .send()
            .await
            .context("não consegui falar com o servidor")?;
        let mut response = checked(response).await?;
        let mut answer = String::new();
        let mut pending: Vec<u8> = Vec::new();
        while let Some(chunk) = response.chunk().await.context("a resposta parou no meio")? {
            pending.extend_from_slice(&chunk);
            let valid = match std::str::from_utf8(&pending) {
                Ok(text) => text.len(),
                Err(error) => error.valid_up_to(),
            };
            if valid > 0 {
                let piece = String::from_utf8_lossy(&pending[..valid]).into_owned();
                pending.drain(..valid);
                answer.push_str(&piece);
                on_piece(&piece);
            }
        }
        if !pending.is_empty() {
            let piece = String::from_utf8_lossy(&pending).into_owned();
            answer.push_str(&piece);
            on_piece(&piece);
        }
        Ok(answer)
    }
}

pub fn meeting_id_from_url(url: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    let mut segments = parsed.path_segments()?;
    while let Some(segment) = segments.next() {
        if segment == "n" {
            return segments.next().filter(|id| valid_id(id)).map(str::to_string);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_site_settings_are_read_from_the_server_contract() {
        let raw = r#"{"capture":{"meetingDetectionNotify":true,"mutedApps":["slack"],"autoStart":false,"inactivityStopMinutes":30,"inactivityWarningSeconds":60,"consentMessage":"Oi!","consentAutoPostMeet":true,"agendaReminder":false,"recurringSameTeam":true},"consentMessageChars":500,"knownApps":[{"id":"helium","name":"Helium"}],"defaultTeamId":null,"teams":[{"id":"t1","name":"Produto"}],"calendar":{"available":true,"googleEmail":"lia@exemplo.com","hasPhoto":false},"extensionConnected":true}"#;
        let settings: SiteSettings = serde_json::from_str(raw).unwrap();
        assert_eq!(settings.capture.muted_apps, vec!["slack".to_string()]);
        assert_eq!(settings.capture.inactivity_stop_minutes, 30);
        assert!(settings.capture.consent_auto_post_meet && settings.capture.recurring_same_team && !settings.capture.agenda_reminder);
        assert_eq!(settings.consent_message_chars, 500);
        assert_eq!(settings.known_apps, vec![KnownApp { id: "helium".into(), name: "Helium".into() }]);
        assert_eq!(settings.default_team_id, None);
        assert_eq!(settings.teams[0].name, "Produto");
        assert_eq!(settings.calendar, CalendarState { available: true, google_email: Some("lia@exemplo.com".into()), has_photo: false });
        assert!(settings.extension_connected);
    }

    #[test]
    fn the_assistant_and_granola_answers_are_read_from_the_server_contract() {
        let tokens: AssistantTokens = serde_json::from_str(r#"{"tokens":[{"id":"d1","label":"Claude","createdAt":"2026-11-12T10:00:00.000Z","lastUsedAt":null,"oauthClient":"claude"}],"endpoint":"https://aveia.exemplo.com/api/mcp"}"#).unwrap();
        assert_eq!(tokens.endpoint, "https://aveia.exemplo.com/api/mcp");
        assert_eq!(tokens.tokens[0].oauth_client.as_deref(), Some("claude"));
        assert_eq!(tokens.tokens[0].last_used_at, None);
        let status: GranolaStatus = serde_json::from_str(r#"{"import":{"granolaEmail":"lia@granola.exemplo.com","connected":true,"state":"stopped","folderIds":["f1"],"includeUnfiled":false,"includeTemplates":true,"total":268,"copied":112,"error":"paused","finishedAt":null},"counts":null,"available":true,"notice":{"kind":"stopped","title":"A cópia do Granola parou em 112 de 268 reuniões","connected":true}}"#).unwrap();
        let import = status.import.unwrap();
        assert_eq!((import.state.as_str(), import.copied, import.total), ("stopped", 112, 268));
        assert_eq!(import.error.as_deref(), Some("paused"));
        assert_eq!(status.notice.unwrap().kind, "stopped");
        let preview: GranolaPreview = serde_json::from_str(r#"{"email":"lia@granola.exemplo.com","freePlan":false,"transcripts":true,"total":3,"oldest":"2023-03-01","newest":"2026-10-01","folders":[{"id":"f1","title":"Ciclo 2026","subfolders":["Discovery"],"count":2}],"unfiled":1,"templates":6,"meetings":[{"folderIds":["f1"],"copied":false},{"folderIds":[],"copied":true}],"range":"de mar/2023 a out/2026","planWarning":null}"#).unwrap();
        assert_eq!(preview.folders[0].subfolders, vec!["Discovery".to_string()]);
        assert!(preview.meetings[1].copied);
        assert_eq!(preview.range, "de mar/2023 a out/2026");
        let body = serde_json::to_value(GranolaSelection { folder_ids: vec!["f1".into()], include_unfiled: true, include_templates: false }).unwrap();
        assert_eq!(body, serde_json::json!({ "folderIds": ["f1"], "includeUnfiled": true, "includeTemplates": false }));
    }

    #[test]
    fn the_question_carries_only_the_last_eight_answers_cut_to_size() {
        let turns: Vec<(String, String)> = (0..12).map(|index| (format!("pergunta {index}"), "a".repeat(ASK_HISTORY_ANSWER_CHARS + 50))).collect();
        let history = ask_history(&turns);
        assert_eq!(history.len(), ASK_HISTORY_TURNS);
        assert_eq!(history[0]["question"], "pergunta 4");
        assert_eq!(history[7]["answer"].as_str().unwrap().chars().count(), ASK_HISTORY_ANSWER_CHARS);
    }

    #[test]
    fn sharing_leaves_the_transcript_choice_to_the_server() {
        let body = serde_json::to_value(Share { visibility: "folder".into(), folder_id: Some("f1".into()), emails: Vec::new() }).unwrap();
        assert_eq!(body, serde_json::json!({ "visibility": "folder", "folderId": "f1" }));
    }

    #[test]
    fn sharing_with_people_sends_their_emails() {
        let body = serde_json::to_value(Share { visibility: "people".into(), folder_id: None, emails: vec!["rui@exemplo.com".into()] }).unwrap();
        assert_eq!(body, serde_json::json!({ "visibility": "people", "folderId": null, "emails": ["rui@exemplo.com"] }));
    }

    #[test]
    fn a_note_reads_who_it_is_shared_with() {
        let note: NotePage = serde_json::from_str(r#"{"meeting":{"id":"m1","visibility":"people"},"sharePeople":[{"email":"rui@exemplo.com","name":"Rui Prado","avatarUrl":null},{"email":"ana@exemplo.com"}],"canShareWithPeople":true}"#).unwrap();
        assert!(note.can_share_with_people);
        assert_eq!(note.share_people[0].name, "Rui Prado");
        assert_eq!(note.share_people[1].name, "");
        let older: NotePage = serde_json::from_str(r#"{"meeting":{"id":"m1"}}"#).unwrap();
        assert!(!older.can_share_with_people);
        assert!(older.share_people.is_empty());
        assert!(note.share_people.iter().all(|person| person.can_remove));
        assert!(!note.access.can_share);
        let recorded: NotePage = serde_json::from_str(r#"{"meeting":{"id":"m1","visibility":"people"},"access":{"role":"people","canShare":true},"sharePeople":[{"email":"rui@exemplo.com","canRemove":false}],"canShareWithPeople":true}"#).unwrap();
        assert!(recorded.access.can_share);
        assert!(!recorded.share_people[0].can_remove);
    }

    #[test]
    fn a_note_reads_the_personal_folders_that_hold_it() {
        let note: NotePage = serde_json::from_str(r#"{"meeting":{"id":"m1"},"personalFolders":[{"id":"p1","name":"Ciclo 2026","meetingCount":4,"holdsMeeting":true},{"id":"p2","name":"1:1s","meetingCount":0,"holdsMeeting":false}]}"#).unwrap();
        assert_eq!(note.personal_folders.len(), 2);
        assert!(note.personal_folders[0].holds_meeting);
        assert_eq!(note.personal_folders[0].meeting_count, 4);
        let older: NotePage = serde_json::from_str(r#"{"meeting":{"id":"m1"}}"#).unwrap();
        assert!(older.personal_folders.is_empty());
    }

    #[test]
    fn a_team_page_reads_who_is_in_it_and_its_glossary() {
        let raw = r#"{"team":{"id":"t1","name":"Comercial","isPublic":false,"isMember":true,"meetingCount":12},"viewerId":"u1","viewerIsAdmin":false,"canEditGlossary":true,"glossaryLimits":{"termChars":60,"noteChars":200},"members":[{"userId":"u1","name":"Lia Moreira","email":"lia@exemplo.com","avatarUrl":null,"initials":"LM"}],"glossary":[{"id":"g1","term":"BNCC","note":"Base Nacional Comum Curricular"}]}"#;
        let page: TeamPage = serde_json::from_str(raw).unwrap();
        assert_eq!(page.team.meeting_count, 12);
        assert!(page.team.is_member);
        assert_eq!(page.viewer_id, "u1");
        assert_eq!(page.members[0].initials, "LM");
        assert_eq!(page.glossary[0].note, "Base Nacional Comum Curricular");
        assert_eq!(page.glossary_limits.term_chars, 60);
        let teams: AdminTeams = serde_json::from_str(r#"{"teams":[{"id":"t1","name":"Comercial","isPublic":true,"memberCount":3,"meetingCount":0}]}"#).unwrap();
        assert_eq!(teams.teams[0].member_count, 3);
        assert!(teams.teams[0].is_public);
    }

    #[test]
    fn a_directory_person_comes_without_an_account() {
        let people: People = serde_json::from_str(r#"{"people":[{"userId":"","name":"Ana Lima","email":"ana@exemplo.com","avatarUrl":"https://a/ana.png"},{"name":"Rui","email":"rui@exemplo.com"}]}"#).unwrap();
        assert_eq!(people.people[0].avatar_url.as_deref(), Some("https://a/ana.png"));
        assert_eq!(people.people[1].user_id, "");
    }

    #[test]
    fn a_note_reads_who_took_part_and_the_silence_minutes() {
        let note: NotePage = serde_json::from_str(r#"{"meeting":{"id":"m1","startedLabel":"Hoje, 14:00"},"participants":[{"name":"Lia Moreira","initials":"LM","photoUrl":null,"tone":"me","email":"lia@exemplo.com","recorded":true,"spoke":false}],"inactivityMinutes":15}"#).unwrap();
        assert_eq!(note.meeting.started_label, "Hoje, 14:00");
        assert_eq!(note.participants[0].email.as_deref(), Some("lia@exemplo.com"));
        assert!(note.participants[0].recorded);
        assert_eq!(note.inactivity_minutes, Some(15));
    }

    #[test]
    fn a_note_page_is_read() {
        let raw = r#"{"meeting":{"id":"m1","title":"Daily","state":"ready","summaryError":null,"summaryFailure":null,"source":"app","audioSources":["mic"],"visibility":"private","folderId":null,"folderName":null,"onEndFolderId":null,"shareTranscript":true,"templateId":"t1","owner":"Lia","mine":true,"startedAt":"2026-10-22T12:00:00.000Z","endedAt":null,"durationSeconds":60,"whenLabel":"Hoje, 09:00 · 1 min","peopleLabel":"Lia e Rui","url":"https://a/n/m1"},"access":{"role":"owner","canEdit":true,"canReadTranscript":true,"inTrash":false},"myNotes":"oi","generated":{"summary":"Curto.","sections":[{"title":"Decisões","items":[{"text":"**Lia** segue","mine":true}]}],"templateName":"Geral"},"tasks":[{"id":"k1","text":"Mandar","owner":"Lia","kind":"explicit","mine":true,"done":false}],"audience":[{"name":"Lia","initials":"L","avatarUrl":null}],"audienceExtra":0,"templates":[{"id":"t1","name":"Geral"}],"suggestedTemplateId":"t1","folders":[],"pendingChunks":0}"#;
        let page: NotePage = serde_json::from_str(raw).unwrap();
        assert_eq!(page.generated.unwrap().sections[0].items[0].text, "**Lia** segue");
        assert_eq!(page.tasks[0].kind, "explicit");
        assert!(page.access.can_edit);
    }

    #[test]
    fn tasks_live_and_templates_are_read() {
        let tasks: Tasks = serde_json::from_str(r#"{"groups":[{"meetingId":"m1","meetingTitle":"Daily","startedAt":"2026-10-22T12:00:00.000Z","tasks":[{"id":"k1","text":"x","owner":null,"kind":"inferred","done":true}]}]}"#).unwrap();
        assert!(tasks.groups[0].tasks[0].done);
        let live: Live = serde_json::from_str(r#"{"state":"recording","startedAt":"x","now":"y","transcriptAvailable":true,"pendingChunks":0,"lines":[{"key":"a","at":"2026","source":"mic","speaker":"Você","text":"oi","updatedAt":"2026"}]}"#).unwrap();
        assert_eq!(live.lines[0].speaker, "Você");
        let templates: Templates = serde_json::from_str(r#"{"templates":[{"id":"t1","name":"Geral","folderName":null,"builtin":true,"isDefault":true,"sections":[{"title":"Resumo","instruction":"curto"}]}]}"#).unwrap();
        assert!(templates.templates[0].is_default);
    }

    #[test]
    fn a_template_is_read_with_its_editor_fields_and_the_teams() {
        let raw = r#"{"templates":[{"id":"t2","name":"Checkpoint","folderId":"f1","folderName":"Produto","builtin":false,"isDefault":false,"thermometer":true,"sections":[],"context":"Quinzenal.","titleKeywords":["checkpoint"],"meetingCount":6,"editable":true,"fromGranola":true}],"folders":[{"id":"f1","name":"Produto"}]}"#;
        let templates: Templates = serde_json::from_str(raw).unwrap();
        let template = &templates.templates[0];
        assert_eq!(template.folder_id.as_deref(), Some("f1"));
        assert_eq!(template.title_keywords, vec!["checkpoint".to_string()]);
        assert_eq!(template.meeting_count, 6);
        assert!(template.editable && template.from_granola && template.thermometer);
        assert_eq!(templates.folders, vec![TemplateFolder { id: "f1".into(), name: "Produto".into() }]);
    }

    #[test]
    fn a_template_draft_is_sent_in_the_shape_the_server_reads() {
        let draft = TemplateDraft {
            name: "Retro".into(),
            context: "".into(),
            sections: vec![TemplateSection { title: "O que foi bem".into(), instruction: "".into() }],
            title_keywords: vec!["retro".into()],
            folder_id: None,
            thermometer: true,
        };
        assert_eq!(
            serde_json::to_value(&draft).unwrap(),
            serde_json::json!({ "name": "Retro", "context": "", "sections": [{ "title": "O que foi bem", "instruction": "" }], "titleKeywords": ["retro"], "folderId": null, "thermometer": true })
        );
    }

    #[test]
    fn the_meeting_id_comes_out_of_the_note_link() {
        assert_eq!(meeting_id_from_url("https://aveia.exemplo.com/n/abc123"), Some("abc123".to_string()));
        assert_eq!(meeting_id_from_url("https://aveia.exemplo.com/pastas/x"), None);
        assert_eq!(meeting_id_from_url("lixo"), None);
    }

    #[test]
    fn speakers_and_people_are_read_and_the_choice_is_sent() {
        let speakers: Speakers = serde_json::from_str(r#"{"speakers":[{"speaker":"Pessoa 1","anonymous":true,"userId":null,"avatarUrl":null,"email":null,"origin":null,"confirmed":false},{"speaker":"Caio Tavares","anonymous":false,"userId":"u1","avatarUrl":null,"email":"caio@exemplo.com","origin":"manual","confirmed":true}]}"#).unwrap();
        assert!(speakers.speakers[0].anonymous);
        assert_eq!(speakers.speakers[1].email.as_deref(), Some("caio@exemplo.com"));
        let people: People = serde_json::from_str(r#"{"people":[{"userId":"u1","name":"Caio Tavares","email":"caio@exemplo.com","avatarUrl":null}]}"#).unwrap();
        assert_eq!(people.people[0].user_id, "u1");
        let chosen = SpeakerAssignment { from: "Pessoa 1".into(), user_id: Some("u1".into()), ..SpeakerAssignment::default() };
        assert_eq!(serde_json::to_value(&chosen).unwrap(), serde_json::json!({ "from": "Pessoa 1", "userId": "u1" }));
        let outside = SpeakerAssignment { from: "Pessoa 2".into(), name: Some("Rui Prado".into()), email: Some("rui@fora.test".into()), ..SpeakerAssignment::default() };
        assert_eq!(serde_json::to_value(&outside).unwrap(), serde_json::json!({ "from": "Pessoa 2", "name": "Rui Prado", "email": "rui@fora.test" }));
        let merged = SpeakerAssignment { from: "Pessoa 3".into(), into: Some("Caio Tavares".into()), ..SpeakerAssignment::default() };
        assert_eq!(serde_json::to_value(&merged).unwrap(), serde_json::json!({ "from": "Pessoa 3", "into": "Caio Tavares" }));
        let saved: SpeakerSaved = serde_json::from_str(r#"{"renamed":1,"notesChanged":true,"speakers":[]}"#).unwrap();
        assert!(saved.notes_changed);
    }

    #[test]
    fn the_voice_of_an_unnamed_speaker_is_read_with_its_lines_and_repeats() {
        let speakers: Speakers = serde_json::from_str(r#"{"speakers":[{"speaker":"Pessoa 2","anonymous":true,"origin":null,"confirmed":false,"voice":{"source":"mic","sample":"eu levo as cadeiras"}},{"speaker":"Lia Moreira","anonymous":false,"origin":"recorder","confirmed":false,"voice":null}]}"#).unwrap();
        assert_eq!(speakers.speakers[0].voice, Some(VoiceHint { source: "mic".into(), sample: Some("eu levo as cadeiras".into()) }));
        assert_eq!(speakers.speakers[1].voice, None);
        let envelope: VoiceEnvelope = serde_json::from_str(
            r#"{"voice":{"speaker":"Pessoa 2","source":"mic","lineCount":2,"firstAt":"2026-11-20T14:00:09.000Z","lastAt":"2026-11-20T14:00:20.000Z","firstKey":"m1","excerpts":[{"key":"m2","at":"2026-11-20T14:00:20.000Z","text":"eu levo as cadeiras","before":{"speaker":"Pessoa 1","text":"a planilha fica pronta na quinta"}}],"repeats":{"count":1,"speaker":"Pessoa 1"},"invitees":[{"userId":null,"name":"Bruna Reis","email":"bruna@exemplo.com","avatarUrl":null}]}}"#,
        )
        .unwrap();
        let voice = envelope.voice;
        assert_eq!(voice.line_count, 2);
        assert_eq!(voice.first_key.as_deref(), Some("m1"));
        assert_eq!(voice.excerpts[0].before, Some(VoiceLine { speaker: "Pessoa 1".into(), text: "a planilha fica pronta na quinta".into() }));
        assert_eq!(voice.repeats, Some(VoiceRepeats { count: 1, speaker: "Pessoa 1".into() }));
        assert_eq!(voice.invitees[0].user_id, None);
        let empty: VoiceEnvelope = serde_json::from_str(r#"{"voice":{"speaker":"Pessoa 3","source":null,"lineCount":0,"firstAt":null,"lastAt":null,"firstKey":null,"excerpts":[],"repeats":null,"invitees":[]}}"#).unwrap();
        assert_eq!(empty.voice.source, None);
        let dropped: SpeakerSaved = serde_json::from_str(r#"{"removed":1,"notesChanged":false,"speakers":[]}"#).unwrap();
        assert!(!dropped.notes_changed);
    }

    #[test]
    fn aliases_are_read_with_their_origin() {
        let aliases: Aliases = serde_json::from_str(r#"{"aliases":[{"alias":"Juca","origin":"learned"},{"alias":"Jotta","origin":"slack"}],"limits":{"chars":40,"perUser":12}}"#).unwrap();
        assert_eq!(aliases.aliases[0], UserAlias { alias: "Juca".into(), origin: "learned".into() });
        assert_eq!(aliases.aliases[1].origin, "slack");
    }

    #[test]
    fn the_page_before_the_meeting_is_read_and_the_preparation_is_sent() {
        let ready: AgendaEventPage = serde_json::from_str(
            r#"{"state":"ready","event":{"id":"evt42","title":"Retro","startsAt":"2026-12-01T18:00:00.000Z","joinUrl":"https://meet.google.com/abc-defg-hij","joinKind":"meet","callName":"Google Meet","callAddress":"meet.google.com/abc-defg-hij"},"whenLabel":"Amanhã, 15:00","participants":[{"name":"Lia Moreira","initials":"LM","photoUrl":null,"tone":"me","email":"lia@exemplo.com","recorded":false,"spoke":false,"added":false}],"teams":[{"id":"t1","name":"Produto"}],"onEnd":{"chosen":true,"folderId":"t1"},"folders":[{"id":"f1","name":"1:1s","meetingCount":3,"holdsMeeting":true}],"notes":"perguntar do piloto","autoStart":true}"#,
        )
        .unwrap();
        assert_eq!(ready.event.as_ref().map(|event| event.call_name.as_str()), Some("Google Meet"));
        assert_eq!(ready.on_end, PreparedOnEnd { chosen: true, folder_id: "t1".into() });
        assert!(ready.folders[0].holds_meeting && ready.auto_start);
        let recorded: AgendaEventPage = serde_json::from_str(r#"{"state":"recorded","meetingId":"m1"}"#).unwrap();
        assert_eq!(recorded.meeting_id.as_deref(), Some("m1"));
        let draft = PreparationDraft { title: "Retro".into(), starts_at: "2026-12-01T18:00:00.000Z".into(), on_end_chosen: false, on_end_folder_id: None, personal_folder_ids: vec![], my_notes: "oi".into() };
        assert_eq!(
            serde_json::to_value(&draft).unwrap(),
            serde_json::json!({ "title": "Retro", "startsAt": "2026-12-01T18:00:00.000Z", "onEndChosen": false, "onEndFolderId": null, "personalFolderIds": [], "myNotes": "oi" })
        );
        assert!(checked_event("evt/../42").is_err());
    }

    #[test]
    fn who_was_added_by_hand_is_marked() {
        let note: NotePage = serde_json::from_str(r#"{"meeting":{"id":"m1"},"participants":[{"name":"Bruna Reis","initials":"BR","email":"bruna@exemplo.com","added":true}],"canEditParticipants":true}"#).unwrap();
        assert!(note.participants[0].added && note.can_edit_participants);
    }

    #[test]
    fn a_server_error_message_reaches_the_screen() {
        assert_eq!(error_message(503, "no-key"), "Este ZumZum não tem a chave de IA ligada.");
        assert!(error_message(500, "").contains("problema"));
    }
}
