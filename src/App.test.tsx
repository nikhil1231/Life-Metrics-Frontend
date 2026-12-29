import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getToday, recentDays } from "./lib/date";
import { createEmptyDraft } from "./lib/records";
import { METRIC_KEYS } from "./types";

const mocks = vi.hoisted(() => ({
  auth: {
    status: "authenticated" as "authenticated" | "expired",
    accessToken: "token" as string | null,
    error: null,
    isGoogleReady: true,
    hasAuthorizedBefore: true,
    connect: vi.fn(),
    reconnectIfExpired: vi.fn(),
    signOut: vi.fn(),
    markExpired: vi.fn(),
  },
  gateway: {
    loadDateIndex: vi.fn(),
    loadRecord: vi.fn(),
    updateRecord: vi.fn(),
    appendRecord: vi.fn(),
    upsertRecord: vi.fn(),
    loadSuggestion: vi.fn(),
    loadNotedDates: vi.fn(),
    loadHistory: vi.fn(),
  },
}));

vi.mock("./config", () => ({
  APP_CONFIG: {
    googleClientId: "client-id",
    spreadsheetId: "spreadsheet-id",
    sheetName: "Main",
    errors: [],
  },
}));

vi.mock("./services/auth", () => ({ useGoogleAuth: () => mocks.auth }));
vi.mock("./services/sheets", () => ({
  createSheetsGateway: () => mocks.gateway,
  SheetsApiError: class SheetsApiError extends Error {
    code = "api";
  },
}));

import App from "./App";

