# Bugfix Requirements Document

## Introduction

On the Review_Workspace page, the reviewed website is shown in an iframe next to a sidebar that lists the Feedback of the current Page. When a Page has a lot of Feedback, the sidebar becomes taller than the screen and the whole dashboard page scrolls. The iframe scrolls away with it, so the website does not follow the reviewer. Clicking an item such as Pin 25 in the sidebar opens its thread, and the Widget scrolls the website to the marked element inside the iframe, but the iframe is already out of view, so the reviewer sees the thread and not the website.

## Bug Analysis

### Current Behavior (Defect)

The iframe is a fixed-height box that is not sticky, and the sidebar list has no height limit of its own. Many Feedback items make the page long, and the iframe leaves the viewport when the reviewer scrolls down to an item.

1.1 WHEN a Page has enough Feedback for the sidebar to be taller than the viewport and the reviewer scrolls the dashboard page down THEN the system scrolls the iframe out of the viewport, so the website is no longer visible.
1.2 WHEN the reviewer selects a Feedback item, such as Pin 25, in the sidebar while the iframe is out of the viewport THEN the system opens the thread and the Widget scrolls the website inside the iframe, but the reviewer does not see the website move.
1.3 WHEN the viewport is narrower than the large breakpoint and the sidebar is stacked below the iframe THEN the system lets a long Feedback list push the iframe out of the viewport in the same way.

### Expected Behavior (Correct)

The website stays reachable while the reviewer works through a long Feedback list, and selecting an item brings the website into view with the marked element shown.

2.1 WHEN a Page has enough Feedback for the sidebar to be taller than the viewport and the reviewer scrolls through the sidebar THEN the system SHALL keep the iframe in the viewport and SHALL scroll the sidebar list inside its own bounded region.
2.2 WHEN the reviewer selects a Feedback item in the sidebar THEN the system SHALL make the iframe visible in the viewport and SHALL ask the Widget to scroll the website to the marked element, so the reviewer sees both the thread and the website.
2.3 WHEN the viewport is narrower than the large breakpoint THEN the system SHALL bound the sidebar list height and keep the iframe reachable, so a long Feedback list does not push the website out of view.
2.4 WHEN the sidebar list is a scrollable region THEN the system SHALL make the region keyboard focusable and labelled, so keyboard users can scroll it.

### Unchanged Behavior (Regression Prevention)

3.1 WHEN a Page has little Feedback and the sidebar fits in the viewport THEN the system SHALL CONTINUE TO show the iframe and the sidebar side by side at the large breakpoint, with the iframe using the width of the selected viewport preset.
3.2 WHEN a Pin in the website is activated THEN the system SHALL CONTINUE TO select its thread in the sidebar and scroll the thread entry into view.
3.3 WHEN the reviewer selects a Feedback item whose element is Unlocated THEN the system SHALL CONTINUE TO open the thread without scrolling the website or activating a Pin.
3.4 WHEN the reviewer selects the open thread again THEN the system SHALL CONTINUE TO close it.
3.5 WHEN a Page has no Feedback, is loading, or failed to load THEN the system SHALL CONTINUE TO show the empty, loading, or error state in the sidebar.
3.6 WHEN the page is shown at a 360 px viewport width THEN the system SHALL CONTINUE TO avoid horizontal page scroll.
3.7 WHEN the reviewer moves focus through the Review_Workspace THEN the system SHALL CONTINUE TO show the existing focus indicator and pass the existing accessibility checks.
