# Roadmap

Features planned after the MVP. This page merges the future-feature lists from the planning
documents in `ignore/` and the out-of-scope list in
[`.kiro/specs/pinpoint-mvp/requirements.md`](../.kiro/specs/pinpoint-mvp/requirements.md).
Items the MVP already ships are left out: the embeddable widget (`/widget.js`), copy-paste
Invite links, manual Categories, Status changes, polling every 30 seconds, and the Full width,
Desktop, Tablet and Mobile viewport presets in the Review_Workspace.

The list is not in priority order within each section.

## Browser extension

The next major integration. It lets reviewers annotate sites that have not installed the widget.
The detailed plan is Phase 6 of `ignore/Pinpoint-Merged-MVP-Plan.md`.

- Chrome and Edge extension (Manifest V3) whose content script reuses `packages/annotation`,
  the shared Anchor format and the shared URL normalizer.
- Sign-in through the service worker with short-lived tokens and refresh.
- Popup with sign-in status, Project picker and Review_Mode toggle.
- Side panel for the thread list and Replies (confirm Edge support first).
- `activeTab` plus optional host permissions per Project domain, not `<all_urls>`.
- Detect the widget on a page so only one integration runs.
- Clear message on restricted pages (`chrome://`, the Web Store, PDFs).
- Distribution: unpacked for development, an unlisted Web Store listing for testers, then public.
- Firefox and Safari versions.

## Review and annotation

- Screenshot captured when Feedback is created, with controls for sensitive content.
- Screenshot-based annotation as a separate review mode.
- Annotation inside frames and Shadow DOM components.
- Revision history and comparison of website changes.

## Collaboration and triage

- Realtime updates, replacing polling.
- Notifications and a Project activity feed.
- Assignments and priorities on Feedback.
- Feedback voting.
- Guest review links, planned alongside the extension.
- Anonymous feedback with abuse controls.

## Accounts and email

- Sending Invite emails through Resend (Invites are copy-paste links today).
- Email verification.
- Password reset.

## Integrations

- GitHub issues.
- Jira.

## AI features

- Summarized titles for long one-line Feedback. Today `splitFeedbackText` in
  `packages/shared/src/feedback-text.ts` cuts a first line longer than 120 characters at a word
  and adds an ellipsis. A short summary of the text would make a clearer title. The full text
  would still be kept in the body.
- Summaries of recurring Feedback.
- Duplicate suggestions.
- AI-assisted categorization.
