# Requirements Document

## Introduction

This feature changes how the Area_Tool selects a region. Today the reviewer paints the region with a round brush of a chosen size. After this change the reviewer draws a freehand loop around the region (a lasso), and the enclosed interior becomes the selected region. The stored Area format, the Arrow_Tool, the Group_Tool, Markup editing and the Composer flow from the `annotation-tools` spec do not change. This spec amends `annotation-tools` Requirements 2, 3 and 12 where they refer to painting, Strokes and Brush_Size.

Assumptions: the lasso replaces the brush completely, a loop that is not closed is closed with a straight line from its last point to its first point, and several loops add to one region.

## Glossary

- **Annotation_Package**: The `packages/annotation` code that runs in the host page and implements Review_Mode, the tools and the Paint_Layer.
- **Pinpoint_UI_Root**: The closed shadow root that holds all Pinpoint UI inside the host page.
- **Review_Mode**: The Widget state in which the reviewer selects page content to give Feedback.
- **Area_Tool**: The Selection_Tool that selects a region of the page. After this change it works as a lasso.
- **Arrow_Tool**: The Selection_Tool that draws Arrows. It does not change.
- **Lasso**: One continuous pointer drag from pointer down to pointer up while the Area_Tool is active. It replaces the Stroke of `annotation-tools`.
- **Lasso_Path**: The ordered list of pointer positions sampled during one Lasso.
- **Lasso_Region**: The interior of a Lasso_Path after it is closed, filled with the even-odd rule so that a self-crossing path leaves holes where it overlaps itself.
- **Selected_Region**: The union of all Lasso_Regions in one Markup draft, together with a stored base shape during a Markup_Edit.
- **Paint_Layer**: The overlay inside the Pinpoint_UI_Root that shows the Lasso_Path and the Selected_Region while the reviewer draws and while an Area is displayed.
- **Area**: The stored description of Markup defined by `annotation-tools`. Its format does not change.
- **Markup**: The Area, the Arrows, or both, attached to one Feedback item.
- **Composer**: The form where the reviewer enters Feedback text and a Category.
- **Selection_Tool**: One of the Element_Tool, Area_Tool and Arrow_Tool.
- **Element_Tool**: The click-to-select behavior of Review_Mode.
- **Reference_Anchor**: The Anchor of the element that contains the Selected_Region, as defined by `annotation-tools`.
- **Area_Parser**: The shared code that validates a stored Area.
- **Area_Highlight**: The rendering of a stored Area on the host page.
- **Markup_Edit**: Changing the Markup of Feedback after submission, as defined by `annotation-tools`.
- **Pinpoint_App**: The web application and API.
- **Widget**: The script that loads the Annotation_Package into a host page.
- **Host_Interfaces**: The interfaces through which the Annotation_Package talks to the Widget or the Pinpoint_App.
- **Legacy_Widget**: A Widget build from before `annotation-tools`.
- **Legacy_Pinpoint_App**: A Pinpoint_App build from before `annotation-tools`.
- **Min_Lasso_Extent**: The smallest accepted Lasso, a Lasso_Path whose bounding box is at least 8 by 8 CSS pixels (assumed).
- **Max_Lassos**: The most Lassos accepted for one Area, 50 (assumed, equal to the former Stroke limit).

## Requirements

### Requirement 1: Drawing a lasso

**User Story:** As a reviewer, I want to draw a loop around the part of the page I mean, so that I can select an irregular region without painting over it.

#### Acceptance Criteria

1. WHILE the Area_Tool is active, WHEN a reviewer presses the primary pointer button on the host page outside the Pinpoint_UI_Root, THE Annotation_Package SHALL start a Lasso, stop the event from reaching host page handlers and draw the Lasso_Path on the Paint_Layer as the pointer moves.
2. WHILE a Lasso is in progress, THE Annotation_Package SHALL show the Lasso_Region as a translucent fill and the Lasso_Path as a dashed outline, closed with a line from the current pointer position to the first point.
3. WHEN a reviewer ends a Lasso, THE Annotation_Package SHALL close the Lasso_Path with a straight line to its first point and keep the Lasso_Region visible on the Paint_Layer. The Area computed from it follows the fidelity bound of Requirement 4.3, which holds for Lasso features at least one raster cell (2 CSS pixels) wide.
4. WHEN a reviewer ends a Lasso and the Selected_Region already contains a Lasso_Region, THE Annotation_Package SHALL add the new Lasso_Region to the Selected_Region.
5. THE Area_Tool SHALL work with mouse and pen pointer input, and SHALL ignore secondary and middle buttons.
6. WHILE the Area_Tool is active, THE Annotation_Package SHALL show a crosshair cursor over the host page and SHALL NOT show a brush size preview.
7. WHILE Review_Mode is off, THE Annotation_Package SHALL leave host page pointer events, links, buttons and forms unaffected by the Area_Tool.

### Requirement 2: Lasso limits and tiny gestures

**User Story:** As a reviewer, I want accidental taps and runaway loops handled sensibly, so that I do not create empty or oversized selections.

#### Acceptance Criteria

