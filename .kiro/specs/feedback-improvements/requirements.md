# Requirements Document

## Introduction

This spec extends the Pinpoint widget MVP (`.kiro/specs/pinpoint-mvp`) with four improvements to Feedback:

1. **Reproducibility.** The Widget records the reviewer's browser, operating system, viewport, screen, device pixel ratio and related details when Feedback is submitted. A Recreate action opens the Review_Workspace with the same page, viewport size and scroll position.
2. **Priority.** Every new Feedback carries a Priority that the author must choose when submitting. Priority can be filtered in the Dashboard, the Review_Workspace sidebar and the In_Page_Panel, and urgent open Feedback is listed on the Project overview page.
3. **Editing with history.** Authors can edit their own Feedback and Replies. Every edit and every deletion asks the User to confirm before it is sent. Edited items show an Edited_Marker. Authors can view the Revision_History of their own items, and Owners can view the Revision_History of every item.
4. **Soft deletion.** Authors can delete their own Feedback and Replies, and Owners can delete any Feedback or Reply. Deleted items are hidden from everyone, except that Owners can open a Deleted_View listing deleted items and their Revision_History.

There is no assignee field. Restoring deleted items, diff highlighting between revisions, sorting by Priority, and emulating a browser, operating system or device pixel ratio are out of scope.

Every requirement of the MVP spec stays in force unless a criterion below changes it. Where this spec changes an MVP criterion, the criterion names the MVP requirement it changes. Numeric limits marked "(assumed)" are proposed defaults chosen for this spec.

## Glossary

Terms defined in the MVP spec glossary keep their meaning, including Pinpoint_App, API, Dashboard, Widget, Annotation_Package, Composer, Shared_Package, Review_Workspace, Bridge, In_Page_Panel, Pin, Pin_Renderer, Anchor, Anchor_Resolver, Highlighter, Unlocated_Feedback, Feedback, Reply, Page, Canonical_URL, Project, Role, Owner, Member, Reviewer, Member_Of_Project, Permission_Guard, Status, Category, Not_Found_Response and Pinpoint_UI_Root.

- **Environment_Snapshot**: A versioned JSON object describing the reviewer's browser and display at the moment Feedback is submitted, with the fields listed in Requirement 1.
- **Environment_Collector**: The Annotation_Package component that builds an Environment_Snapshot in the reviewer's browser.
- **Environment_Schema**: The Zod schema in the Shared_Package that validates an Environment_Snapshot.
- **Captured_Viewport**: The viewport width and height of a Feedback, taken from its Environment_Snapshot, or from its Anchor `viewportWidth` and `viewportHeight` when the Feedback has no Environment_Snapshot.
- **Recreate_Action**: The control that opens a Feedback in Recreate_Mode.
- **Recreate_Mode**: The Review_Workspace state in which the iframe shows a Feedback's Page at its Captured_Viewport and captured scroll position.
- **Environment_Mismatch_Notice**: The message shown in Recreate_Mode that lists the captured environment values that differ from the current browser and cannot be reproduced inside the iframe.
- **Priority**: One of None, Low, Medium, High or Urgent, ordered from lowest to highest as None, Low, Medium, High, Urgent. None means no Priority has been chosen.
- **Selectable_Priority**: Any Priority other than None.
- **Urgent_Section**: The section of the Project overview page at `/projects/[projectId]` that lists Urgent, unresolved Feedback.
- **Thread_Surface**: Any place that displays a Feedback thread: the Dashboard thread page at `/projects/[projectId]/feedback/[feedbackId]`, the Review_Workspace sidebar and the In_Page_Panel.
- **Content_Edit**: A change by the author to the title, body or Category of a Feedback, or to the body of a Reply. Changes to Status, Priority or Anchor are not Content_Edits.
- **Content_Version**: An integer on each Feedback and Reply that starts at 1 and increases by 1 with every saved Content_Edit.
- **Revision**: An immutable stored record of the content of a Feedback (title, body, Category) or Reply (body) at one Content_Version, with the User who saved it and the time it was saved.
- **Revision_History**: The ordered list of all Revisions of one Feedback or Reply, from the original content to the current content.
- **Edited_Marker**: The text "Edited" shown beside an item that has at least one saved Content_Edit, with the time of the latest Content_Edit available to assistive technology.
- **Edit_Confirmation**: The dialog that asks the Item_Author to confirm a Content_Edit before the Pinpoint_App sends it to the API.
- **Delete_Confirmation**: The dialog that asks the User to confirm a deletion before the Pinpoint_App sends it to the API.
- **History_Viewer**: The dialog in a Thread_Surface or the Deleted_View that displays a Revision_History.
- **Deleted_Item**: A Feedback or Reply that has a non-null deleted timestamp.
- **Deleted_View**: The Owner-only Dashboard page at `/projects/[projectId]/feedback/deleted` that lists Deleted_Items.
- **Visible_Feedback**: Feedback that is not a Deleted_Item.
- **Visible_Reply**: A Reply that is not a Deleted_Item and whose Feedback is Visible_Feedback.
- **Item_Author**: The User recorded as the author of a Feedback or Reply.

## Requirements

### Requirement 1: Environment capture

