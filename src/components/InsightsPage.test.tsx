import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { isoDateToGoogleSerial } from "../lib/date";
import type { InsightDay } from "../lib/insights";
import type { SheetGateway } from "../services/sheets";
import { SheetsApiError } from "../services/sheets";
import { INSIGHT_TABS, InsightsPage, type InsightTab } from "./InsightsPage";

const today = "2026-12-28";
const end = isoDateToGoogleSerial(today);
const history: InsightDay[] = Array.from({ length: 400 }, (_, index) => ({
  serial: end - index,
  scores: { mood: (index % 7) + 2, sleep: (index % 5) + 4, panic: 9 - (index % 7) },
  quality: (index % 5) + 1,
  j: index % 2 ? "Y" : "N",
}));

const setup = (tab: InsightTab, loadHistory = vi.fn().mockResolvedValue(history)) => {
  const props = {
    today,
    gateway: { loadHistory } as unknown as SheetGateway,
    isOnline: true,
    pendingCount: 0,
    localRecords: {},
    onAuthExpired: vi.fn(),
    onOpenDay: vi.fn(),
  };
  const view = render(<InsightsPage tab={tab} {...props} />);
  return { ...props, loadHistory, show: (next: InsightTab) => view.rerender(<InsightsPage tab={next} {...props} />) };
};

describe("InsightsPage", () => {
  it("scopes every tab to the chosen time frame and remembers it", async () => {
    const { show, loadHistory } = setup("overview");
    expect(await screen.findByText("of 90")).toBeInTheDocument();
    await userEvent.click(screen.getByText("30 days"));
    expect(screen.getByText("of 30")).toBeInTheDocument();
    expect(localStorage.getItem("life_metrics_insights_frame_v1")).toContain("30d");
    await userEvent.click(screen.getByText("All time"));
    expect(screen.getByText("of 400")).toBeInTheDocument();
    for (const { id } of INSIGHT_TABS) {
      show(id);
      expect(screen.getByText("All time")).toHaveAttribute("aria-pressed", "true");
    }
    expect(loadHistory).toHaveBeenCalledTimes(1);
  }, 20_000); // draws every chart over 400 days, which jsdom does slowly

  it("opens a day picked on the calendar", async () => {
    const { onOpenDay } = setup("patterns");
    await screen.findByText("Day by day");
    await userEvent.click(document.querySelector(`[data-serial="${end - 3}"]`)!);
    await userEvent.click(screen.getByText("Open this day"));
    expect(onOpenDay).toHaveBeenCalledWith("2026-12-25");
  });

  it("shows the chosen pair of linked scores", async () => {
    setup("links");
    const strongest = within(await screen.findByRole("list", { name: "Strongest links" }));
    expect(strongest.getAllByRole("button")[0]).toHaveTextContent("Panic & Mood −1.0");
    await userEvent.click(screen.getByLabelText(/^Sleep and Mood/));
    expect(screen.getByRole("heading", { name: "Sleep and mood" })).toBeInTheDocument();
    await userEvent.click(screen.getByText("Next day"));
    expect(screen.getByText("Next day")).toHaveAttribute("aria-pressed", "true");
  });

  it("falls back to this device's copy when the sheet can't be read", async () => {
    localStorage.setItem("life_metrics_history_v1", JSON.stringify({ days: history, fetchedAt: 1 }));
    const { onAuthExpired } = setup("overview", vi.fn().mockRejectedValue(new SheetsApiError("Expired.", 401, "auth")));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("last copy on this device"));
    expect(onAuthExpired).toHaveBeenCalled();
    expect(screen.getByText("of 90")).toBeInTheDocument();
  });
});
