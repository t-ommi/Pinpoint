// @vitest-environment jsdom
import type { Anchor, AreaV1 } from "@pinpoint/shared";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { AnnotationBadges } from "./annotation-badges";

const anchor: Anchor = {
  version: 1,
  tagName: "button",
  selector: "main > button:nth-of-type(1)",
  stableAttributes: {},
  ariaLabel: "Buy",
  textExcerpt: null,
  relativeX: 0.25,
  relativeY: 0.75,
  viewportWidth: 1280,
  viewportHeight: 720,
};
const area: AreaV1 = {
  version: 1,
  box: [0.1, 0.2, 0.5, 0.3],
  shape: [],
  arrows: [[0.15, 0.45, 0.4, 0.25]],
};

describe("AnnotationBadges (Req 9.1, 16.16, 17.11)", () => {
  it("shows Area, Group with the total item count, and Markup edited as text", () => {
    render(
      <AnnotationBadges
        feedback={{
          area,
          group: {
            version: 1,
            items: [
              { anchor, area },
              { anchor, area: null },
            ],
          },
          markupEditedAt: "2026-12-27T10:00:00.000Z",
        }}
      />,
    );
    expect(screen.getByText("Area")).toBeTruthy();
    expect(screen.getByText("Group · 3 items")).toBeTruthy();
    expect(
      screen
        .getByText(/Markup edited/)
        .querySelector("time")
        ?.getAttribute("dateTime"),
    ).toBe("2026-12-27T10:00:00.000Z");
  });

  it("shows nothing for element Feedback, missing fields or values that do not parse", () => {
    const { container } = render(
      <>
        <AnnotationBadges feedback={{}} />
        <AnnotationBadges feedback={{ area: null, group: null, markupEditedAt: null }} />
        <AnnotationBadges
          feedback={{ area: { version: 2 }, group: { items: [] }, markupEditedAt: "x" }}
        />
      </>,
    );
    expect(container.textContent).toBe("");
  });
});