**User Story:** As a developer fixing feedback, I want each Feedback to record the reviewer's browser and display details, so that I can reproduce what the reviewer saw.

#### Acceptance Criteria

1. WHEN a reviewer submits a Composer form that passes validation, THE Environment_Collector SHALL build an Environment_Snapshot with `version` 1 and the fields `browserName`, `browserVersion`, `osName`, `osVersion`, `userAgent`, `viewportWidth`, `viewportHeight`, `screenWidth`, `screenHeight`, `devicePixelRatio`, `scrollX`, `scrollY`, `language`, `timeZone`, `colorScheme` and `touchSupport`.
2. THE Environment_Collector SHALL set `viewportWidth` and `viewportHeight` to the window inner width and height, `screenWidth` and `screenHeight` to the screen width and height, and `scrollX` and `scrollY` to the window scroll offsets, each rounded to whole CSS pixels at the time of submission.
3. THE Environment_Collector SHALL set `devicePixelRatio` to the window device pixel ratio rounded to 2 decimal places (assumed).
4. THE Environment_Collector SHALL set `language` to the browser's preferred language tag, `timeZone` to the IANA time zone name reported by the browser's date formatting API, `colorScheme` to `dark` when the `prefers-color-scheme: dark` media query matches and `light` otherwise, and `touchSupport` to true when the browser reports at least one touch point and false otherwise.
5. WHERE the browser provides User-Agent Client Hints, THE Environment_Collector SHALL take `browserName`, `browserVersion`, `osName` and `osVersion` from the high-entropy Client Hints values.
6. WHERE the browser does not provide User-Agent Client Hints, THE Environment_Collector SHALL derive `browserName`, `browserVersion`, `osName` and `osVersion` from the user agent string, recognising at least Chrome, Edge, Firefox, Safari and Opera on Windows, macOS, Linux, Android, iOS and ChromeOS.
7. IF the Environment_Collector cannot determine the value of a field other than `version`, THEN THE Environment_Collector SHALL set that field to null and SHALL still produce the Environment_Snapshot.
8. IF reading the Client Hints values takes longer than 500 milliseconds (assumed) or fails, THEN THE Environment_Collector SHALL use the user agent string as defined in criterion 6.
9. WHEN the Composer sends Feedback to the API, THE Composer SHALL include the Environment_Snapshot in the request body under the `environment` field.
10. THE Environment_Collector SHALL read no cookies, no browser storage, no form field values and no page content when building an Environment_Snapshot.

### Requirement 2: Environment storage and validation

**User Story:** As a developer, I want the environment details validated and stored with the Feedback, so that they stay trustworthy and readable.

#### Acceptance Criteria

1. THE Shared_Package SHALL define the Environment_Schema version 1 as a strict object with the fields of Requirement 1 criterion 1, typed as follows: `version` the number 1; `browserName`, `browserVersion`, `osName`, `osVersion`, `userAgent`, `language` and `timeZone` strings or null; `viewportWidth`, `viewportHeight`, `screenWidth`, `screenHeight`, `scrollX` and `scrollY` integers or null; `devicePixelRatio` a number or null; `colorScheme` `light`, `dark` or null; `touchSupport` a boolean or null.
2. THE Environment_Schema SHALL enforce these bounds: `browserName`, `browserVersion`, `osName` and `osVersion` 1 to 64 characters (assumed); `userAgent` 1 to 512 characters (assumed); `language` 1 to 35 characters (assumed); `timeZone` 1 to 64 characters (assumed); `viewportWidth`, `viewportHeight`, `screenWidth` and `screenHeight` 1 to 100,000 (assumed); `scrollX` and `scrollY` 0 to 10,000,000 (assumed); `devicePixelRatio` greater than 0 and at most 16 (assumed).
3. WHEN a Member_Of_Project calls `POST /api/projects/:projectId/feedback` with an `environment` value that the Environment_Schema accepts, THE API SHALL store the validated Environment_Snapshot on the Feedback in the same database transaction that creates the Feedback.
4. IF the `environment` value in a Feedback creation request fails the Environment_Schema, THEN THE API SHALL return HTTP 400 with `environment` in the list of invalid field names and create no Page and no Feedback.
5. WHEN a Member_Of_Project calls `POST /api/projects/:projectId/feedback` without an `environment` field, THE API SHALL create the Feedback with no Environment_Snapshot.
6. THE API SHALL include the stored Environment_Snapshot, or null when none is stored, in every Feedback response.
7. IF a `PATCH /api/projects/:projectId/feedback/:feedbackId` request body contains an `environment` field, THEN THE API SHALL return HTTP 400 with `environment` in the list of invalid field names and leave the Feedback unchanged.
8. FOR ALL Environment_Snapshots that the Environment_Schema accepts, serializing the snapshot to JSON and validating the result with the Environment_Schema SHALL produce an object equal to the original (round-trip property).
9. IF a stored Environment_Snapshot fails the Environment_Schema when a Thread_Surface or the Review_Workspace loads it, THEN THE Pinpoint_App SHALL treat the Feedback as having no Environment_Snapshot and SHALL keep showing the Feedback's other data.

### Requirement 3: Environment display

**User Story:** As a team member, I want to see the captured environment in each thread, so that I know how the reviewer was viewing the page.

