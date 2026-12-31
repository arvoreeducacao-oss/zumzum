# Instructions for agents

Read `CONTRIBUTING.md` too. Its rules apply here.

## The site and the app are one product

ZumZum has two screens for the same pages: the site (`src/`, Next.js) and the window of the desktop app (`desktop/app/ui`, Slint). They drift apart every time a change lands on one side only.

- If the change shows on a page that exists on both, change both in the same pull request.
- If the two differ, the app follows the site.
- If you cannot change both, say in the pull request what was left out and why.
- The text on screen is the same on both. Before changing a sentence, look for it: `git grep -n "<text>" -- src desktop`.

## Where each page lives

| Page | Site | App |
|---|---|---|
| Sidebar | `src/components/Sidebar.tsx` | `desktop/app/ui/sidebar.slint` |
| Top bar and search | `src/components/SearchBox.tsx` | `desktop/app/ui/topbar.slint` |
| Home and note lists | `src/app/(app)/page.tsx`, `src/components/MeetingList.tsx`, `src/lib/meeting-list-view.ts` | `desktop/app/ui/pages/home.slint`, `desktop/app/src/home.rs` |
| Questions about meetings | `src/components/AskBar.tsx` | `desktop/app/ui/content/kit.slint`, `desktop/app/src/content/answer.rs` |
| Meeting note | `src/components/NoteView.tsx`, `TaskList.tsx`, `ShareDialog.tsx`, `SpeakerDialog.tsx`, `FollowUpDraft.tsx` | `desktop/app/ui/content/note.slint`, `desktop/app/src/content/note.rs` |
| Recording | `src/components/RecordingView.tsx`, `TabAudioDialog.tsx`, `RecorderProvider.tsx` | `desktop/app/ui/content/recording.slint`, `desktop/app/src/content/recording.rs`; `desktop/app/ui/pages/recording.slint` only when the app cannot start |
| My tasks | `src/components/MyTasks.tsx` | `desktop/app/ui/content/tasks.slint` |
| Dictation | `src/app/(app)/ditado/page.tsx` | `desktop/app/ui/content/dictations.slint` |
| Folders and teams | `src/app/(app)/pastas/`, `src/app/(app)/times/` | `desktop/app/ui/content/folders.slint`, `desktop/app/ui/content/team.slint` |
| Note templates | `src/components/TemplatesEditor.tsx`, `TemplatesDialog.tsx`, `TemplatesScreen.tsx`; routes in `src/app/(app)/modelos/` and `src/app/(app)/@modal/` | `desktop/app/ui/content/templates.slint` |
| Settings | `src/components/SettingsDialog.tsx`, `SettingsScreen.tsx`, `SettingsSections.tsx`, `src/lib/settings-items.ts`; routes in `src/app/(app)/configuracoes/` and `src/app/(app)/@modal/` | `desktop/app/ui/pages/settings.slint` and `settings-*.slint` |
| Colors and type | `src/app/globals.css` | `desktop/app/ui/theme.slint` |
| Dates, greeting and week summary | `src/lib/format.ts`, `src/lib/meeting-list-view.ts` | `desktop/app/src/home.rs`, `desktop/app/src/content/text.rs` |

## Only on the site

Installing the extension, recording on the phone, and approving a browser. The app opens the site for these.

## Only in the app

These depend on the system: the menu bar, the detected meeting card, the recording pill, the dictation bar, notifications, the shortcut, updates and the sound of the computer.

## In the pull request

Write one of these lines: `Site and app: both`, `Site and app: only the site, because …` or `Site and app: only the app, because …`. If a screen changes, add a picture of the site and one of the app.