1. IF a Lasso_Path has a bounding box smaller than Min_Lasso_Extent and no other Markup exists, THEN THE Annotation_Package SHALL treat the gesture as a click, SHALL NOT create a Lasso, and SHALL select the element under the pointer with the Element_Tool behavior.
2. IF a Lasso_Path has a bounding box smaller than Min_Lasso_Extent and other Markup exists, THEN THE Annotation_Package SHALL discard the Lasso and keep the existing Markup.
3. IF a Lasso_Path has a bounding box of at least Min_Lasso_Extent and its Lasso_Region is empty because all points are collinear, THEN THE Annotation_Package SHALL discard the Lasso and show a message inside the Pinpoint_UI_Root asking the reviewer to draw a closed loop.
4. THE Annotation_Package SHALL accept up to Max_Lassos Lassos for one Area, and WHEN the limit is reached SHALL show a message inside the Pinpoint_UI_Root and ignore further Lassos until one is undone.
5. WHEN a Lasso_Path exceeds 2000 sampled points, THE Annotation_Package SHALL stop adding points and close the Lasso at the last accepted point (assumed).

### Requirement 3: Editing the selection before submission

**User Story:** As a reviewer, I want to undo or clear my loops, so that I can fix a mistake before I submit.

#### Acceptance Criteria

1. THE Annotation_Package SHALL let the reviewer undo the last Lasso and clear all Lassos before submission, through the existing visible controls and keyboard shortcuts.
2. WHEN a reviewer presses Escape while drawing a Lasso, THE Annotation_Package SHALL cancel that Lasso only and keep earlier Lassos.
3. WHEN a reviewer presses Escape with unsubmitted Lassos, no Lasso in progress and no Composer open, THE Annotation_Package SHALL discard the Lassos and return to the Area_Tool idle state.
4. WHEN the reviewer switches between the Area_Tool and the Arrow_Tool with Markup present, THE Annotation_Package SHALL keep all Lassos and Arrows as one Markup draft.

### Requirement 4: Confirming the selection and creating the Area

**User Story:** As a reviewer, I want the lassoed region to become a normal Pinpoint Area, so that it is stored, shown and shared exactly like painted areas.

#### Acceptance Criteria

1. WHEN a reviewer has drawn at least one Lasso and chooses Done, THE Annotation_Package SHALL compute the Area from the Selected_Region, generate the Reference_Anchor and open the Composer next to the Selected_Region.
2. WHEN the reviewer chooses Done with no Lasso and no Arrow, THE Annotation_Package SHALL show a message inside the Pinpoint_UI_Root asking the reviewer to draw an area, and SHALL open no Composer.
3. THE Annotation_Package SHALL compute the Area so that its shape matches the Lasso_Region within 4 CSS pixels (assumed, the limit of `annotation-tools` Requirement 5.5). This bound holds for Lasso features at least one raster cell (2 CSS pixels) wide. Slivers narrower than one cell, such as thin spikes, MAY be shortened or lost.
4. THE Annotation_Package SHALL produce an Area that the existing Area_Parser accepts and that renders as an Area_Highlight without changes to the Pinpoint_App, the API or the Widget.
5. WHILE the Composer is open for an Area, THE Annotation_Package SHALL keep the Selected_Region visible on the Paint_Layer.
6. WHEN the reviewer cancels the Composer, THE Annotation_Package SHALL return to the Area_Tool with the Lassos still present.
7. IF the Selected_Region cannot be reduced to the vertex and byte limits of the Area format within the error bound, THEN THE Annotation_Package SHALL show an error inside the Pinpoint_UI_Root and keep the Lassos.
8. THE Annotation_Package SHALL keep a Lasso attached to the page content when the page scrolls or the window resizes during or after drawing, by storing each Lasso_Path relative to the host element under its first point as `annotation-tools` does for Strokes.

### Requirement 5: Removing the brush

**User Story:** As a reviewer, I want controls that match the lasso, so that I am not offered brush settings that no longer apply.

#### Acceptance Criteria

1. THE Annotation_Package SHALL NOT show the Brush_Size control, the brush size announcements or the brush size keyboard shortcuts.
2. THE Annotation_Package SHALL label the Area_Tool "Lasso" in the tool switcher and in its live region announcements.
3. WHEN a reviewer presses the former brush size shortcut keys, THE Annotation_Package SHALL leave the Markup and the tool state unchanged.
4. THE Annotation_Package SHALL keep the Area_Tool keyboard shortcut and the keyboard way to define a rectangular area unchanged.

### Requirement 6: Compatibility with stored Markup and Markup editing

**User Story:** As a team member, I want existing Feedback to keep working, so that no stored area changes appearance or breaks.

#### Acceptance Criteria

1. THE Annotation_Package SHALL display every Area stored before this change exactly as before.
2. WHEN a reviewer starts a Markup_Edit on a stored Area, THE Annotation_Package SHALL load its shape as a base shape and let the reviewer add Lassos to it.
3. THE Annotation_Package SHALL NOT change the Prisma schema, the API contracts, the Bridge messages or the Host_Interfaces.
4. THE Annotation_Package SHALL work with a Legacy_Widget and a Legacy_Pinpoint_App without a version check.

### Requirement 7: Accessibility and performance

**User Story:** As a reviewer using a keyboard, a screen reader or a slow device, I want the lasso to stay usable, so that I can give area Feedback.

#### Acceptance Criteria

1. THE Annotation_Package SHALL announce the Lasso count and the confirmation result through the live region inside the Pinpoint_UI_Root.
2. WHERE the reviewer prefers reduced motion, THE Annotation_Package SHALL show the Lasso outline without animation.
3. WHILE a Lasso is in progress, THE Annotation_Package SHALL redraw the Paint_Layer no more than once per animation frame and SHALL NOT block the host page main thread for more than 50 ms (assumed) per frame.
4. WHEN Review_Mode turns off or the Widget is destroyed, THE Annotation_Package SHALL remove the lasso drawing state and every listener the Area_Tool registered before the next host page click is processed.
5. THE Annotation_Package SHALL NOT read or send host page content other than the Anchor and the Area geometry.