#### Acceptance Criteria

1. WHEN a Member_Of_Project opens a Feedback thread in a Thread_Surface, THE Pinpoint_App SHALL show an Environment section listing the browser name and version, the operating system name and version, the viewport size, the screen size, the device pixel ratio, the scroll position, the language, the time zone, the color scheme and the touch support of the Environment_Snapshot.
2. WHEN the Environment section shows a field whose value is null, THE Pinpoint_App SHALL show "Unknown" for that field.
3. WHILE a Feedback has no Environment_Snapshot, THE Pinpoint_App SHALL show the Environment section with the text "Environment not captured" and the Captured_Viewport taken from the Anchor.
4. WHEN a Member_Of_Project selects the copy environment control in the Environment section, THE Pinpoint_App SHALL copy a plain-text list of every Environment section field and value, including the full user agent string and the Page Canonical_URL, to the clipboard and announce that the details were copied.
5. THE Pinpoint_App SHALL render every Environment_Snapshot value as plain text, so that HTML or script in a value is displayed as literal characters and never executed.

### Requirement 4: Recreate action

**User Story:** As a developer, I want a button that recreates the reviewer's view, so that I can see the issue at the same page, size and scroll position.

#### Acceptance Criteria

1. THE Pinpoint_App SHALL show the Recreate_Action on every Visible_Feedback thread in the Dashboard thread page and the Review_Workspace sidebar for a Member_Of_Project with any Role.
2. WHEN a Member_Of_Project selects the Recreate_Action on the Dashboard thread page, THE Pinpoint_App SHALL open `/projects/[projectId]/review` with a `recreate` query parameter set to the Feedback ID.
3. WHEN the Review_Workspace opens with a `recreate` query parameter that identifies a Visible_Feedback of the Project, THE Review_Workspace SHALL enter Recreate_Mode for that Feedback.
4. WHEN the Review_Workspace enters Recreate_Mode, THE Review_Workspace SHALL load the Feedback's Page Canonical_URL in the iframe, set the iframe width and height to the Captured_Viewport in CSS pixels, select the Feedback thread in the sidebar, and show the Captured_Viewport size in the toolbar.
5. WHILE the Review_Workspace is in Recreate_Mode, IF the Captured_Viewport is wider or taller than the area available for the iframe, THEN THE Review_Workspace SHALL keep the iframe's CSS width and height equal to the Captured_Viewport, scale the iframe down uniformly until it fits the available area, and show the scale as a whole percentage in the toolbar.
6. WHEN the Bridge handshake completes in Recreate_Mode and the Feedback has an Environment_Snapshot with non-null `scrollX` and `scrollY`, THE Review_Workspace SHALL send a Bridge message asking the Widget to scroll to that position, and THE Widget SHALL scroll the page to the requested position clamped to the page's scrollable range.
7. WHEN the Widget has applied the requested scroll position in Recreate_Mode and the Feedback Anchor resolves to exactly one element, THE Widget SHALL draw the Highlighter outline around that element and mark its Pin as active without changing the scroll position.
8. WHEN the Bridge handshake completes in Recreate_Mode and the Feedback has no Environment_Snapshot or a null `scrollX` or `scrollY`, THE Widget SHALL apply the thread selection behavior of MVP Requirement 25 criterion 4.
9. IF the Feedback is Unlocated_Feedback in Recreate_Mode, THEN THE Review_Workspace SHALL apply MVP Requirement 25 criterion 9 after the scroll position has been applied.
10. WHEN the Review_Workspace enters Recreate_Mode for a Feedback with an Environment_Snapshot, THE Review_Workspace SHALL show the Environment_Mismatch_Notice listing each of browser name, browser major version, operating system name, device pixel ratio and color scheme whose captured value differs from the current browser's value, together with both values and a statement that these values cannot be reproduced inside the iframe.
11. IF no captured value differs from the current browser's value, or the Feedback has no Environment_Snapshot, THEN THE Review_Workspace SHALL show no Environment_Mismatch_Notice.
12. WHEN a Member_Of_Project selects the exit control of Recreate_Mode or selects a viewport preset, THE Review_Workspace SHALL leave Recreate_Mode, remove the scaling and the Environment_Mismatch_Notice, remove the `recreate` query parameter from the page URL, and apply the selected preset or the full-width preset.
13. WHEN a Member_Of_Project selects the Recreate_Action on a thread in the Review_Workspace sidebar, THE Review_Workspace SHALL enter Recreate_Mode for that Feedback and set the `recreate` query parameter without reloading the Review_Workspace page.
14. IF the `recreate` query parameter is not a valid UUID or does not identify a Visible_Feedback of the Project, THEN THE Review_Workspace SHALL open in its normal state, show a message that the Feedback to recreate was not found, and load the Project Base_URL in the iframe.
15. IF the Review_Workspace shows the embed fallback of MVP Requirement 27 while in Recreate_Mode, THEN THE Review_Workspace SHALL include the Captured_Viewport size and the captured scroll position in the fallback message, and the fallback button SHALL open the Feedback's Page Canonical_URL.
16. THE Shared_Package SHALL define the scroll request Bridge message with a Zod schema whose `scrollX` and `scrollY` fields are integers from 0 to 10,000,000 (assumed), and THE Bridge SHALL apply the origin, source, schema and version checks of MVP Requirement 26 to it.