describe("Life Metrics app", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth.status = "authenticated";
    mocks.auth.accessToken = "token";
    mocks.auth.hasAuthorizedBefore = true;
    mocks.gateway.loadRecord.mockResolvedValue({
      draft: createEmptyDraft(getToday()),
      rowNumber: null,
    });
    mocks.gateway.upsertRecord.mockResolvedValue({ rowNumber: 1262, created: false });
    mocks.gateway.loadSuggestion.mockResolvedValue(null);
    mocks.gateway.loadNotedDates.mockResolvedValue(new Set());
    mocks.gateway.loadHistory.mockResolvedValue([]);
    localStorage.clear();
    window.location.hash = "";
  });

  it("keeps unsaved edits while visiting Insights", async () => {
    render(<App />);
    await userEvent.type(await screen.findByLabelText("Mood"), "7");
    window.location.hash = "#insights";
    expect(await screen.findByRole("heading", { name: "Overview" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Mood")).not.toBeInTheDocument();
    window.location.hash = "#check-in";
    expect(await screen.findByLabelText("Mood")).toHaveValue("7");
  });

  it("shows the last 7 days as dots, solid where notes were written", async () => {
    const days = recentDays(getToday(), 7);
    let answer: (noted: Set<string>) => void = () => {};
    mocks.gateway.loadNotedDates.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    render(<App />);

    const dots = within(await screen.findByRole("list", { name: "Notes over the last 7 days" })).getAllByRole("button");
    expect(dots).toHaveLength(7);
    // Never flash a day as missed before the sheet has answered.
    expect(dots[0]).toHaveAccessibleName(/checking/);
    await waitFor(() => expect(mocks.gateway.loadNotedDates).toHaveBeenCalled());
    answer(new Set([days[1], days[4]]));
    await waitFor(() => expect(dots[1]).toHaveAccessibleName(/notes written/));
    expect(dots[4]).toHaveAccessibleName(/notes written/);
    expect(dots[0]).toHaveAccessibleName(/missed/);
    expect(dots[6]).toHaveAccessibleName(/\(today\): no notes yet/);
    expect(dots[6]).toHaveAttribute("aria-current", "date");

    await userEvent.click(dots[1]);
    await waitFor(() => expect(mocks.gateway.loadRecord).toHaveBeenCalledWith(days[1]));
    expect(dots[1]).toHaveAttribute("aria-current", "date");
  });

  it("draws the dots from the last answer kept on this device while the sheet loads", async () => {
    const days = recentDays(getToday(), 7);
    localStorage.setItem("life_metrics_noted_dates_v1", JSON.stringify([days[2]]));
    mocks.gateway.loadNotedDates.mockReturnValue(new Promise(() => {}));
    render(<App />);

    const dots = within(await screen.findByRole("list", { name: "Notes over the last 7 days" })).getAllByRole("button");
    expect(dots[2]).toHaveAccessibleName(/notes written/);
    expect(dots[0]).toHaveAccessibleName(/missed/);
  });

  it("jumps to the new day when the app is returned to after the day rolls over", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 7, 10, 22, 0));
      render(<App />);
      fireEvent.change(await screen.findByLabelText("Select date"), { target: { value: "2026-08-01" } });
      expect(screen.getByLabelText("Select date")).toHaveValue("2026-08-01");

      // Coming back the same day leaves the chosen day alone.
      fireEvent.focus(window);
      expect(screen.getByLabelText("Select date")).toHaveValue("2026-08-01");

      vi.setSystemTime(new Date(2026, 7, 11, 7, 0));
      fireEvent.focus(window);
      expect(mocks.auth.reconnectIfExpired).toHaveBeenCalled();
      await waitFor(() => expect(screen.getByLabelText("Select date")).toHaveValue("2026-08-11"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps formatted suggestions visible while typing and only fills them in when asked", async () => {
    const today = getToday();
    const draft = createEmptyDraft(today);
    draft.scores.mood = "7";
    mocks.gateway.loadRecord.mockResolvedValue({ draft, rowNumber: 1262 });
    mocks.gateway.loadSuggestion.mockResolvedValue({
      date: today,
      updatedAt: `${today} 21:30`,
      scores: { sleep: 8, exercise: 6, mood: 3 },
      reasons: { sleep: "Oura sleep score 82", exercise: "Climbing 1h30", diet: "eating out ×1" },
      notes: "Climbing 1h30 · Dinner with Sam",
    });
    render(<App />);

    const sleep = await screen.findByLabelText("Sleep");
    await waitFor(() => expect(sleep).toHaveAttribute("placeholder", "8"));
    expect(sleep).toHaveValue("");
    await userEvent.type(sleep, "7.5");
    expect(sleep).toHaveValue("7.5");
    expect(sleep).toHaveAccessibleDescription("Suggested 8/10 Oura sleep score 82");
    expect(screen.getByText("Oura sleep score 82")).toBeVisible();
    expect(screen.getByLabelText("Sleep integer slider")).toHaveAccessibleDescription("Suggested 8/10 Oura sleep score 82");
    await userEvent.clear(sleep);
    expect(screen.getByText("Suggested 8/10")).toBeInTheDocument();
    expect(screen.getByText("eating out ×1")).toBeInTheDocument();
    expect(screen.getByLabelText("Mood")).toHaveValue("7");          // a filled field keeps its value
    expect(screen.getByText(/Suggested 3/)).toBeInTheDocument();
    expect(screen.getByText(/updated 21:30/)).toBeInTheDocument();
    expect(mocks.gateway.upsertRecord).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole("button", { name: "Use the suggested Exercise score, 6" }));
    expect(screen.getByLabelText("Exercise")).toHaveValue("6");
    await userEvent.click(screen.getByRole("button", { name: "Use all 1" }));
    expect(sleep).toHaveValue("8");
    expect(screen.queryByRole("button", { name: /Use all/ })).not.toBeInTheDocument();
    expect(screen.getByText("Oura sleep score 82")).toBeVisible();
    expect(screen.getByLabelText("Mood")).toHaveValue("7");
    expect(screen.getByText(/Suggestions from your day/)).toBeInTheDocument();

    expect(screen.getByRole("region", { name: "Sundial summary" })).toHaveTextContent("Climbing1h 30");
    expect(screen.queryByRole("button", { name: "Add to notes" })).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox", { name: "Moment 1" }), "my own day");
    expect(screen.getByRole("region", { name: "Sundial summary" })).toBeInTheDocument();
    expect(screen.getByText("Suggested 8/10")).toBeInTheDocument();
    expect(mocks.gateway.upsertRecord).not.toHaveBeenCalled();     // nothing is saved until you save

    await userEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(mocks.gateway.upsertRecord).toHaveBeenCalled());
    const saved = mocks.gateway.upsertRecord.mock.calls[0][0];
    expect(saved.scores).toMatchObject({ sleep: 8, exercise: 6, mood: 7 });
    expect(saved.notes).toBe("my own day");
  });

  it("keeps Sundial context on historic days while editing, and hides it on days without data", async () => {
    const historic = "2026-01-02";
    mocks.gateway.loadRecord.mockImplementation(async (date: string) => {
      const draft = createEmptyDraft(date);
      if (date === historic) {
        draft.notes = "my own memories";
        draft.scores.sleep = "7";
        draft.scores.diet = "6";
      }
      return { draft, rowNumber: date === historic ? 42 : null };
    });
    mocks.gateway.loadSuggestion.mockImplementation(async (date: string) => date === historic ? {
      date, scores: { sleep: 8 }, reasons: { sleep: "seven hours asleep", diet: "Dinner out" },
      notes: "Gym late afternoon, bit of work afterwards.",
    } : null);
    render(<App />);
    fireEvent.change(screen.getByLabelText("Select date"), { target: { value: historic } });
    expect(await screen.findByRole("region", { name: "Sundial summary" })).toHaveTextContent("Gym late afternoon");
    expect(await screen.findByText("my own memories")).toBeInTheDocument();
    expect(screen.getByLabelText("Sleep")).toHaveValue("7");
    expect(screen.getByText("seven hours asleep")).toBeInTheDocument();
    expect(screen.getByText("Dinner out")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.type(screen.getByRole("textbox", { name: "Moment 1" }), " and more");
    expect(screen.getByRole("region", { name: "Sundial summary" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Select date"), { target: { value: "2026-01-03" } });
    await waitFor(() => expect(screen.queryByRole("region", { name: "Sundial summary" })).not.toBeInTheDocument());
    expect(screen.queryByText("seven hours asleep")).not.toBeInTheDocument();
    expect(screen.queryByText("Dinner out")).not.toBeInTheDocument();
  });

  it("works normally when suggestions can't be loaded", async () => {
    mocks.gateway.loadSuggestion.mockRejectedValue(new Error("nope"));
    render(<App />);
    const sleep = await screen.findByLabelText("Sleep");
    expect(sleep).toHaveAttribute("placeholder", "—");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("allows a completely blank day to be saved", async () => {
    render(<App />);
    const createButton = await screen.findByRole("button", { name: /Create day|Save changes/ });
    await userEvent.click(createButton);

    await waitFor(() => expect(mocks.gateway.upsertRecord).toHaveBeenCalled());
    expect(await screen.findByText("All saved days are synced.")).toBeInTheDocument();
  });

  it("loads decimals and lets the integer slider replace them", async () => {
    const today = getToday();
    const draft = createEmptyDraft(today);
    METRIC_KEYS.forEach((key) => {
      draft.scores[key] = "6";
    });
    draft.scores.discomfort = "3.7";
    draft.j = "N";
    draft.quality = "Good";
    draft.notes = "Existing notes";
    mocks.gateway.loadRecord.mockResolvedValue({ draft, rowNumber: 1262 });

    render(<App />);
    const numberInput = await screen.findByLabelText("Discomfort");
    await waitFor(() => expect(numberInput).toHaveValue("3.7"));

    fireEvent.change(screen.getByLabelText("Discomfort integer slider"), { target: { value: "8" } });
    expect(numberInput).toHaveValue("8");
  });

  it("updates an existing row and reports success", async () => {
    const draft = createEmptyDraft(getToday());
    METRIC_KEYS.forEach((key) => {
      draft.scores[key] = "5.5";
    });
    draft.j = "Y";
    draft.quality = "Amazing";
    draft.notes = "Complete notes";
    mocks.gateway.loadRecord.mockResolvedValue({ draft, rowNumber: 1262 });
    mocks.gateway.upsertRecord.mockResolvedValue({ rowNumber: 1262, created: false });

    render(<App />);
    await userEvent.click(await screen.findByRole("button", { name: "Save changes" }));

    await waitFor(() => expect(mocks.gateway.upsertRecord).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("All saved days are synced.")).toBeInTheDocument();
  });

  it("queues a day offline and syncs it when connectivity returns", async () => {
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    render(<App />);

    await userEvent.click(await screen.findByRole("button", { name: /Create day|Save changes/ }));
    expect(await screen.findByText("Offline · 1 pending")).toBeInTheDocument();
    expect(screen.getByText("Saved on this device · waiting to sync")).toBeInTheDocument();
    expect(mocks.gateway.upsertRecord).not.toHaveBeenCalled();

    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(true);
    fireEvent(window, new Event("online"));
    await waitFor(() => expect(mocks.gateway.upsertRecord).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("All saved days are synced.")).toBeInTheDocument();
  });

  it("keeps unsaved edits when the page goes away and restores them on the next visit", async () => {
    const { unmount } = render(<App />);
    await screen.findByLabelText("Discomfort");
    fireEvent.change(screen.getByLabelText("Discomfort integer slider"), { target: { value: "8" } });
    fireEvent.change(screen.getByLabelText("Moment 1"), { target: { value: "Half-written thought" } });

    fireEvent(window, new Event("pagehide"));
    unmount();

    render(<App />);
    expect(await screen.findByLabelText("Discomfort")).toHaveValue("8");
    expect(screen.getByLabelText("Moment 1")).toHaveValue("Half-written thought");
    expect(screen.getByText(/unsaved changes from/i)).toBeInTheDocument();
  });

  it("autosaves unsaved edits on an interval without any page event", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { unmount } = render(<App />);
      await screen.findByLabelText("Discomfort");
      fireEvent.change(screen.getByLabelText("Discomfort integer slider"), { target: { value: "4" } });

      await vi.advanceTimersByTimeAsync(3_000);
      unmount();

      render(<App />);
      expect(await screen.findByLabelText("Discomfort")).toHaveValue("4");
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not let a background refresh overwrite edits in progress", async () => {
    render(<App />);
    await screen.findByLabelText("Discomfort");
    fireEvent.change(screen.getByLabelText("Discomfort integer slider"), { target: { value: "9" } });

    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);
    fireEvent(window, new Event("offline"));
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(true);
    fireEvent(window, new Event("online"));

    await waitFor(() => expect(mocks.gateway.loadRecord.mock.calls.length).toBeGreaterThan(1));
    expect(screen.getByLabelText("Discomfort")).toHaveValue("9");
  });

  it("carries unsaved edits across a date change and back", async () => {
    const today = getToday();
    const confirm = vi.spyOn(window, "confirm");
    render(<App />);
    await screen.findByLabelText("Discomfort");
    fireEvent.change(screen.getByLabelText("Discomfort integer slider"), { target: { value: "7" } });

    const dateInput = screen.getByLabelText("Select date");
    fireEvent.change(dateInput, { target: { value: "2026-01-02" } });
    expect(confirm).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByLabelText("Discomfort")).toHaveValue(""));

    fireEvent.change(dateInput, { target: { value: today } });
    await waitFor(() => expect(screen.getByLabelText("Discomfort")).toHaveValue("7"));
  });

  it("drops the restored draft when the user discards it", async () => {
    const { unmount } = render(<App />);
    await screen.findByLabelText("Discomfort");
    fireEvent.change(screen.getByLabelText("Discomfort integer slider"), { target: { value: "6" } });
    fireEvent(window, new Event("pagehide"));
    unmount();

    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(<App />);
    expect(await screen.findByLabelText("Discomfort")).toHaveValue("6");
    await userEvent.click(screen.getByRole("button", { name: "Discard them" }));

    await waitFor(() => expect(screen.getByLabelText("Discomfort")).toHaveValue(""));
    expect(screen.queryByText(/unsaved changes from/i)).not.toBeInTheDocument();
  });

  it("only checks the Google session when the tab regains focus", async () => {
    mocks.auth.status = "expired";
    mocks.auth.accessToken = null;
    vi.spyOn(document, "hasFocus").mockReturnValue(false);

    render(<App />);
    await screen.findByRole("heading", { name: "Life Metrics" });
    expect(mocks.auth.reconnectIfExpired).not.toHaveBeenCalled();
    expect(mocks.auth.connect).not.toHaveBeenCalled();

    fireEvent(window, new Event("focus"));
    expect(mocks.auth.reconnectIfExpired).toHaveBeenCalledTimes(1);
  });

  it("checks the Google session when the app is opened in a focused tab", async () => {
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    render(<App />);
    await screen.findByRole("heading", { name: "Life Metrics" });
    expect(mocks.auth.reconnectIfExpired).toHaveBeenCalledTimes(1);
  });

  it("keeps the form available offline after a previous authorization expires", async () => {
    mocks.auth.status = "expired";
    mocks.auth.accessToken = null;
    mocks.auth.hasAuthorizedBefore = true;
    vi.spyOn(window.navigator, "onLine", "get").mockReturnValue(false);

    render(<App />);

    expect(await screen.findByRole("heading", { name: "Life Metrics" })).toBeInTheDocument();
    expect(screen.getByText("Offline")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reconnect Google" })).toBeInTheDocument();
  });
});
