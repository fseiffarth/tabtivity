/** What an alert row tells the phone about its project: the name, never the id. */
import { describe, expect, it } from "vitest";
import { phoneAlertDetail } from "../../lib/mobileAlertDetail";

const projects = [{ id: "p-raw-1", name: "Thesis" }];

describe("an alert's detail for the phone", () => {
  it("names the card's project", () => {
    expect(phoneAlertDetail({ detail: "p-raw-1", source: { taskId: "t", projectId: "p-raw-1" } }, projects)).toBe("Thesis");
  });

  it("sends nothing for a project it does not know", () => {
    expect(phoneAlertDetail({ detail: "p-raw-2", source: { taskId: "t", projectId: "p-raw-2" } }, projects)).toBe("");
  });

  it("keeps every other row's own detail", () => {
    expect(phoneAlertDetail({ detail: "Room 2", source: { eventId: "e" } }, projects)).toBe("Room 2");
  });
});