### Requirement 5: Priority on new Feedback

**User Story:** As a reviewer, I want to choose how important my feedback is when I submit it, so that the team can see what to fix first.

#### Acceptance Criteria

1. THE Pinpoint_App SHALL store Priority as a database enum with the values None, Low, Medium, High and Urgent, on a non-null Feedback column.
2. WHEN the database migration that adds the Priority column runs, THE Pinpoint_App SHALL set the Priority of every existing Feedback to None.
3. WHEN the Composer opens, THE Composer SHALL show a Priority selector listing None, Low, Medium, High and Urgent, with None selected.
4. IF a reviewer submits the Composer while Priority None is selected, THEN THE Composer SHALL send no request, display an error message beside the Priority selector stating that a Priority must be chosen, keep the entered values and move keyboard focus to the Priority selector.
5. WHEN a reviewer submits the Composer with a Selectable_Priority and Feedback text that meets MVP Requirement 16 criterion 2, THE Composer SHALL send the selected Priority with the Feedback through the `ApiClient` Host_Interface.
6. WHEN a Member_Of_Project calls `POST /api/projects/:projectId/feedback` with a `priority` of Low, Medium, High or Urgent and a body that otherwise meets MVP Requirement 17 criterion 1, THE API SHALL create the Feedback with that Priority.
7. IF a Feedback creation request has no `priority` field or a `priority` value that is not a Selectable_Priority, THEN THE API SHALL return HTTP 400 with `priority` in the list of invalid field names and create no Page and no Feedback.
8. WHILE the Composer is open, WHEN the Anchor_Generator produces a new Anchor, THE Composer SHALL keep the selected Priority, in addition to the values kept by MVP Requirement 16 criterion 10.
9. IF the API rejects a Composer submission, THEN THE Composer SHALL keep the selected Priority, in addition to the values kept by MVP Requirement 16 criterion 6.

### Requirement 6: Priority changes

**User Story:** As an owner or member, I want to change the Priority of feedback during triage, so that the Priority reflects the team's assessment.

#### Acceptance Criteria

1. WHEN an Owner, a Member, or the Item_Author of the Feedback calls `PATCH /api/projects/:projectId/feedback/:feedbackId` with a `priority` of Low, Medium, High or Urgent, THE API SHALL save that Priority and return the updated Feedback.
2. IF a Reviewer who is not the Item_Author of the Feedback sends a PATCH request with a `priority` field, THEN THE API SHALL return HTTP 403 and leave every Feedback field unchanged.
3. IF a PATCH request contains a `priority` value of None or a value that is not a Priority, THEN THE API SHALL return HTTP 400 with `priority` in the list of invalid field names and leave the Feedback unchanged.
4. WHEN the API saves a Priority change, THE API SHALL leave the Feedback Content_Version, Revision_History and Edited_Marker unchanged.
5. WHILE the signed-in User may change the Priority of a Feedback under criterion 1, THE Pinpoint_App SHALL show a Priority control listing the Selectable_Priority values in each Thread_Surface for that Feedback, and SHALL otherwise show the Priority as read-only text.
6. IF a Priority change request from a Thread_Surface returns an error response, THEN THE Pinpoint_App SHALL show the Priority that was saved before the request and display an error message indicating that the Priority change failed.
7. THE Pinpoint_App SHALL display each Priority as a badge that shows the Priority name as text and uses a background or border color different from every other Priority, and SHALL display the Urgent badge with a non-color indicator, so that Urgent can be identified without relying on color.
8. THE Pinpoint_App SHALL show the Priority badge on each Feedback entry in the Dashboard feedback list, the Review_Workspace sidebar, the In_Page_Panel list and each Thread_Surface.
9. THE Pin_Renderer SHALL include the Feedback Priority in each Pin's `aria-label`, in addition to the values required by MVP Requirement 18 criterion 6.

### Requirement 7: Priority filter

**User Story:** As a collaborator, I want to filter feedback by Priority, so that I can focus on the most important items.

#### Acceptance Criteria

1. WHEN a Member_Of_Project calls `GET /api/projects/:projectId/feedback` with a `priority` query parameter of None, Low, Medium, High or Urgent, alone or combined with the filters of MVP Requirement 21 criterion 1, THE API SHALL return every Visible_Feedback of that Project that matches all supplied filter values and no other Feedback.
2. IF the `priority` query parameter contains a value that is not a Priority or appears more than once in one request, THEN THE API SHALL return HTTP 400 with `priority` in the list of invalid parameter names and return no Feedback.
3. FOR ALL filter combinations including `priority`, every Feedback returned by the filtered list SHALL also appear in the unfiltered list for the same Project and the same requesting User (metamorphic property).
4. THE Dashboard feedback page, the Review_Workspace sidebar and the In_Page_Panel SHALL provide a Priority filter control listing None, Low, Medium, High and Urgent, next to the existing filter controls.
5. WHEN a User changes or clears the Priority filter in the Dashboard feedback page or the Review_Workspace sidebar, THE Pinpoint_App SHALL apply MVP Requirement 21 criterion 3 to the `priority` parameter.
6. WHEN a User opens the Dashboard feedback page or the Review_Workspace sidebar with a URL whose query string contains a `priority` parameter, THE Pinpoint_App SHALL apply MVP Requirement 21 criterion 7 to that parameter.

### Requirement 8: Urgent feedback on the project page

**User Story:** As a project member, I want urgent unresolved feedback shown on the project page, so that I see it as soon as I open the project.

#### Acceptance Criteria

1. WHEN a Member_Of_Project opens `/projects/[projectId]`, THE Dashboard SHALL show the Urgent_Section listing up to 10 (assumed) Visible_Feedback items of the Project whose Priority is Urgent and whose Status is Open or In progress, ordered by creation timestamp, newest first.
2. THE Urgent_Section SHALL show for each listed Feedback its title, Status badge, Category badge, Page Canonical_URL, author name, creation timestamp and a link to its Dashboard thread page.
3. THE Urgent_Section SHALL show the total number of Visible_Feedback items of the Project whose Priority is Urgent and whose Status is Open or In progress.
4. WHILE the total in criterion 3 is greater than 10 (assumed), THE Urgent_Section SHALL show a link to `/projects/[projectId]/feedback?priority=Urgent`.
5. WHILE the Project has no Visible_Feedback whose Priority is Urgent and whose Status is Open or In progress, THE Urgent_Section SHALL show an empty state stating that there is no urgent unresolved Feedback.
6. WHEN a User loads or reloads `/projects/[projectId]`, THE Dashboard SHALL compute the Urgent_Section from the stored data at the time of that request.

### Requirement 9: Editing Feedback

**User Story:** As the author of feedback, I want to correct what I wrote, so that the team works from accurate information.

#### Acceptance Criteria

1. WHILE the signed-in User is the Item_Author of a Visible_Feedback and a Member_Of_Project, THE Pinpoint_App SHALL show an edit control on that Feedback in each Thread_Surface.
2. WHEN the Item_Author selects the edit control, THE Pinpoint_App SHALL show an edit form containing one multi-line text field prefilled with the title, a blank line and the body, and a Category selector set to the current Category, with save and cancel buttons, and SHALL move keyboard focus to the text field.
3. WHEN the Item_Author selects save in the edit form with values that meet the limits of MVP Requirement 17 criterion 1, THE Pinpoint_App SHALL open an Edit_Confirmation dialog stating that the change will be marked as edited and recorded in the Revision_History, with a confirm button and a cancel button, and SHALL send no request until the Item_Author confirms.
4. IF the Item_Author selects save in the edit form with values that fail the limits of MVP Requirement 17 criterion 1, THEN THE Pinpoint_App SHALL open no Edit_Confirmation dialog, send no request, and display a validation message beside the text field.
5. WHEN the Item_Author confirms the Edit_Confirmation dialog for a Feedback, THE Pinpoint_App SHALL split the text into title and body with the rules of MVP Requirement 16 criterion 11 and SHALL send the title, body, Category and the Content_Version shown in the form as `expectedVersion` to `PATCH /api/projects/:projectId/feedback/:feedbackId`.
6. WHEN the Item_Author selects cancel or presses Escape in the Edit_Confirmation dialog, THE Pinpoint_App SHALL close the dialog without sending a request, keep the edit form open with the entered values, and return keyboard focus to the save button.
7. WHEN the Item_Author calls `PATCH /api/projects/:projectId/feedback/:feedbackId` with a title, body and Category that meet the limits of MVP Requirement 17 criterion 1 and differ from the current content, and an `expectedVersion` equal to the current Content_Version, THE API SHALL save the new content, increase the Content_Version by 1, set the Feedback edited timestamp to the server time, and store a Revision of the new content, all in one database transaction.
8. WHEN the Item_Author sends a Content_Edit whose title, body and Category equal the current content, THE API SHALL return the Feedback with its content, Content_Version, edited timestamp and Revision_History unchanged.
9. IF a User who is not the Item_Author sends a PATCH request containing a `title`, `body` or `category` field, THEN THE API SHALL return HTTP 403 and leave the Feedback unchanged, including when that User is an Owner.
10. IF a Content_Edit request has an `expectedVersion` different from the current Content_Version, THEN THE API SHALL return HTTP 409 and leave the Feedback unchanged.
11. IF a Content_Edit request is missing `expectedVersion`, omits any of `title`, `body` or `category`, or has a value that fails validation, THEN THE API SHALL return HTTP 400 with the list of invalid field names and leave the Feedback unchanged.
12. WHEN the API returns HTTP 409 to a Content_Edit from a Thread_Surface, THE Pinpoint_App SHALL close the Edit_Confirmation dialog, keep the entered text in the edit form, display a message stating that the Feedback was changed elsewhere, and show the latest saved content beside the form.
13. IF a Content_Edit request from a Thread_Surface fails with any other error response or a network error, THEN THE Pinpoint_App SHALL close the Edit_Confirmation dialog, keep the edit form open with the entered values and display an error message indicating that the change was not saved.
14. WHEN the API confirms a Content_Edit from a Thread_Surface, THE Pinpoint_App SHALL close the Edit_Confirmation dialog and the edit form, show the saved content with the Edited_Marker, and announce that the change was saved.
15. WHEN the Item_Author selects cancel or presses Escape in the edit form, THE Pinpoint_App SHALL close the form without sending a request and return keyboard focus to the edit control.
16. WHEN the API saves a Content_Edit, THE API SHALL leave the Feedback Status, resolved timestamp, Priority, Anchor, Environment_Snapshot, Page, author, creation timestamp and Replies unchanged.

### Requirement 10: Editing Replies

**User Story:** As the author of a reply, I want to correct what I wrote, so that the discussion stays accurate.

#### Acceptance Criteria

1. WHILE the signed-in User is the Item_Author of a Visible_Reply and a Member_Of_Project, THE Pinpoint_App SHALL show an edit control on that Reply in each Thread_Surface.
2. WHEN the Item_Author selects the edit control on a Reply, THE Pinpoint_App SHALL show an edit form with a multi-line text field prefilled with the Reply body, with save and cancel buttons, and SHALL move keyboard focus to the text field.
3. WHEN the Item_Author selects save in the Reply edit form, THE Pinpoint_App SHALL apply the Edit_Confirmation behavior of Requirement 9 criteria 3, 4 and 6 to the Reply edit form, using the limits of MVP Requirement 19 criterion 2.
4. WHEN the Item_Author confirms the Edit_Confirmation dialog for a Reply, THE Pinpoint_App SHALL send the body and the Content_Version shown in the form as `expectedVersion` to `PATCH /api/projects/:projectId/feedback/:feedbackId/replies/:replyId`.
5. WHEN the Item_Author calls `PATCH /api/projects/:projectId/feedback/:feedbackId/replies/:replyId` with a body that meets MVP Requirement 19 criterion 2 and differs from the current body, and an `expectedVersion` equal to the current Content_Version, THE API SHALL save the trimmed body, increase the Content_Version by 1, set the Reply edited timestamp to the server time, and store a Revision of the new body, all in one database transaction.
6. WHEN the Item_Author sends a Reply edit whose trimmed body equals the current body, THE API SHALL return the Reply with its body, Content_Version, edited timestamp and Revision_History unchanged.
7. IF a User who is not the Item_Author sends a Reply edit request, THEN THE API SHALL return HTTP 403 and leave the Reply unchanged, including when that User is an Owner.
8. IF a Reply edit request has an `expectedVersion` different from the current Content_Version, THEN THE API SHALL return HTTP 409 and leave the Reply unchanged.
9. IF a Reply edit request body fails validation, THEN THE API SHALL return HTTP 400 with the list of invalid field names and leave the Reply unchanged.
10. IF the Reply ID matches no Reply of the Feedback in the request path, or the Reply or its Feedback is a Deleted_Item, THEN THE API SHALL return a Not_Found_Response and leave all Replies unchanged.
11. WHEN a Reply edit request from a Thread_Surface completes or fails, THE Pinpoint_App SHALL apply the behavior of Requirement 9 criteria 12, 13 and 14 to the Reply edit form.
12. WHEN the Item_Author selects cancel or presses Escape in the Reply edit form, THE Pinpoint_App SHALL close the form without sending a request and return keyboard focus to the edit control.

### Requirement 11: Edited marker

**User Story:** As a collaborator, I want to see when feedback or a reply was edited, so that I know the text may differ from what I read earlier.

#### Acceptance Criteria

1. WHILE a Visible_Feedback or Visible_Reply has a Content_Version greater than 1, THE Pinpoint_App SHALL show the Edited_Marker beside its creation time in each Thread_Surface, to every Member_Of_Project.
2. THE Edited_Marker SHALL expose the date and time of the latest Content_Edit as its accessible description and as a visible tooltip on pointer hover and keyboard focus.
3. WHILE a Visible_Feedback has a Content_Version greater than 1, THE Pinpoint_App SHALL show the Edited_Marker beside the Feedback entry in the Dashboard feedback list, the Review_Workspace sidebar and the In_Page_Panel list.
4. WHILE a Feedback or Reply has a Content_Version of 1, THE Pinpoint_App SHALL show no Edited_Marker for it.
5. THE API SHALL include the Content_Version and the edited timestamp, or null when the item has never been edited, in every Feedback and Reply response.

### Requirement 12: Revision history

**User Story:** As an author, I want to see the history of my changes, and as an owner I want to see the history of every item, so that changes can be reviewed.

#### Acceptance Criteria

1. WHEN a Feedback or Reply is created, THE API SHALL store a Revision for Content_Version 1 with the original content, the Item_Author and the creation timestamp, in the same database transaction that creates the item.
2. WHEN the API migration for this feature runs, THE Pinpoint_App SHALL create a Revision for Content_Version 1 of every existing Feedback and Reply from its current content, author and creation timestamp.
3. WHEN the Item_Author or an Owner of the Project calls `GET /api/projects/:projectId/feedback/:feedbackId/history`, THE API SHALL return HTTP 200 with every Revision of that Feedback ordered by Content_Version ascending, each with its Content_Version, title, body, Category, editor name and saved timestamp.
4. WHEN the Item_Author or an Owner of the Project calls `GET /api/projects/:projectId/feedback/:feedbackId/replies/:replyId/history`, THE API SHALL return HTTP 200 with every Revision of that Reply ordered by Content_Version ascending, each with its Content_Version, body, editor name and saved timestamp.
5. IF a Member_Of_Project who is neither the Item_Author nor an Owner requests a Revision_History, THEN THE API SHALL return HTTP 403 and return no Revision.
6. IF the requested item is a Deleted_Item and the requesting User is not an Owner of the Project, THEN THE API SHALL return a Not_Found_Response and return no Revision.
7. WHILE the signed-in User is the Item_Author or an Owner of the Project and the item has a Content_Version greater than 1, THE Pinpoint_App SHALL show a view history control beside the Edited_Marker in each Thread_Surface.
8. WHILE the signed-in User is neither the Item_Author nor an Owner of the Project, THE Pinpoint_App SHALL show no view history control.
9. WHEN a User selects the view history control, THE History_Viewer SHALL open as a dialog listing every Revision newest first, each showing its Content_Version, saved timestamp, editor name and content as plain text, with the current Revision labelled "Current" and Content_Version 1 labelled "Original".
10. THE API SHALL provide no endpoint that changes or deletes a Revision.
11. FOR ALL sequences of saved Content_Edits on one item, the Revision_History SHALL contain exactly one Revision per Content_Version from 1 to the current Content_Version, and the content of the Revision with the current Content_Version SHALL equal the item's current content (invariant).
12. WHILE an Owner's Membership exists, THE API SHALL return the Revision_History to that Owner for items whose Item_Author no longer holds a Membership in the Project.

### Requirement 13: Deleting Feedback

**User Story:** As the author of feedback, I want to delete it, and as an owner I want to delete any feedback, so that mistaken or unwanted items disappear from the project.

#### Acceptance Criteria

1. WHILE the signed-in User is the Item_Author of a Visible_Feedback or an Owner of its Project, THE Pinpoint_App SHALL show a delete control on that Feedback in each Thread_Surface.
2. WHEN a User selects the delete control on a Feedback, THE Pinpoint_App SHALL open a Delete_Confirmation dialog showing the Feedback title and stating that the Feedback and its Replies will be hidden from the Project, with a confirm button and a cancel button, and SHALL send no request until the User confirms.
3. WHEN the Item_Author or an Owner calls `DELETE /api/projects/:projectId/feedback/:feedbackId` for a Visible_Feedback, THE API SHALL set the Feedback deleted timestamp to the server time and record the requesting User as the deleting User, keep the Feedback, its Replies and all Revisions stored, and respond with HTTP 204.
4. IF a Member_Of_Project who is neither the Item_Author nor an Owner calls the Feedback delete endpoint, THEN THE API SHALL return HTTP 403 and leave the Feedback unchanged.
5. IF the Feedback delete endpoint is called for a Deleted_Item, THEN THE API SHALL return a Not_Found_Response.
6. WHILE a Feedback is a Deleted_Item, THE API SHALL exclude it and its Replies from every Feedback list, Reply list, filter result and count, and SHALL return a Not_Found_Response to every request that reads, edits, replies to, changes the Status or Priority of, or reattaches that Feedback, except the Owner requests of Requirement 15.
7. WHILE a Feedback is a Deleted_Item, THE Pin_Renderer SHALL render no Pin for it, and THE Dashboard SHALL exclude it from the Project overview counts, the Urgent_Section and the Open count on `/projects`.
8. THE Pin_Renderer SHALL number Pins by ascending creation timestamp among all Feedback on the Page including Deleted_Items, so that deleting a Feedback leaves the Pin numbers of the remaining Feedback unchanged; this changes MVP Requirement 18 criterion 2.
9. WHEN the API confirms a Feedback deletion from a Thread_Surface, THE Pinpoint_App SHALL remove the Feedback from the displayed list and its Pin from the page, announce that the Feedback was deleted, and, on the Dashboard thread page, navigate to `/projects/[projectId]/feedback`.
10. IF a Feedback deletion request from a Thread_Surface fails, THEN THE Pinpoint_App SHALL close the Delete_Confirmation dialog, keep the Feedback displayed and display an error message indicating that the Feedback was not deleted.
11. WHILE a Project is archived, THE API SHALL reject Feedback deletion and Feedback Content_Edit requests for that Project with HTTP 409 and leave the Feedback unchanged.
12. WHEN a User selects cancel or presses Escape in a Delete_Confirmation dialog, THE Pinpoint_App SHALL close the dialog without sending a request, keep the item displayed, and return keyboard focus to the delete control.
13. WHILE a deletion request sent from a Delete_Confirmation dialog is pending, THE Pinpoint_App SHALL keep the confirm button disabled, so that one confirmation sends at most one deletion request.

### Requirement 14: Deleting Replies

**User Story:** As the author of a reply, I want to delete it, and as an owner I want to delete any reply, so that mistaken or unwanted replies disappear from the thread.

#### Acceptance Criteria

1. WHILE the signed-in User is the Item_Author of a Visible_Reply or an Owner of its Project, THE Pinpoint_App SHALL show a delete control on that Reply in each Thread_Surface.
2. WHEN a User selects the delete control on a Reply, THE Pinpoint_App SHALL open a Delete_Confirmation dialog showing the start of the Reply body and stating that the Reply will be hidden from the thread, with a confirm button and a cancel button, and SHALL send no request until the User confirms.
3. WHEN the Item_Author or an Owner calls `DELETE /api/projects/:projectId/feedback/:feedbackId/replies/:replyId` for a Visible_Reply, THE API SHALL set the Reply deleted timestamp to the server time and record the requesting User as the deleting User, keep the Reply and its Revisions stored, and respond with HTTP 204.
4. IF a Member_Of_Project who is neither the Item_Author nor an Owner calls the Reply delete endpoint, THEN THE API SHALL return HTTP 403 and leave the Reply unchanged.
5. IF the Reply delete endpoint is called for a Reply that is a Deleted_Item or whose Feedback is a Deleted_Item, THEN THE API SHALL return a Not_Found_Response.
6. WHILE a Reply is a Deleted_Item, THE API SHALL exclude it from every Reply list and Reply count, except the Owner requests of Requirement 15.
7. WHEN the API confirms a Reply deletion from a Thread_Surface, THE Pinpoint_App SHALL remove the Reply from the displayed thread and announce that the Reply was deleted.
8. IF a Reply deletion request from a Thread_Surface fails, THEN THE Pinpoint_App SHALL close the Delete_Confirmation dialog, keep the Reply displayed and display an error message indicating that the Reply was not deleted.
9. WHILE a Project is archived, THE API SHALL reject Reply deletion and Reply edit requests for that Project with HTTP 409 and leave the Reply unchanged.
10. WHEN a User cancels a Reply Delete_Confirmation dialog or a Reply deletion request is pending, THE Pinpoint_App SHALL apply Requirement 13 criteria 12 and 13.

### Requirement 15: Deleted view for owners

**User Story:** As a project owner, I want to see deleted feedback and replies with their history, so that nothing is lost without a record.

#### Acceptance Criteria

1. WHEN an Owner calls `GET /api/projects/:projectId/deleted`, THE API SHALL return HTTP 200 with every Deleted_Item of the Project ordered by deleted timestamp, newest first, in pages of at most 50 items (assumed) with a cursor, each with its type (Feedback or Reply), current content, Item_Author name, deleting User name, deleted timestamp, Page Canonical_URL and, for a Reply, the title of its Feedback.
2. IF a Member or Reviewer calls `GET /api/projects/:projectId/deleted`, THEN THE API SHALL return HTTP 403 and return no Deleted_Item.
3. WHILE the signed-in User is an Owner of the Project, THE Dashboard SHALL show a link to the Deleted_View on the Dashboard feedback page.
4. WHEN an Owner opens the Deleted_View, THE Dashboard SHALL list the Deleted_Items returned by criterion 1 with their content rendered as plain text and a view history control for each item that opens the History_Viewer.
5. WHEN a Member or Reviewer opens the Deleted_View, THE Dashboard SHALL show a notice that only Owners can view deleted items and show no Deleted_Item.
6. WHEN an Owner calls `GET /api/projects/:projectId/feedback/:feedbackId` for a Deleted_Item of the Project, THE API SHALL return the Feedback with its deleted timestamp and deleting User name.
7. THE Deleted_View SHALL show a "Back to Feedback" link to `/projects/[projectId]/feedback`.
8. WHEN a Reply is a Deleted_Item because it was deleted on its own, THE Deleted_View SHALL list it as a separate entry, and WHEN a Feedback is a Deleted_Item, THE Deleted_View SHALL list its Visible_Replies under the Feedback entry instead of as separate entries.

### Requirement 16: Permissions for the new operations

**User Story:** As a developer, I want the new operations in the shared permission rules, so that the API and every interface agree on who may do what.

#### Acceptance Criteria

1. THE Shared_Package SHALL extend the permission definition of MVP Requirement 6 criterion 11 with these rules: priority change by Owner, Member or Item_Author; Content_Edit by Item_Author only; delete by Item_Author or Owner; Revision_History view by Item_Author or Owner; Deleted_View by Owner only.
2. THE Permission_Guard SHALL evaluate the rules of criterion 1 using the requesting User's current Role and the stored Item_Author of the referenced item at request time.
3. WHEN the API evaluates a request for an operation in criterion 1 that fails more than one check, THE API SHALL apply the checks in the order of MVP Requirement 6 criterion 13, treating a Deleted_Item as a non-existent resource for Users who are not Owners, and SHALL treat the Item_Author and Role rules of criterion 1 as the Role check (HTTP 403).
4. WHILE the signed-in User may not perform an operation in criterion 1 on an item, THE Pinpoint_App SHALL not render the control for that operation on that item.
5. WHEN the API receives a Review_Token-authenticated request for an operation in criterion 1 from the Widget, THE API SHALL apply the same rules as for a Session-authenticated request.
6. THE In_Page_Panel SHALL show, hide and enable the edit, delete, view history and Priority controls with the rules of criterion 1, matching the Review_Workspace sidebar for the same User and item, and SHALL show the Edit_Confirmation and Delete_Confirmation dialogs inside the Pinpoint_UI_Root before sending an edit or deletion request.
7. THE API SHALL count Feedback and Reply edit and delete requests toward the write rate limit of MVP Requirement 31 criterion 4.
